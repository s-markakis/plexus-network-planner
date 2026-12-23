'use strict';
// The one navigation/window-open policy for EVERY webContents the app owns.
//
// createWindow() hardens the main window, but the PDF/print export also opens
// child popups (about:blank, then filled with project-derived HTML). A child
// does NOT inherit the main window's handlers, so a stray or injected
// `<a href="http://…">` in that untrusted HTML could navigate the popup to a
// remote origin — exactly what the window-open comment says must never happen.
// Installed from app.on('web-contents-created'), this covers the main window
// and every child alike: http(s) links go to the real browser and the app
// frame never leaves its bundled file:// page; the only popups allowed are the
// export's blank windows, and with Node disabled + sandboxed.
//
// Pure + dependency-injected (shell, child webPreferences) so it unit-tests
// without booting Electron; main.cjs wires it to the real `shell`.

function isWebUrl(url) {
  return /^https?:\/\//i.test(String(url || ''));
}

// Child windows the export opens inherit the preload bridge, so they must never
// gain Node or escape the sandbox.
const CHILD_WEB_PREFERENCES = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
});

/**
 * @param {{ setWindowOpenHandler: Function, on: Function, getURL: () => string }} contents
 * @param {{ shell?: { openExternal: (url: string) => unknown }, childWebPreferences?: object }} [opts]
 */
function hardenWebContents(contents, { shell, childWebPreferences = CHILD_WEB_PREFERENCES } = {}) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      if (shell) shell.openExternal(url);
      return { action: 'deny' };
    }
    if (url === '' || url === 'about:blank') {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: childWebPreferences } };
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) {
      event.preventDefault();
      if (isWebUrl(url) && shell) shell.openExternal(url);
    }
  });
}

module.exports = { hardenWebContents, isWebUrl, CHILD_WEB_PREFERENCES };
