// Test-first spec for electron/sshConsole.cjs — the main-process session
// manager behind the embedded SSH console. node-pty can't run under vitest, so
// a fake pty is injected; this pins the security-sensitive parts that don't
// need a real terminal: argv is validated (reuses buildSshArgv — no password
// ever reaches the command), data/input/resize route to the right session,
// sessions are capped and cleaned up on exit/close.
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createSshConsole, MAX_SESSIONS } = require('../electron/sshConsole.cjs');

// A fake pty that records what it was given and lets the test drive its events.
function fakePtyFactory() {
  const spawned = [];
  const spawn = vi.fn((file, args, opts) => {
    const rec = { file, args, opts, writes: [], resizes: [], killed: false, _data: null, _exit: null };
    const pty = {
      onData: (cb) => { rec._data = cb; },
      onExit: (cb) => { rec._exit = cb; },
      write: (d) => rec.writes.push(d),
      resize: (c, r) => rec.resizes.push([c, r]),
      kill: () => { rec.killed = true; },
      emitData: (d) => rec._data && rec._data(d),
      emitExit: (ev) => rec._exit && rec._exit(ev),
    };
    rec.pty = pty;
    spawned.push(rec);
    return pty;
  });
  return { spawn, spawned };
}
const GOOD = { host: '192.0.2.10', user: 'admin', port: '22' };

describe('createSshConsole — open + validation', () => {
  it('opens a validated session and spawns system ssh (no password on argv)', () => {
    const { spawn, spawned } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux', env: { HOME: '/home/x' } });
    const r = con.open({ ...GOOD, password: 'hunter2', key: '/home/x/.ssh/id' }, { cols: 100, rows: 30 });
    expect(r.ok).toBe(true);
    expect(r.id).toBeTruthy();
    expect(spawned).toHaveLength(1);
    expect(spawned[0].file).toBe('ssh');
    expect(spawned[0].args).toEqual(['-i', '/home/x/.ssh/id', 'admin@192.0.2.10']);
    expect(spawned[0].args.join(' ')).not.toContain('hunter2'); // password never reaches argv
    expect(spawned[0].opts.cols).toBe(100);
  });

  it('rejects an invalid target without spawning (fail closed)', () => {
    const { spawn } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    const r = con.open({ host: 'bad;rm -rf /', user: 'admin' });
    expect(r.ok).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('returns an error (not a throw) when the spawn itself fails', () => {
    const spawn = vi.fn(() => { throw new Error('ENOENT ssh'); });
    const con = createSshConsole({ spawn, platform: 'linux' });
    const r = con.open(GOOD);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/ssh/i);
    expect(con.count()).toBe(0);
  });
});

describe('createSshConsole — streaming + lifecycle', () => {
  it('routes pty output to onData and renderer input/resize to the right pty', () => {
    const { spawn, spawned } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    const { id } = con.open(GOOD);
    const got = [];
    con.onData(id, (d) => got.push(d));
    spawned[0].pty.emitData('login: ');
    expect(got).toEqual(['login: ']);
    con.input(id, 'enable\r');
    expect(spawned[0].writes).toEqual(['enable\r']);
    con.resize(id, 120, 40);
    expect(spawned[0].resizes).toEqual([[120, 40]]);
  });

  it('removes the session and fires onExit when the pty exits', () => {
    const { spawn, spawned } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    const { id } = con.open(GOOD);
    let exitCode = null;
    con.onExit(id, (c) => { exitCode = c; });
    expect(con.count()).toBe(1);
    spawned[0].pty.emitExit({ exitCode: 255 });
    expect(exitCode).toBe(255);
    expect(con.count()).toBe(0);
  });

  it('close() kills the pty and drops the session; closeAll() clears everything', () => {
    const { spawn, spawned } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    const a = con.open(GOOD).id;
    con.open(GOOD);
    expect(con.count()).toBe(2);
    con.close(a);
    expect(spawned[0].killed).toBe(true);
    expect(con.count()).toBe(1);
    con.closeAll();
    expect(con.count()).toBe(0);
    expect(spawned[1].killed).toBe(true);
  });

  it('caps concurrent sessions', () => {
    const { spawn } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    for (let i = 0; i < MAX_SESSIONS; i++) expect(con.open(GOOD).ok).toBe(true);
    const over = con.open(GOOD);
    expect(over.ok).toBe(false);
    expect(con.count()).toBe(MAX_SESSIONS);
  });

  it('input/resize/close on an unknown id never throw', () => {
    const { spawn } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    expect(() => { con.input('nope', 'x'); con.resize('nope', 10, 10); con.close('nope'); }).not.toThrow();
  });

  it('ignores a non-positive resize', () => {
    const { spawn, spawned } = fakePtyFactory();
    const con = createSshConsole({ spawn, platform: 'linux' });
    const { id } = con.open(GOOD);
    con.resize(id, 0, 40);
    con.resize(id, 120, -1);
    expect(spawned[0].resizes).toEqual([]);
  });
});
