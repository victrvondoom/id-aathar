import { expect, test } from '@playwright/test';

test('Aadhaar Secure QR → VC: on-device signature check, photo-of-QR decode, mobile binding + one-time code', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/wallet/meena');
  await page.getByRole('button', { name: /Import from your Aadhaar Secure QR/ }).click();
  await page.getByRole('button', { name: /Sample QR/ }).click();
  const preview = page.getByTestId('secure-qr-preview');
  await expect(preview).toContainText('Signature verified on this phone');
  await expect(preview).toContainText('Meena Sharma');
  await expect(preview).toContainText('xxxx-xxxx-6402');

  // Tampering with a single digit breaks it.
  const box = page.getByLabel('Secure QR digits');
  const digits = await box.inputValue();
  await box.fill(digits.slice(0, 200) + (digits[200] === '1' ? '2' : '1') + digits.slice(201));
  await expect(page.getByTestId('secure-qr').getByRole('alert')).toBeVisible();
  await expect(preview).toHaveCount(0);

  // A photo of the QR (as on a printed card) decodes with the camera-free path too.
  const png = await page.locator('img[alt="Sample Secure QR"]').evaluate(async (img: HTMLImageElement) => {
    const c = document.createElement('canvas'); c.width = img.naturalWidth * 4; c.height = img.naturalHeight * 4;
    const x = c.getContext('2d')!; x.imageSmoothingEnabled = false; x.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png').split(',')[1]!;
  });
  await page.locator('input[type=file]').setInputFiles({ name: 'aadhaar-qr.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(preview).toContainText('Meena Sharma');
  await page.screenshot({ path: 'docs/screenshots/19-secure-qr-preview.png' });

  // Wrong mobile is refused by the issuer; the right one gets a one-time code, and the code yields the VC.
  const mobile = page.getByLabel('Mobile number registered with this Aadhaar');
  await mobile.fill('9123456789');
  await page.getByRole('button', { name: 'Send code to my mobile' }).click();
  await expect(page.getByRole('alert').first()).toContainText(/mobile/i);
  await mobile.fill('9000006402');
  await page.getByRole('button', { name: 'Send code to my mobile' }).click();
  await expect(page.getByTestId('otp-sent')).toContainText('6402');
  const sms = await page.getByTestId('simulated-sms').innerText();
  const code = sms.match(/\b(\d{6})\b/)![1]!;
  const box6 = page.getByLabel('6-digit code');
  await box6.fill(code === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Verify code and create my Aadhaar VC' }).click();
  await expect(page.getByRole('alert').first()).toContainText(/tries left/i);
  await box6.fill(code);
  await page.getByRole('button', { name: 'Verify code and create my Aadhaar VC' }).click();
  await expect(page.getByTestId('vc-source')).toContainText('Secure QR');
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toContainText('Meena Sharma');
  await page.screenshot({ path: 'docs/screenshots/20-secure-qr-vc.png' });

  // Assurance: the bank's KYC needs a face-verified Aadhaar. Kavach says so before anything is shared; one face check upgrades.
  await page.goto('/raksha');
  await page.getByTestId('desk-5').getByRole('button', { name: 'Create request' }).click();
  await page.getByTestId('desk-link-5').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('needs a face-verified Aadhaar');
  await expect(sheet.getByRole('button', { name: 'Share these' })).toHaveCount(0);
  await page.screenshot({ path: 'docs/screenshots/21-assurance-upgrade.png' });
  await sheet.getByRole('button', { name: 'Upgrade with face check' }).click();
  await expect(sheet).not.toContainText('needs a face-verified Aadhaar');
  await sheet.getByRole('button', { name: 'Share these' }).click();
  await expect(sheet.getByTestId('share-result')).toContainText('Shared and verified');
  await page.goto('/raksha');
  await expect(page.getByTestId('desk-5')).toContainText('Verified');
});
