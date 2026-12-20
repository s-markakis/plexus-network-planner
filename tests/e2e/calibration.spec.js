// Survey calibration, end to end: reachable from the Import menu; fits the
// injected survey; Apply persists an enabled per-band calibration into the
// project file; the toggle turns it off; Remove clears it. The survey is
// synthesized from the model calibrate.js fits (log-distance, n=3, no walls),
// so the fit is physical and the 5 GHz band comes back 'ok'.
import {test, expect} from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (name, data) => { const f = path.join(os.tmpdir(), `plexus-cal-${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`); fs.writeFileSync(f, data); return f; };
const SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700"><rect width="1000" height="700" fill="#eee"/></svg>');

// AP at (0.05,0.5); samples straight to its right, scaleM=3 → metresPerPx 0.03.
const AP = { id: 'ap1', name: 'AP-01', model: 'U6 Pro', fx: 0.05, fy: 0.5, r: 2000, freq: '5 GHz only', txPowerDbm: 20, antennaGainDbi: 3, channel: '36', chanWidth: 80 };
function samples() {
  const eirp = 23, f = 5500, fspl = 20 * Math.log10(f) - 27.55; // n=3, offset 0, no walls
  const out = [];
  for (let i = 0; i < 12; i++) {
    const fx = 0.1 + i * 0.068;
    const distM = (fx - 0.05) * 1000 * 0.03;
    const rssi = Math.round(eirp - (fspl + 10 * 3 * Math.log10(Math.max(0.5, distM))));
    out.push({ id: 's' + i, fx, fy: 0.5, rssi, channel: '36', ssid: 'Net', bssid: '', floorName: '' });
  }
  return out;
}
const project = () => ({
  version: 11,
  settings: { propagationModel: 'logd' },
  floors: [{ id: 'f1', name: 'GF', img: SVG, scaleM: 3, APS: [AP], SWS: [], CAMS: [], DZS: [], WALLS: [], CLIENTS: [], ANNOS: [], SAMPLES: samples() }],
});

async function openProject(page, p) {
  await page.goto('/');
  await page.locator('#load-up').setInputFiles(tmp('p.json', JSON.stringify(p)));
  await expect(page.locator('.ap-grp')).toHaveCount(1);
}
async function openDialog(page) {
  await page.locator('[data-action="toggle-menu"][data-arg="import-menu"]').click();
  await page.locator('[data-action="calibrate-survey"]').click();
  await expect(page.locator('.cal-dialog')).toBeVisible();
}
async function saved(page) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="save"]').click()]);
  return JSON.parse(fs.readFileSync(await d.path(), 'utf8'));
}

test('calibrate → apply → toggle → remove round-trips through the project file', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openProject(page, project());
  await openDialog(page);

  // All 12 samples match the one AP; the 5 GHz band fits around n = 3.
  await expect(page.locator('.cal-summary')).toContainText('12 sample(s) matched');
  const band5 = page.locator('.cal-band', { hasText: '5 GHz' });
  await expect(band5).toContainText('Path-loss exponent n'); // numeric accuracy checked via the saved file below

  // Apply writes an enabled calibration into the saved file. (Close the modal
  // before saving — it overlays the toolbar.)
  await page.locator('.cal-apply').click();
  await expect(page.locator('.cal-revert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cal-dialog')).toBeHidden();
  let s = JSON.parse((await saved(page)).settings.calibration || 'null');
  expect(s.enabled).toBe(true);
  expect(Math.abs(s.perBand['5'].n - 3)).toBeLessThan(0.5);

  // The toggle turns calibration off without discarding the fit.
  await openDialog(page);
  await page.locator('.cal-toggle input').uncheck();
  await page.keyboard.press('Escape');
  s = JSON.parse((await saved(page)).settings.calibration || 'null');
  expect(s.enabled).toBe(false);
  expect(s.perBand['5']).toBeTruthy();

  // Remove clears it entirely.
  await openDialog(page);
  await page.locator('.cal-revert').click();
  await page.keyboard.press('Escape');
  expect((await saved(page)).settings.calibration).toBe('');

  expect(errors).toEqual([]);
});

test('with no survey, the dialog explains what is needed and Apply is disabled', async ({ page }) => {
  const p = project();
  p.floors[0].SAMPLES = [];
  await openProject(page, p);
  await openDialog(page);
  await expect(page.locator('.cal-hint')).toBeVisible();
  await expect(page.locator('.cal-apply')).toBeDisabled();
});
