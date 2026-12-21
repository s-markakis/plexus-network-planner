// Plexus — Electron preload. Exposes a minimal, promise-based native bridge
// to the renderer (contextIsolation stays on; no Node APIs leak through).
// The web build simply never sees window.plexusNative, and the renderer
// feature-detects it before showing any desktop-only UI.

const { contextBridge, ipcRenderer } = require('electron');

// Child windows inherit this preload. The report/print popups (about:blank)
// get no bridge at all; the main process also refuses IPC from anything but
// the app's top frame.
if (location.protocol === 'file:' && window.top === window && !window.opener) contextBridge.exposeInMainWorld('plexusNative', {
  // UniFi controller sync (network access happens in the main process so we
  // can talk to self-signed controllers without loosening the renderer).
  unifiPull: (cfg) => ipcRenderer.invoke('unifi:pull', cfg),
  unifiPush: (cfg) => ipcRenderer.invoke('unifi:push', cfg),
  // One-shot WiFi RSSI sample of the machine's current connection, for the
  // live click-to-survey mode.
  wifiSample: () => ipcRenderer.invoke('survey:sample'),
  // Right-click → Connect via SSH: pop the OS terminal running `ssh` to a
  // device. Structured fields only ({host,user,port,key}); the main process
  // validates and rebuilds the argv (never a raw command string from here).
  openSshTerminal: (target) => ipcRenderer.invoke('ssh:open-terminal', target),
  // Drift check: read a device's configuration (read-only, fixed command per
  // vendor chosen in the main process — the renderer cannot supply a command).
  sshPullConfig: (target) => ipcRenderer.invoke('ssh:pull-config', target),
  // Embedded SSH console: a PTY running the system ssh in the main process,
  // streamed to an xterm.js view. Structured target fields only (validated and
  // rebuilt in the main process, like openSshTerminal); keystrokes and resizes
  // flow by session id; output/exit arrive on the listener callbacks. The on*
  // subscribers return a remover — a console that opens and closes repeatedly
  // must unsubscribe, or ipcRenderer listeners pile up for the renderer's life.
  sshConsoleOpen: (target, size) => ipcRenderer.invoke('ssh-console:open', target, size),
  sshConsoleInput: (id, data) => ipcRenderer.invoke('ssh-console:input', id, data),
  sshConsoleResize: (id, cols, rows) => ipcRenderer.invoke('ssh-console:resize', id, cols, rows),
  sshConsoleClose: (id) => ipcRenderer.invoke('ssh-console:close', id),
  onSshConsoleData: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('ssh-console:data', h); return () => ipcRenderer.removeListener('ssh-console:data', h); },
  onSshConsoleExit: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('ssh-console:exit', h); return () => ipcRenderer.removeListener('ssh-console:exit', h); },
  // Plan → device: write the generated script and open a terminal running
  // `rosconf apply … -f <file>` as a DRY RUN. The main process never adds
  // --apply; pushing to the device is the user's own step in that terminal.
  deployRosconf: (a) => ipcRenderer.invoke('deploy:rosconf', a),
  locateRosconf: () => ipcRenderer.invoke('deploy:locate-rosconf'),
  // Project files. The renderer never supplies a path to read; it may only
  // write back to a path the main process handed it after a native dialog
  // (enforced there — see projectFiles.cjs).
  projectOpen: () => ipcRenderer.invoke('project:open'),
  projectOpenRecent: (p) => ipcRenderer.invoke('project:open-recent', p),
  projectSave: (a) => ipcRenderer.invoke('project:save', a),
  projectSaveAs: (a) => ipcRenderer.invoke('project:save-as', a),
  projectRecents: () => ipcRenderer.invoke('project:recents'),
  // File-menu clicks from the app menu: {action, arg}.
  onMenu: (cb) => { ipcRenderer.on('menu:action', (_e, m) => cb(m)); },
});
