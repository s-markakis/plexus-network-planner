// Custom-model UI, end to end: a device whose model is "Custom/Other" reveals a
// name field, and a per-device PoE override round-trips into the saved project
// and drives the PoE math. Unit coverage for the resolver + validation lives in
// tests/customModel.test.js; this proves the panel wiring (select -> reveal ->
// name, poe input -> dev.poeW).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

async function saved(page) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="save"]').click()]);
  return JSON.parse(fs.readFileSync(await d.path(), 'utf8'));
}
async function sample(page) {
  await page.goto('/');
  await page.locator('[data-action="load-sample"]').click();
  await expect(page.locator('.ap-grp')).toHaveCount(3);
}
async function clickMap(page, fx, fy) {
  const b = await page.locator('#mi').boundingBox();
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
}

test('a camera can be given a custom model name and a PoE override', async ({ page }) => {
  await sample(page);
  // Place a camera; it auto-selects and opens the camera panel.
  await page.locator('#btn-cam').click();
  await clickMap(page, 0.7, 0.7);
  await expect(page.locator('#cam-model')).toBeVisible();

  // Pick Custom/Other -> the name field reveals.
  await page.locator('#cam-model').selectOption('Custom/Other');
  await expect(page.locator('#cam-model-custom')).toBeVisible();
  await page.locator('#cam-model-custom').fill('Acme-CAM-9000');

  // A custom camera would otherwise draw 0 W; override it to 18 W.
  await page.locator('#cam-poe').fill('18');
  await page.locator('#cam-poe').blur();

  const p = await saved(page);
  const cams = p.floors.flatMap((f) => f.CAMS || []);
  const cam = cams.find((c) => c.model === 'Acme-CAM-9000');
  expect(cam).toBeTruthy();
  expect(cam.poeW).toBe(18);
});

test('clearing the PoE override falls back to the model default', async ({ page }) => {
  await sample(page);
  await page.locator('#btn-cam').click();
  await clickMap(page, 0.6, 0.6);
  await page.locator('#cam-poe').fill('42');
  await page.locator('#cam-poe').blur();
  let p = await saved(page);
  expect(p.floors.flatMap((f) => f.CAMS || []).some((c) => c.poeW === 42)).toBe(true);

  // Blank it out -> poeW is removed, not stored as 0.
  await page.locator('#cam-poe').fill('');
  await page.locator('#cam-poe').blur();
  p = await saved(page);
  expect(p.floors.flatMap((f) => f.CAMS || []).every((c) => c.poeW === undefined)).toBe(true);
});
