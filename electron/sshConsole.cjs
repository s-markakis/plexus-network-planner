'use strict';
// Main-process session manager for the embedded SSH console. Each session is a
// PTY running the user's system `ssh` — so ~/.ssh/config, known_hosts and the
// agent apply exactly as in the right-click "Connect via SSH" launcher. The
// argv is built by the same strict validator (electron/sshArgv.cjs): a loaded
// .plexus file is untrusted, so a host/user/key/port that isn't clean never
// reaches a shell, and no password is ever placed on the command line
// (key/agent auth; if the server prompts, the user types it into the PTY).
//
// The PTY spawner is injected so the lifecycle logic is unit-testable without
// node-pty (which can't load under vitest). main.cjs passes node-pty's spawn.
const { buildSshArgv } = require('./sshArgv.cjs');

const MAX_SESSIONS = 8;

/**
 * @param {{spawn:Function, platform?:string, env?:Object}} deps
 *   spawn(file, args, opts) → a node-pty-like object:
 *   { onData(cb), onExit(cb), write(d), resize(cols,rows), kill() }
 */
function createSshConsole({ spawn, platform = process.platform, env = process.env } = {}) {
  /** @type {Map<string,{pty:any,onData:?Function,onExit:?Function}>} */
  const sessions = new Map();
  let seq = 0;

  function open(target, { cols = 80, rows = 24 } = {}) {
    if (sessions.size >= MAX_SESSIONS) return { ok: false, error: `Too many open SSH sessions (limit ${MAX_SESSIONS})` };
    const built = buildSshArgv(target, platform); // fail-closed; never accepts a password
    if (!built.ok) return built;
    const [file, ...args] = built.argv;
    const id = 's' + (++seq);
    let pty;
    try {
      pty = spawn(file, args, {
        name: 'xterm-color',
        cols: Math.max(2, cols | 0), rows: Math.max(1, rows | 0),
        cwd: (env && env.HOME) || undefined,
        env,
      });
    } catch (e) {
      return { ok: false, error: 'Could not start ssh: ' + ((e && e.message) || e) };
    }
    const rec = { pty, onData: null, onExit: null };
    pty.onData((d) => { if (rec.onData) rec.onData(d); });
    pty.onExit((ev) => {
      sessions.delete(id);
      const code = ev && typeof ev.exitCode === 'number' ? ev.exitCode : (typeof ev === 'number' ? ev : 0);
      if (rec.onExit) rec.onExit(code);
    });
    sessions.set(id, rec);
    return { ok: true, id };
  }

  function input(id, data) { const r = sessions.get(id); if (r) r.pty.write(String(data)); }
  function resize(id, cols, rows) {
    const r = sessions.get(id);
    if (r && cols > 0 && rows > 0) r.pty.resize(cols | 0, rows | 0);
  }
  function close(id) {
    const r = sessions.get(id);
    if (!r) return;
    try { r.pty.kill(); } catch (_) { /* already gone */ }
    sessions.delete(id);
  }
  function onData(id, cb) { const r = sessions.get(id); if (r) r.onData = cb; }
  function onExit(id, cb) { const r = sessions.get(id); if (r) r.onExit = cb; }
  function closeAll() { for (const id of [...sessions.keys()]) close(id); }
  function count() { return sessions.size; }

  return { open, input, resize, close, onData, onExit, closeAll, count };
}

module.exports = { createSshConsole, MAX_SESSIONS };
