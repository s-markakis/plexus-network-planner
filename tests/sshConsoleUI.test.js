// @vitest-environment jsdom
// Test-first spec for src/sshConsoleUI.js — the renderer glue binding an
// xterm.js terminal to the main-process SSH session over the preload bridge.
// xterm can't render under jsdom, so the Terminal/Fit constructors and the
// native bridge are injected; this pins the protocol: open with the terminal's
// size, pipe pty output → term.write, term input → the session, and dispose
// closes both the session and the terminal.
import { describe, it, expect, vi } from 'vitest';
import { mountSshConsole } from '../files/src/sshConsoleUI.js';

function fakeTerminal() {
  const t = {
    cols: 80, rows: 24, written: [], dataCb: null, disposed: false, opened: null,
    loadAddon() {}, open(el) { t.opened = el; }, focus() {},
    write(d) { t.written.push(d); },
    onData(cb) { t.dataCb = cb; return { dispose() {} }; },
    dispose() { t.disposed = true; },
  };
  return t;
}
const fakeFit = () => ({ fit() {} });
function fakeNative(openResult = /** @type {any} */ ({ ok: true, id: 's1' })) {
  const n = {
    opens: [], inputs: [], resizes: [], closes: [], _data: null, _exit: null,
    offData: vi.fn(), offExit: vi.fn(),
    sshConsoleOpen: vi.fn((target, size) => { n.opens.push({ target, size }); return Promise.resolve(openResult); }),
    sshConsoleInput: vi.fn((id, d) => n.inputs.push([id, d])),
    sshConsoleResize: vi.fn((id, c, r) => n.resizes.push([id, c, r])),
    sshConsoleClose: vi.fn((id) => n.closes.push(id)),
    onSshConsoleData: (cb) => { n._data = cb; return n.offData; },
    onSshConsoleExit: (cb) => { n._exit = cb; return n.offExit; },
  };
  return n;
}
const target = { host: '192.0.2.10', user: 'admin', port: 22, key: '' };
const mount = (native, opts = {}) => mountSshConsole({
  root: document.createElement('div'), native, target,
  TerminalCtor: function () { return opts.term || (opts.term = fakeTerminal()); },
  FitCtor: function () { return fakeFit(); }, ...opts,
});

describe('mountSshConsole', () => {
  it('opens a session with the terminal size and only structured target fields', async () => {
    const native = fakeNative();
    mount(native);
    await Promise.resolve(); await Promise.resolve();
    expect(native.sshConsoleOpen).toHaveBeenCalledTimes(1);
    const { target: t, size } = native.opens[0];
    expect(t).toEqual({ host: '192.0.2.10', user: 'admin', port: 22, key: '' });
    expect(size).toEqual({ cols: 80, rows: 24 });
  });

  it('pipes pty output to the terminal and terminal input to the session', async () => {
    const native = fakeNative();
    const opts = {};
    mount(native, opts);
    await Promise.resolve(); await Promise.resolve();
    native._data({ id: 's1', data: 'Password: ' });
    expect(opts.term.written.join('')).toContain('Password: ');
    opts.term.dataCb('secret\r');
    expect(native.inputs).toEqual([['s1', 'secret\r']]);
  });

  it('ignores output addressed to a different session id', async () => {
    const native = fakeNative();
    const opts = {};
    mount(native, opts);
    await Promise.resolve(); await Promise.resolve();
    const before = opts.term.written.length;
    native._data({ id: 'other', data: 'nope' });
    expect(opts.term.written.length).toBe(before);
  });

  it('dispose() closes the session and the terminal; later output is dropped', async () => {
    const native = fakeNative();
    const opts = {};
    const h = mount(native, opts);
    await Promise.resolve(); await Promise.resolve();
    h.dispose();
    expect(native.closes).toEqual(['s1']);
    expect(opts.term.disposed).toBe(true);
    const n = opts.term.written.length;
    native._data({ id: 's1', data: 'late' });
    expect(opts.term.written.length).toBe(n); // disposed → dropped
  });

  it('dispose() unsubscribes the data/exit listeners (no bridge-listener leak)', async () => {
    const native = fakeNative();
    const h = mount(native);
    await Promise.resolve(); await Promise.resolve();
    expect(native.offData).not.toHaveBeenCalled();
    h.dispose();
    expect(native.offData).toHaveBeenCalledTimes(1);
    expect(native.offExit).toHaveBeenCalledTimes(1);
  });

  it('shows the error in the terminal when the session fails to open, without throwing', async () => {
    const native = fakeNative({ ok: false, error: 'Invalid SSH host' });
    const opts = {};
    expect(() => mount(native, opts)).not.toThrow();
    await Promise.resolve(); await Promise.resolve();
    expect(opts.term.written.join('')).toContain('Invalid SSH host');
    opts.term.dataCb('x'); // no session id yet → input must not be sent
    expect(native.sshConsoleInput).not.toHaveBeenCalled();
  });
});
