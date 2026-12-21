// Renderer glue for the embedded SSH console: binds an xterm.js terminal to a
// main-process PTY session over the preload bridge (window.plexusNative). The
// main process owns the ssh process and its argv validation; this side only
// moves bytes — keystrokes up, output down — and tracks terminal size.
//
// The Terminal/Fit constructors and the native bridge are injected (xterm is
// not imported here — it touches browser globals at load and would also pull a
// heavy dep into the unit test). app.js passes the real xterm classes and
// window.plexusNative; this module only moves bytes.

const THEME = {
  background: '#14140e', foreground: '#e7e4da', cursor: '#e7e4da',
  selectionBackground: 'rgba(120,170,255,.35)',
};

/**
 * @param {{root:HTMLElement, native:any, target:{host,user,port,key},
 *   TerminalCtor:any, FitCtor:any, onStatus?:(s:string)=>void}} opts
 * @returns {{dispose:()=>void, focus:()=>void}}
 */
export function mountSshConsole({ root, native, target, TerminalCtor, FitCtor, onStatus }) {
  const term = new TerminalCtor({
    convertEol: false, cursorBlink: true, fontSize: 13, scrollback: 5000,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', theme: THEME,
  });
  const fit = new FitCtor();
  try { term.loadAddon(fit); } catch (_) { /* fit optional */ }
  term.open(root);
  const refit = () => { try { fit.fit(); } catch (_) { /* pre-layout */ } };
  refit();

  let id = null, disposed = false;
  const status = (m) => { if (onStatus) onStatus(m); };

  Promise.resolve(native.sshConsoleOpen(
    { host: target.host, user: target.user, port: target.port, key: target.key },
    { cols: term.cols, rows: term.rows },
  )).then((r) => {
    if (disposed) return;
    if (!r || !r.ok) {
      const msg = (r && r.error) || 'Could not open the SSH session';
      term.write('\r\n\x1b[31m' + msg + '\x1b[0m\r\n');
      status(msg);
      return;
    }
    id = r.id;
    status('connected');
  }).catch((e) => { if (!disposed) status(String((e && e.message) || e)); });

  const inputSub = term.onData((data) => { if (id != null) native.sshConsoleInput(id, data); });
  // Keep the removers — these must be torn down on dispose or the bridge's
  // ipcRenderer listeners accumulate every time a console is reopened.
  const offData = native.onSshConsoleData((m) => { if (!disposed && m && m.id === id && id != null) term.write(m.data); });
  const offExit = native.onSshConsoleExit((m) => {
    if (disposed || !m || m.id !== id || id == null) return;
    term.write('\r\n\x1b[90m[session closed]\x1b[0m\r\n');
    id = null;
    status('closed');
  });

  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { refit(); if (id != null) native.sshConsoleResize(id, term.cols, term.rows); });
    ro.observe(root);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { if (typeof offData === 'function') offData(); } catch (_) { /* gone */ }
    try { if (typeof offExit === 'function') offExit(); } catch (_) { /* gone */ }
    try { inputSub && inputSub.dispose && inputSub.dispose(); } catch (_) { /* gone */ }
    if (ro) { try { ro.disconnect(); } catch (_) { /* gone */ } }
    if (id != null) { try { native.sshConsoleClose(id); } catch (_) { /* gone */ } }
    try { term.dispose(); } catch (_) { /* gone */ }
  }
  return { dispose, focus: () => { try { term.focus(); } catch (_) { /* not ready */ } } };
}
