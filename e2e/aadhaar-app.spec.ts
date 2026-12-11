import { expect, test } from '@playwright/test';

test('Aadhaar App format: desk shows a maadhaar.com QR, Kamla answers it at the UIDAI callback, desk verifies', async ({ page, context }) => {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(page.getByText('कमला देवी')).toBeVisible();

  const desk = await context.newPage();
  await desk.goto('/ovse');
  await desk.getByTestId('ovse-uidai').click();
  await expect(desk.getByAltText('Verification request QR code')).toBeVisible();
  const href = (await desk.getByTestId('ovse-link').getAttribute('href'))!;
  expect(decodeURIComponent(new URL(href).searchParams.get('request_uri')!)).toMatch(/^https:\/\/maadhaar\.com\/openid\?value=\d+$/);

  // Paste into the wallet tab that is already open: it read the trust registry while downloading the card,
  // before this desk had its UIDAI-format key, so the link must not be judged against that stale copy.
  await page.getByLabel('Request link').fill(decodeURIComponent(new URL(href).searchParams.get('request_uri')!));
  await page.getByRole('button', { name: 'Check request' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('[data-verdict]')).toHaveAttribute('data-verdict', 'safe');
  await expect(sheet.getByText('Above 75', { exact: false })).toBeVisible();
  await expect(sheet.getByText('Date of birth', { exact: true })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Share these' }).click();
  const result = sheet.getByTestId('share-result');
  await expect(result).toContainText('Shared and verified');
  await expect(result).toHaveClass(/bg-teal-soft/); // receipt present and its presentation digest matches what was sent

  const session = desk.getByTestId('ovse-session').first();
  await expect(session).toContainText('Verified', { timeout: 10_000 });
  await expect(session.getByTestId('ovse-uidai-chip')).toBeVisible();
  await expect(session).toContainText('Age above 75'); // the desk list masks names (K••• D•••)
  await expect(session).toContainText('Presented by the key the credential is bound to');
});
