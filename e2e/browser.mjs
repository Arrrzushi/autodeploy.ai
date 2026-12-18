/*
 * The same thing by hand: opens the page in Chrome, connects it to the server,
 * fills in the form, watches the run and checks the signed record.
 */
import { promises as fs } from 'node:fs';
import { chromium } from 'playwright-core';

const PAGE = process.env.PAGE_URL ?? 'http://127.0.0.1:8106';
const OUT = process.env.SHOTS ?? 'shots';
await fs.mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
try {
  await page.goto(`${PAGE}/#/new`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText('Your server').waitFor();
  await page.getByLabel('Repository', { exact: true }).fill('https://example.com/not/github');
  await page.getByRole('button', { name: 'Start the run' }).click();
  await page.getByText('Only github.com repositories are supported.').waitFor();
  await page.getByLabel('Repository', { exact: true }).fill('https://github.com/render-examples/express-hello-world');
  await shot('1-new-deploy');
  await page.getByRole('button', { name: 'Start the run' }).click();
  await page.waitForURL(/#\/runs\/[a-z0-9]{12}$/);
  const id = page.url().split('/').pop();
  const api = async (path, init) => (await fetch(`http://127.0.0.1:8206/api/runs/${id}${path}`, init)).json();
  let run = await api('');
  for (let taken = false; run.status === 'queued' || run.status === 'running'; run = await api('')) {
    if (!taken && run.gates.build.status === 'running') { await shot('2-building'); taken = true; }
    await page.waitForTimeout(1000);
  }
  console.log(`The run from the page ended as: ${run.status}`);
  if (run.status !== 'released' && run.gates.vulnerabilities.status !== 'held') throw new Error(JSON.stringify(run.gates));
  await page.waitForTimeout(9000); // the boat needs a moment to get there
  await shot('3-result');
  if (run.status === 'held') {
    const { thresholdPolicy } = await import('../shared/policy.ts');
    const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const before = await (await fetch('http://127.0.0.1:8206/api/policy')).json();
    await fetch('http://127.0.0.1:8206/api/policy', json('PUT', { ...thresholdPolicy(null), exploited: 'follow' }));
    await api('/recheck', { method: 'POST' });
    do { await page.waitForTimeout(1000); run = await api(''); } while (run.status === 'queued' || run.status === 'running');
    await fetch('http://127.0.0.1:8206/api/policy', json('PUT', before));
    await page.reload();
    await page.waitForTimeout(9000);
    await shot('4-released');
    await page.getByText('Every finding is allowed or recorded').waitFor({ timeout: 5000 });
  }
  if (run.status !== 'released') throw new Error(`Not released: ${run.status}`);
  await page.goto(`${PAGE}/#/runs/${id}/record`);
  await page.getByRole('button', { name: 'Check signature' }).click();
  await page.getByText('Signature and inventory hash both match.').waitFor();
  await shot('5-record');
  await page.goto(`${PAGE}/#/runs`);
  await page.getByText('express-hello-world').first().waitFor();
  await shot('6-runs');
  await api('/stop', { method: 'POST' });
  if (errors.length) throw new Error(`Console errors:\n${errors.join('\n')}`);
  console.log('The page works against the real server.');
} catch (error) {
  await shot('failed');
  console.error(errors.join('\n'));
  throw error;
} finally {
  await browser.close();
}
