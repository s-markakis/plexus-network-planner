// Access-control devices, end to end: the toolbar tool places one and opens a
// panel with a live PoE draw, an image slot and the IP suggester; a device
// cabled to a switch renders a run with draggable bend handles (the cable layer
// must draw AC runs, not only AP/camera ones); and both the cable schedule and
// the bill of materials carry the access devices. Unit coverage for the model,
// panel markup and image map lives in tests/{planModel,mapLayers,clientReport}.test.js.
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
const tmp = (name, data) => { const f = path.join(os.tmpdir(), `plexus-ac-${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`); fs.writeFileSync(f, data); return f; };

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
async function showCables(page) {
  await page.locator('[data-arg="layers-menu"]').click();
  await page.locator('[data-action="toggle-cables"]').click();
  await page.keyboard.press('Escape');
}
async function clickMap(page, fx, fy) {
  const b = await page.locator('#mi').boundingBox();
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
}
const byName = (list, name) => list.find((d) => d.name === name);

test('the toolbar places an access device and opens its panel', async ({ page }) => {
  const errors = trackErrors(page);
  await sample(page);
  await page.locator('#btn-ac').click();
  await clickMap(page, 0.6, 0.6);
  // Marker on the plan, entry in the left list, and the editor panel is the AC one.
  await expect(page.locator('.ac-grp')).toHaveCount(1);
  await expect(page.locator('#rp-head')).toHaveText('Edit Access Device');
  // The panel carries the AC-only affordances: a live PoE draw, an image slot and
  // the IP suggester (which AP/camera have and AC used to lack).
  await expect(page.locator('#ac-poe-v')).toContainText('W');
  await expect(page.locator('#ep-img')).toBeVisible();
  await expect(page.locator('[data-action="suggest-ip-ac"]')).toBeVisible();
  // It round-trips into the saved project as an ACS entry with a model.
  const p = await saved(page);
  expect(p.floors[0].ACS).toHaveLength(1);
  expect(p.floors[0].ACS[0].model).toBeTruthy();
  expect(errors).toEqual([]);
});

test('an access device cabled to a switch renders a run with bend handles', async ({ page }) => {
  // Inject a wired AC with two routing bends (deterministic — placement maths is
  // unit-tested) and reopen, so the run must come back from persistence + migration.
  await sample(page);
  const p = await saved(page);
  const sw = p.floors[0].SWS[0];
  p.floors[0].ACS = [{
    id: 'ac-e2e', name: 'AC-01', model: 'UA-G2', fx: 0.6, fy: 0.62,
    swId: sw.id, port: '7', ip: '10.0.10.9', vlan: '10',
    cableStatus: 'existing', cableTeam: 'Door crew',
    cableWaypoints: [{ fx: 0.45, fy: 0.5 }, { fx: 0.5, fy: 0.55 }],
  }];
  await openFile(page, p);
  await showCables(page);
  await page.locator('.list-item', { hasText: 'AC-01' }).first().click();
  // The AC's run renders and is editable: two bends → two draggable handles.
  // (Regression: the cable layer once drew AP/camera runs only, so this was 0.)
  await expect(page.locator('circle.cable-vert')).toHaveCount(2);
  // Its status colours the run as an existing run.
  await expect(page.locator('polyline.cable-line.cable-existing').first()).toBeVisible();
  // The cable schedule carries it as an Access run with its crew.
  await page.locator('[data-arg="export-menu"]').click();
  const csv = await download(page, () => page.locator('[data-action="export-cables"]').click());
  expect(csv.data).toContain('Access');
  expect(csv.data).toContain('Door crew');
  expect(csv.data).toContain('AC-01');
});

test('the bill of materials lists access devices', async ({ page }) => {
  await sample(page);
  const p = await saved(page);
  p.floors[0].ACS = [{ id: 'ac-b', name: 'AC-01', model: 'UA-Hub', swId: p.floors[0].SWS[0].id }];
  await openFile(page, p);
  await page.locator('[data-arg="export-menu"]').click();
  const csv = await download(page, () => page.locator('[data-action="export-bom"]').click());
  expect(csv.data).toContain('Access');
  expect(csv.data).toContain('UA-Hub');
});
