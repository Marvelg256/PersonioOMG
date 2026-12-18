import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';

const port = 43179;
const server = spawn(process.execPath, ['serve.mjs'], {
  cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: String(port) }, stdio: 'pipe'
});
let browser;
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server did not start')), 15000);
    server.stdout.once('data', () => { clearTimeout(timeout); resolve(); });
    server.once('error', reject);
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error('Server exited ' + code)); });
  });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const width of [320, 390, 768]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 500, hasTouch: width < 500, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + port);
    await page.locator('#first-steps').waitFor({ state: 'visible' });
    const auditAccessibility = async (view) => {
      if (width !== 390) return;
      const audit = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(audit.violations.filter((entry) => ['serious', 'critical'].includes(entry.impact))
        .map(({ id, nodes }) => ({ view, id, targets: nodes.map((node) => node.target) })), []);
    };
    await auditAccessibility('welcome');
    assert.equal(await page.locator('#today-list .commitment-card').count(), 0);
    await page.getByRole('button', { name: 'Add your first commitment' }).click();
    await auditAccessibility('capture');
    await page.locator('#commitment-title').fill('Wash clothes');
    await page.getByRole('button', { name: 'Save commitment' }).click();
    await page.locator('#today-list .commitment-card').first().click();
    await auditAccessibility('commitment dialog');
    await page.getByRole('button', { name: 'Start now' }).click();
    await page.locator('#today-list .commitment-card').first().click();
    await page.getByRole('button', { name: 'Partly done' }).click();
    await page.locator('#today-list .commitment-card').first().click();
    await page.getByRole('button', { name: 'Mark done' }).click();
    await page.reload();
    await page.locator('#today-list .status-done').waitFor();
    assert.equal(await page.locator('#first-steps').isVisible(), false);
    await page.locator('.nav-item[data-view="review"]').click();
    await auditAccessibility('review');
    assert.match(await page.locator('#review-progress').innerText(), /1 finished/);
    await page.locator('#reflection-note').fill('Finished the laundry.');
    await page.locator('#close-review').click();
    await page.locator('#today-review-link').getByText('View today’s closed review').waitFor();
    await page.locator('#today-review-link').click();
    assert.match(await page.locator('#day-close-note').innerText(), /Day closed/);
    assert.equal(await page.locator('#reflection-note').inputValue(), 'Finished the laundry.');
    await page.evaluate(async () => {
      const loaded = await PersonioStorage.load({});
      const day = new Date();
      day.setDate(day.getDate() - 2);
      const key = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
      loaded.state.items.unshift({ id: 'overdue-test', title: 'Reply to family', type: 'action', when: 'date', date: key, created: key, state: 'open' });
      await PersonioStorage.save(JSON.stringify(loaded.state));
    });
    await page.reload();
    await page.locator('#focus-title').getByText('Reply to family').waitFor();
    assert.match(await page.locator('#focus-subtitle').innerText(), /earlier day/);
    await page.locator('#focus-action').click();
    await page.getByRole('button', { name: 'Choose a new date' }).waitFor();
    await page.locator('#commitment-dialog .close-button').click();
    await page.locator('#today-list .commitment-card').first().click();
    await page.getByText('More options', { exact: true }).click();
    await page.getByRole('button', { name: 'Plan a new date' }).click();
    await page.locator('#reschedule-time').fill('16:30');
    await page.locator('#reschedule-form button[type="submit"]').click();
    await page.locator('#today-list .commitment-card').first().click();
    await page.getByText('More options', { exact: true }).click();
    await page.getByRole('button', { name: 'Archive commitment' }).click();
    await page.locator('#profile-button').click();
    await page.locator('#show-archive').click();
    await page.getByRole('button', { name: /Restore · Wash clothes/ }).click();
    await page.locator('#archive-dialog .close-button').click();
    await page.locator('#today-list .commitment-card').first().click();
    await page.getByRole('button', { name: 'Mark done' }).click();
    await page.locator('#profile-button').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export-data').click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /personiomg-backup/);
    await page.locator('#data-dialog .close-button').click();
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload();
    await page.locator('#today-list .status-done').waitFor();
    await page.locator('#today-list .commitment-card').first().click();
    await page.getByRole('button', { name: 'Reopen commitment' }).click();
    await page.waitForFunction(async () => (await PersonioStorage.load({})).state.items.find((item) => item.title === 'Wash clothes')?.state === 'open');
    await page.reload();
    await page.locator('#today-list .commitment-card').first().waitFor();
    await context.setOffline(false);
    const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
    assert.ok(dimensions.scroll <= dimensions.viewport, 'Horizontal overflow at ' + width);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('Mobile flow passed at', width);
  }
} finally {
  await browser?.close();
  server.kill();
}
