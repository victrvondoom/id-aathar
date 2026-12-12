import { expect, test, type Page } from '@playwright/test';

const shot = (name: string) => `docs/screenshots/${name}.png`;

/** One simulator tick, through the toolbar, then the next snapshot that includes it. */
async function step(page: Page, rounds: number) {
  const done = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/demo/traffic' && r.request().method() === 'POST');
  await page.getByTestId('sim-step').click();
  expect((await done).ok()).toBe(true);
  await expect(page.getByTestId('sim-rounds')).toContainText(`${rounds} rounds`);
}

test('control room: simulated residents flow through the real verifier, ledger and co-sign', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/live');
  await expect(page.getByRole('heading', { level: 1, name: 'Control room' })).toBeVisible();
  await expect(page.getByTestId('flow-live')).toHaveAttribute('data-state', 'live');
  await expect(page.getByTestId('flow-canvas')).toBeVisible();

  // One full cycle of scenarios, one step at a time.
  for (let i = 1; i <= 11; i++) await step(page, i);

  const tiles = page.getByTestId('decision-tiles');
  await expect(tiles.locator('[data-status="verified"]').first()).toBeVisible();
  await expect(tiles.locator('[data-status="refused"]').first()).toBeVisible();
  // Verifier refusals are named in plain words from the verifier's own codes.
  await expect(page.getByTestId('node-verifier')).toContainText(/Letter was cancelled|Letter already used up|Needs the person's own proof of life|Letter does not cover this purpose/);
  await expect(page.getByTestId('node-ledger').locator('tr[data-status="void"]').first()).toBeVisible();
  await expect(page.getByTestId('node-needs-you')).toContainText('1 question');
  await expect(page.getByTestId('report-headline')).toContainText(/verified and \d+ refused/);
  await page.screenshot({ path: shot('30-control-room-desktop') });

  // The co-sign question: approving signs a real approval, and the bank verifies the withdrawal.
  await page.getByTestId('open-needs-you').click();
  const dialog = page.getByTestId('ask-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('ask-detail')).toContainText('−₹80,000');
  await page.screenshot({ path: shot('31-control-room-needs-you') });
  await dialog.getByTestId('ask-approve').click();
  await expect(dialog.getByTestId('ask-note')).toContainText('verified the withdrawal');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('node-needs-you')).toContainText('0 questions');

  // Ledger rows carry their inclusion proof; the audit node checks the log only grew.
  const row = page.getByTestId('node-ledger').locator('tbody tr').first();
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('node-ledger').getByTestId('ledger-status')).toContainText('is in the log');
  await page.getByTestId('audit-check').click();
  await expect(page.getByTestId('audit-result')).toContainText('Only grew');

  await page.getByTestId('ledger-full').click();
  await expect(page.getByTestId('ledger-dialog')).toBeVisible();
  await page.screenshot({ path: shot('32-control-room-ledger') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ledger-dialog')).toBeHidden();

  // Running mode ticks by itself and pauses on request.
  await page.getByTestId('sim-toggle').click();
  await expect(page.getByTestId('sim-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('sim-rounds')).toContainText('13 rounds', { timeout: 15_000 });
  await page.getByTestId('sim-toggle').click();
  await expect(page.getByTestId('sim-toggle')).toHaveAttribute('aria-pressed', 'false');
});

test('control room on a phone: the same nodes, stacked, in Hindi', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/live');
  await expect(page.getByTestId('flow-stacked')).toBeVisible();
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'नियंत्रण कक्ष' })).toBeVisible();
  await expect(page.getByTestId('node-ledger').locator('tbody tr').first()).toBeVisible();
  await page.screenshot({ path: shot('33-control-room-mobile-hi'), fullPage: true });
  await page.getByRole('button', { name: 'English' }).click();
});
