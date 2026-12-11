import { expect, test } from '@playwright/test';

test('service planning stays on-device and guides a missing-card journey in English and Hindi', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.goto('/services?profile=kamla&service=eye-appointment');
  const status = page.getByTestId('service-plan-status');
  await expect(status).toHaveAttribute('data-status', 'needs-credential');
  await expect(page.getByRole('button', { name: 'Review in wallet' })).toHaveCount(0);
  // No Aadhaar card yet: that is explained first, with a way into the wallet and back.
  await expect(page.getByTestId('service-missing-aadhaar')).toContainText('Aadhaar card is not in this wallet yet');
  await expect(page.getByTestId('preview-badge')).toContainText('not verified');
  await expect(page.getByTestId('preview-dimensions').locator('[data-dimension="planned"]')).toHaveAttribute('data-state', 'preview');
  await page.getByTestId('service-ayushman-enrolment').click();
  await expect(page.getByTestId('service-ayushman-enrolment')).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toHaveAttribute('data-status', 'needs-credential');
  await page.getByLabel('Whose wallet?').selectOption('meena');
  await expect(status).toHaveAttribute('data-status', 'needs-credential');
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('सेवा मार्गदर्शक');
  await expect(status).toContainText('अभी एक कार्ड या फ़ील्ड चाहिए');
  expect(posts).toEqual([]);
});

test('a minimal bank plan creates only policy metadata, then wallet consent produces a signed receipt', async ({ page }) => {
  // Fresh browser state and fresh issuance avoid relying on another test's keys or credentials.
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByText('कमला देवी', { exact: true })).toBeVisible();

  const posts: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.goto('/services?profile=kamla&service=bank-passbook');
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('service-disclosure-counts')).toContainText(/2 of \d+ available fields would be shared/);
  expect(posts).toEqual([]);
  await page.screenshot({ path: 'docs/screenshots/22-seva-bank-plan.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Review in wallet' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'docs/screenshots/23-seva-bank-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

  const created = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/services/bank-passbook/requests' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const sent = response.request().postDataJSON();
  expect(Object.keys(sent).sort()).toEqual(['policyDigest', 'policyVersion']);
  expect(sent.policyDigest).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const result = await response.json();
  expect(result.policy_digest).toBe(sent.policyDigest);

  const consent = page.getByRole('dialog');
  await expect(consent.getByTestId('service-consent')).toContainText('bank-passbook');
  await expect(consent.getByTestId('service-consent')).toContainText(sent.policyVersion);
  await expect(consent.getByTestId('service-consent')).toContainText(sent.policyDigest);
  await expect(consent.getByRole('button', { name: 'Share these' })).toBeVisible();
  const verified = page.waitForResponse((r) => /\/api\/ovse\/requests\/[^/]+\/response$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
  await consent.getByRole('button', { name: 'Share these' }).click();
  const verdict = await (await verified).json();
  expect(verdict.status).toBe('verified');
  expect(verdict.receipt).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  await expect(consent.getByTestId('share-result')).toContainText('Shared and verified');
  await consent.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Consent receipts (signed by the verifier)' })).toBeVisible();
  await expect(page.getByText('Aravali Kisan Bank, Jhunjhunu (demo)', { exact: true })).toBeVisible();
});

test('a false age predicate asks for review and cannot create a service request', async ({ page }) => {
  await page.goto('/wallet/ravi');
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toContainText('Ravi Kumar');
  const posts: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.goto('/services?profile=ravi&service=ayushman-enrolment');
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'needs-review');
  await expect(page.getByTestId('service-plan')).toContainText('not a decision about real benefit eligibility');
  await expect(page.getByRole('button', { name: 'Review in wallet' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Review required upgrade' })).toHaveCount(0);
  expect(posts).toEqual([]);
});

test('a Secure QR card reaches the bank upgrade flow before identity evidence can be shared', async ({ page }) => {
  await page.goto('/wallet/meena');
  await page.getByRole('button', { name: /Import from your Aadhaar Secure QR/ }).click();
  await page.getByRole('button', { name: /Sample QR/ }).click();
  await expect(page.getByTestId('secure-qr-preview')).toContainText('Meena Sharma');
  await page.getByLabel('Mobile number registered with this Aadhaar').fill('9000006402');
  await page.getByRole('button', { name: 'Send code to my mobile' }).click();
  const code = (await page.getByTestId('simulated-sms').innerText()).match(/\b(\d{6})\b/)![1]!;
  await page.getByLabel('6-digit code').fill(code);
  await page.getByRole('button', { name: 'Verify code and create my Aadhaar VC' }).click();
  await expect(page.getByTestId('vc-source')).toContainText('Secure QR');
  await page.goto('/services?profile=meena&service=bank-passbook');
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'needs-upgrade');
  await page.getByRole('button', { name: 'Review required upgrade' }).click();
  const consent = page.getByRole('dialog');
  await expect(consent.getByTestId('service-consent')).toContainText('bank-passbook');
  await expect(consent.getByRole('button', { name: 'Share these' })).toHaveCount(0);
  await consent.getByRole('button', { name: 'Upgrade with face check' }).click();
  await expect(consent.getByRole('button', { name: 'Share these' })).toBeVisible();
  await consent.getByRole('button', { name: 'Share these' }).click();
  await expect(consent.getByTestId('share-result')).toContainText('Shared and verified');
});
