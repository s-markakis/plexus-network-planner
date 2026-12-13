// Cable Run Management (issue #17), end to end: runs render as polylines with
// an existing/new colour, the device panel edits status/team and persists them,
// routing waypoints render handles and Straighten clears them, and the field
// run sheet (cable schedule CSV) carries Run / Team / Bends. The nearest-segment
// insert maths is covered by tests/cableRun.test.js.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return errors;
}
const tmp = (name, data) => { const f = path.join(os.tmpdir(), `plexus-cbl-${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`); fs.writeFileSync(f, data); return f; };

async function saved(page) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="save"]').click()]);
  return JSON.parse(fs.readFileSync(await d.path(), 'utf8'));
}
async function download(page, run) {
  const [d] = await Promise.all([page.waitForEvent('download'), run()]);
  return { name: d.suggestedFilename(), data: fs.readFileSync(await d.path(), 'utf8') };
}
async function sample(page) {
  await page.goto('/');
  await page.locator('[data-action="load-sample"]').click();
  await expect(page.locator('.ap-grp')).toHaveCount(3);
}
async function openFile(page, project) {
  await page.locator('[data-action="new-project"]').click(); await page.locator('#mdl-ok').click();
  await page.locator('#load-up').setInputFiles(tmp('p.json', JSON.stringify(project)));
  await expect(page.locator('.ap-grp')).toHaveCount(3);
}
const byName = (list, name) => list.find((d) => d.name === name);
async function showCables(page) {
  await page.locator('[data-arg="layers-menu"]').click();   // cables toggle lives in the Layers menu
  await page.locator('[data-action="toggle-cables"]').click();
  await page.keyboard.press('Escape');                       // close the menu so it doesn't cover the canvas
}
const selectAp01 = (page) => page.locator('.list-item', { hasText: 'AP-01' }).first().click();

test('runs render as polylines and default to the new colour', async ({ page }) => {
  const errors = trackErrors(page);
  await sample(page);
  await showCables(page);
  // AP-01, CAM-01/02 are cabled to SW-01 in the sample → several device runs.
  await expect(page.locator('polyline.cable-line')).not.toHaveCount(0);
  // Untouched runs are "new".
  await expect(page.locator('polyline.cable-line.cable-new').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('device panel sets run status and team, and persists them', async ({ page }) => {
  await sample(page);
  await showCables(page);
  await selectAp01(page);
  const status = page.locator('#ep-cable-status');
  await expect(status).toBeVisible();
  await status.selectOption('existing');
  await page.locator('#ep-cable-team').fill('Blue crew');
  await page.locator('#ep-cable-team').blur();
  // The selected AP's run recolours to existing.
  await expect(page.locator('polyline.cable-line.cable-existing').first()).toBeVisible();
  const p = await saved(page);
  const ap = byName(p.floors[0].APS, 'AP-01');
  expect(ap.cableStatus).toBe('existing');
  expect(ap.cableTeam).toBe('Blue crew');
});

test('routing waypoints render handles and Straighten clears them', async ({ page }) => {
  await sample(page);
  const p = await saved(page);
  const ap = byName(p.floors[0].APS, 'AP-01');
  ap.cableWaypoints = [{ fx: 0.4, fy: 0.5 }, { fx: 0.5, fy: 0.55 }];
  await openFile(page, p);
  await showCables(page);
  await selectAp01(page);
  // Two bends → two draggable handles on the selected run.
  await expect(page.locator('circle.cable-vert')).toHaveCount(2);
  await page.locator('[data-action="straighten-cable"]').click();
  await expect(page.locator('circle.cable-vert')).toHaveCount(0);
  const after = await saved(page);
  expect(byName(after.floors[0].APS, 'AP-01').cableWaypoints).toEqual([]);
});

test('cable schedule CSV is a field run sheet with Run / Team / Bends', async ({ page }) => {
  await sample(page);
  await selectAp01(page);
  await page.locator('#ep-cable-status').selectOption('existing');
  await page.locator('#ep-cable-team').fill('Blue crew');
  await page.locator('#ep-cable-team').blur();
  await page.locator('[data-arg="export-menu"]').click();  // cable schedule lives in the Export menu
  const csv = await download(page, () => page.locator('[data-action="export-cables"]').click());
  const lines = csv.data.split('\n');
  expect(lines[0]).toContain('Run');
  expect(lines[0]).toContain('Team');
  expect(lines[0]).toContain('Bends');
  expect(csv.data).toContain('existing');
  expect(csv.data).toContain('Blue crew');
});
