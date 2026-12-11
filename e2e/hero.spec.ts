import { expect, test } from '@playwright/test';

const shot = (name: string) => `docs/screenshots/${name}.png`;

test('hero journey: Kamla → Ravi → Sahayak AI books → hospital verifies → Kamla revokes', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  // Ravi opens his wallet once (publishes his contact card, as if he showed his QR).
  await page.goto('/wallet/ravi');
  await expect(page.getByText('No permission letters yet', { exact: false }).or(page.getByRole('button', { name: /Verify face/ }))).toBeVisible();

  // Kamla: Aadhaar VC via OID4VCI
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(page.getByText('Kamla Devi').first()).toBeVisible();
  await expect(page.getByText('कमला देवी')).toBeVisible();

  // Ayushman Vay Vandana via age-band proof
  await page.getByRole('button', { name: 'Check eligibility' }).click();
  const sheet = page.getByRole('dialog');
  const verdict = sheet.locator('[data-verdict]');
  await expect(verdict).toHaveAttribute('data-verdict', 'safe');
  await expect(sheet.getByText('Above 75', { exact: false })).toBeVisible();
  await expect(sheet.getByText('Date of birth', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: shot('02-kavach-safe') });
  await sheet.getByRole('button', { name: 'Share these' }).click();
  // The offered card is added only when Kamla chooses to add it.
  await expect(sheet.getByTestId('offer-choice')).toBeVisible();
  await sheet.getByRole('button', { name: 'Add Ayushman card' }).click();
  await expect(sheet.getByText(/Ayushman card has been issued/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Ayushman Vay Vandana', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: shot('01-wallet-cards'), fullPage: true });

  // Grant a permission letter to Ravi
  await page.getByRole('button', { name: 'Permission letters' }).click();
  await page.getByRole('button', { name: 'Sign & send to Ravi' }).click();
  const link = await page.getByTestId('drop-link').getAttribute('href');
  expect(link).toContain('#drop=');
  await page.screenshot({ path: shot('03-mandate-granted'), fullPage: true });

  // Ravi opens the encrypted drop and hands a narrower letter to Sahayak AI
  await page.goto(link!);
  await expect(page.getByText(/gave you a permission letter for Kamla Devi/)).toBeVisible();
  await page.getByRole('button', { name: /Let Sahayak AI book it/ }).click();
  await expect(page.getByText('Handed to Sahayak AI')).toBeVisible();
  await page.screenshot({ path: shot('04-ravi-redelegates'), fullPage: true });

  // Agent books
  await page.goto('/agent');
  await expect(page.getByTestId('agent-mandate')).toHaveCount(1);
  await page.getByRole('button', { name: 'Run task' }).click();
  await expect(page.getByTestId('task-result')).toContainText('Not complete until the service confirms');
  await page.screenshot({ path: shot('05-agent-trace'), fullPage: true });

  // Hospital sees the chain of trust
  await page.goto('/ovse');
  await expect(page.getByTestId('ovse-session').first()).toContainText('Sahayak AI');
  await expect(page.getByTestId('ovse-session').first()).toContainText('Ravi Kumar → Sahayak AI');
  await page.screenshot({ path: shot('06-hospital-chain'), fullPage: true });

  // Kamla is notified and revokes the root; cascade reaches the agent
  await page.goto('/wallet/kamla');
  await expect(page.getByText(/used your permission at/)).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Permission letters' }).click();
  await page.getByRole('button', { name: 'Revoke now' }).click();
  await expect(page.getByLabel('revoked')).toBeVisible({ timeout: 10_000 });
  await page.goto('/agent');
  await expect(page.getByTestId('agent-mandate')).toContainText('revoked');
  await page.getByRole('button', { name: 'Run task' }).click();
  await expect(page.getByTestId('task-result')).toContainText('Stopped');
});

test('Kavach blocks the fake KYC request, in Hindi', async ({ page }) => {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(page.getByText('कमला देवी')).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await page.getByRole('button', { name: 'धोखाधड़ी अनुरोध आज़माएँ' }).click();
  const sheet = page.getByRole('dialog');
  const verdict = sheet.locator('[data-verdict]');
  await expect(verdict).toHaveAttribute('data-verdict', 'danger');
  await expect(sheet.getByRole('button', { name: 'साझा करें' })).toHaveCount(0);
  await expect(sheet).toContainText('रुकिए');
  await page.screenshot({ path: shot('07-kavach-scam-hi') });
});

test('patient self-presents at the hospital desk via QR link', async ({ page, context }) => {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(page.getByText('कमला देवी')).toBeVisible();
  await page.goto('/ovse');
  await page.getByRole('button', { name: 'Show QR to patient' }).click();
  await expect(page.getByAltText('Verification request QR code')).toBeVisible();
  const href = await page.getByTestId('ovse-link').getAttribute('href');
  const w = await context.newPage();
  await w.goto(href!);
  const sheet = w.getByRole('dialog');
  // No Ayushman card in this fresh context's wallet → still lets her share the Aadhaar part? Kavach decides.
  await expect(sheet).toBeVisible();
  await w.screenshot({ path: shot('08-hospital-request') });
});
