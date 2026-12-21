// Desktop E2E: the embedded SSH console, exercised in the real Electron app so
// the whole native chain runs — renderer (xterm) → preload bridge → main IPC →
// node-pty → system ssh. Hermetic: it only ever connects to a CLOSED loopback
// port, so ssh fails fast with "Connection refused" and no real device is
// touched. This is also the check that node-pty actually loads under Electron.
import {test, expect, _electron as electron} from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700"><rect width="1000" height="700" fill="#eee"/></svg>');
// A switch whose SSH target is a closed loopback port → ssh refuses immediately.
const PROJECT = {
  version: 11, settings: {},
  floors: [{
    id: 'f1', name: 'GF', img: SVG, scaleM: 10, APS: [], CAMS: [], DZS: [], WALLS: [], CLIENTS: [], ANNOS: [], SAMPLES: [],
    SWS: [{id: 'sw1', name: 'SW-TEST', model: 'MikroTik CRS', fx: 0.5, fy: 0.5, creds: {host: '127.0.0.1', port: '59999', user: 'admin'}}],
  }],
};

let dir; let app; let page;
test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plexus-sshcon-'));
  app = await electron.launch({args: [ROOT, `--user-data-dir=${path.join(dir, 'profile')}`]});
  page = await app.firstWindow();
  await page.waitForSelector('[data-action="load-sample"]');
});
test.afterEach(async () => { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });

test('bridge: a PTY session to a closed port streams ssh output and exits (node-pty loads under Electron)', async () => {
  const result = await page.evaluate(() => new Promise((resolve) => {
    const n = /** @type {any} */ (window).plexusNative;
    let buf = '';
    n.onSshConsoleData((m) => { buf += m.data; });
    n.onSshConsoleExit((m) => resolve({exit: m.code, out: buf}));
    n.sshConsoleOpen({host: '127.0.0.1', user: 'nobody', port: 59999}, {cols: 80, rows: 24})
      .then((r) => { if (!r.ok) resolve({error: r.error}); });
    setTimeout(() => resolve({timeout: true, out: buf}), 15000);
  }));
  expect(result.error, 'open failed — node-pty likely did not load: ' + result.error).toBeUndefined();
  expect(result.timeout, 'session never exited').toBeUndefined();
  expect(result.out).toContain('Connection refused');
  expect(result.exit).not.toBe(0);
});

test('UI: right-click → Open SSH console renders a terminal and shows the connection result', async () => {
  const file = path.join(dir, 'p.json');
  fs.writeFileSync(file, JSON.stringify(PROJECT));
  await page.locator('#load-up').setInputFiles(file);
  await expect(page.locator('.sw-grp')).toHaveCount(1);
  await page.locator('.sw-grp').first().click({button: 'right', force: true});
  await expect(page.locator('#ctx-menu')).toHaveClass(/vis/);
  await expect(page.locator('#ctx-menu')).toContainText('Open SSH console');
  await page.locator('#ctx-menu', {hasText: 'Open SSH console'}).getByText('Open SSH console').click();
  // The terminal mounts and, within a moment, shows ssh's refusal or the closed notice.
  await expect(page.locator('.ssh-console .xterm')).toBeVisible();
  await expect(page.locator('.ssh-console')).toContainText(/refused|session closed/i, {timeout: 15000});
});
