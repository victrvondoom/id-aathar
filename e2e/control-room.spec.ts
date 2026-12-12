import { expect, test, type Page } from '@playwright/test';

const shot = (name: string) => `docs/screenshots/${name}.png`;

/** One simulator round, through the toolbar, then the next snapshot that includes it. */
async function step(page: Page, rounds: number) {
  const done = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/demo/traffic' && r.request().method() === 'POST');
  await page.getByTestId('sim-step').click();
  expect((await done).ok()).toBe(true);
  await expect(page.getByTestId('sim-rounds')).toContainText(`${rounds} rounds run`);
}

test('control room: simulated residents flow through the real verifier, log and co-sign', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/live');
  await expect(page.getByRole('heading', { level: 1, name: 'Control room' })).toBeVisible();
  await expect(page.getByTestId('flow-live')).toHaveAttribute('data-state', 'live');

  // One full cycle of scenarios, one round at a time.
  for (let i = 1; i <= 11; i++) await step(page, i);

  const requests = page.getByTestId('requests-table');
  await expect(requests.locator('[data-status="verified"]').first()).toBeVisible();
  await expect(requests.locator('[data-status="refused"]').first()).toBeVisible();
  await expect(requests.locator('[data-status="blocked"]').first()).toBeVisible();
  // Refusals are named in plain words from the verifier's own codes.
  await expect(requests).toContainText(/Letter was cancelled|Letter already used up|Needs the person's own proof of life|Letter does not cover this purpose/);
  await expect(page.getByTestId('cr-figures')).toContainText('Refused');
  await expect(page.getByTestId('asks-count')).toHaveText('1 question');

  // A row opens to show the verifier's code.
  await page.getByTestId('filter-refused').click();
  await requests.locator('tbody tr').first().click();
  await expect(requests.locator('.cr-detail')).toContainText(/status\.|scope\.|presence\./);
  await page.getByTestId('filter-all').click();
  await page.screenshot({ path: shot('30-control-room-desktop') });

  // The co-sign question: approving signs a real approval, and the bank verifies the withdrawal.
  const asks = page.getByTestId('node-needs-you');
  await expect(asks.getByTestId('ask-detail')).toContainText('₹80,000');
  await asks.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('31-control-room-needs-you'), clip: { x: 1040, y: 300, width: 400, height: 460 } });
  await asks.getByTestId('ask-approve').click();
  await expect(asks.getByTestId('ask-note')).toContainText('verified the withdrawal');
  await expect(page.getByTestId('asks-count')).toHaveText('0 questions');

  // Refusal reasons are grouped by the verifier's code.
  await page.getByTestId('tab-reasons').click();
  await expect(page.getByTestId('reasons-table')).toContainText('status.revoked');

  // Log rows carry their inclusion proof; the integrity panel checks the log only grew.
  await page.getByTestId('tab-log').click();
  await page.getByTestId('ledger-check').first().click();
  await expect(page.getByTestId('ledger-status')).toContainText('is in the log');
  await expect(page.getByTestId('node-ledger').locator('tr[data-status="void"]').first()).toBeVisible();
  await page.getByTestId('audit-check').click();
  await expect(page.getByTestId('audit-result')).toContainText('Only grew');
  await page.getByTestId('cr-activity').scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('32-control-room-ledger') });

  // Continuous mode runs rounds by itself and pauses on request.
  await page.getByTestId('sim-toggle').click();
  await expect(page.getByTestId('sim-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('sim-rounds')).toContainText('13 rounds run', { timeout: 15_000 });
  await page.getByTestId('sim-toggle').click();
  await expect(page.getByTestId('sim-toggle')).toHaveAttribute('aria-pressed', 'false');
});

test('control room on a phone, in Hindi: no sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/live');
  await expect(page.getByTestId('flow-console')).toBeVisible();
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'नियंत्रण कक्ष' })).toBeVisible();
  await expect(page.getByTestId('requests-table').locator('tbody tr').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: shot('33-control-room-mobile-hi'), fullPage: true });
  await page.getByRole('button', { name: 'English' }).click();
});
