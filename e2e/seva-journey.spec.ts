import { expect, test, type Page } from '@playwright/test';

const shot = (name: string) => `docs/screenshots/${name}.png`;
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function getAadhaar(page: Page, profile = 'kamla') {
  await page.goto(`/wallet/${profile}`);
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
}

test('composite journey: eye appointment → missing cards explained → chosen detour → return → approve → evidence and simulated outcome', async ({ page }) => {
  // 1. The plan is a device preview. Kamla has no cards yet.
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
  await page.goto('/services?profile=kamla&service=eye-appointment');
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'needs-credential');
  await expect(page.getByTestId('service-missing-aadhaar')).toBeVisible();
  expect(posts).toEqual([]);

  // 2. Aadhaar first, in the wallet, then back to the same plan for the same person.
  await page.getByRole('link', { name: 'Get the Aadhaar card in the wallet' }).click();
  await expect(page).toHaveURL(/\/wallet\/kamla/);
  await expect(page.getByTestId('wallet-return')).toBeVisible();
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
  await page.getByTestId('wallet-return').getByRole('link', { name: 'Back to the service plan' }).click();
  await expect(page).toHaveURL(/\/services\?profile=kamla&service=eye-appointment/);

  // 3. PMJAY is still missing. The detour starts only on an explicit choice.
  await expect(page.getByTestId('service-missing-aadhaar')).toHaveCount(0);
  await expect(page.getByTestId('service-next-steps')).toContainText('Ayushman (PM-JAY) card');
  await page.getByTestId('service-next-steps').getByRole('button', { name: /Get a demo Ayushman card/ }).click();
  const confirm = page.getByTestId('detour-confirm');
  await expect(confirm).toContainText('No card is issued automatically');
  await expect(confirm.getByRole('heading')).toBeFocused();
  await expect(page.getByTestId('service-eye-appointment')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: shot('24-seva-detour-choice'), fullPage: true });
  await confirm.getByRole('button', { name: 'Yes, get this card first' }).click();
  await expect(page.getByTestId('service-ayushman-enrolment')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('seva-detour')).toContainText('Getting a card needed for: Book an eye appointment');

  // 4. An interrupted step (reload) keeps the detour.
  await page.reload();
  await expect(page.getByTestId('seva-detour')).toBeVisible();
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');

  // 5. Enrolment is reviewed and approved in Kamla's own wallet; the card is added only by choice.
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  let consent = page.getByRole('dialog');
  await expect(consent.getByTestId('consent-principal')).toContainText('Kamla Devi, yourself');
  await consent.getByRole('button', { name: 'Share these' }).click();
  await expect(consent.getByTestId('share-result')).toContainText('Shared and verified');
  await expect(consent.getByTestId('offer-choice')).toBeVisible();
  await consent.getByRole('button', { name: 'Add Ayushman card' }).click();
  await expect(consent.getByText('Your Ayushman card has been issued and added.')).toBeVisible();
  await consent.getByTestId('return-to-origin').click();

  // 6. Back on the original service: plan rebuilt from the current wallet, still Kamla.
  await expect(page).toHaveURL(/\/services\?profile=kamla&service=eye-appointment/);
  await expect(page.getByTestId('seva-returned')).toBeVisible();
  await expect(page.getByTestId('seva-policy-changed')).toHaveCount(0);
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  await expect(page.getByLabel('Whose wallet?')).toHaveValue('kamla');

  // 7. Review and approve the exact presentation.
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  consent = page.getByRole('dialog');
  await expect(consent.getByTestId('service-consent')).toContainText('eye-appointment');
  await expect(consent.getByText('Ayushman card number', { exact: true })).toBeVisible();
  await consent.getByRole('button', { name: 'Share these' }).click();
  await expect(consent.getByTestId('share-not-completed')).toContainText('Verified is not the same as done');
  await consent.getByTestId('see-journey').click();

  // 8. Evidence and outcome: verified first, completed only when the simulated service confirms.
  const panel = page.getByTestId('journey-panel');
  await expect(panel).toHaveAttribute('data-completed', 'false');
  await expect(panel.locator('[data-dimension="verification"]')).toHaveAttribute('data-state', 'done');
  await expect(panel.locator('[data-dimension="verification"]')).toHaveAttribute('data-source', 'verifier');
  await expect(page.getByTestId('journey-simulated')).toContainText('no real hospital');
  await expect(page.getByTestId('journey-principal')).toContainText('Kamla Devi, in their own wallet');
  await expect(panel).toHaveAttribute('data-stage', 'completed', { timeout: 15_000 });
  await expect(panel.locator('[data-dimension="action-outcome"]')).toHaveAttribute('data-state', 'done');
  await expect(panel.locator('[data-dimension="action-outcome"]').getByTestId('simulated-label')).toBeVisible();
  await page.getByTestId('journey-technical').locator('summary').first().click();
  await expect(page.getByTestId('receipt-match')).toContainText('Matches the signed receipt held here');
  expect(new URL(page.url()).search).not.toMatch(/eyJ|~|vp_token|Kamla/);
  await page.screenshot({ path: shot('25-seva-evidence-outcome'), fullPage: true });

  // 9. Narrow screen: long ids collapse, nothing overflows.
  await page.setViewportSize({ width: 360, height: 780 });
  expect(await noOverflow(page)).toBe(true);
  await page.screenshot({ path: shot('26-seva-evidence-mobile'), fullPage: true });
});

test('cancel, decline and profile switch never lose or move the journey', async ({ page }) => {
  await getAadhaar(page, 'kamla');
  await page.goto('/services?profile=kamla&service=eye-appointment');
  await page.getByTestId('service-next-steps').getByRole('button', { name: /Get a demo Ayushman card/ }).click();
  await page.getByTestId('detour-confirm').getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByTestId('detour-confirm')).toHaveCount(0);
  await expect(page.getByTestId('service-eye-appointment')).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('service-next-steps').getByRole('button', { name: /Get a demo Ayushman card/ }).click();
  await page.getByRole('button', { name: 'Yes, get this card first' }).click();
  // Decline in the wallet: nothing shared, the detour is still there to resume.
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Decline' }).click();
  await page.goto('/services?profile=kamla&service=ayushman-enrolment');
  await expect(page.getByTestId('seva-detour')).toBeVisible();
  const panel = page.getByTestId('journey-panel');
  await expect(panel).toHaveAttribute('data-stage', 'awaiting-consent');
  await expect(panel.locator('[data-dimension="consent"]')).toHaveAttribute('data-state', 'waiting');
  await expect(panel.getByRole('button', { name: 'Open the request in the wallet' })).toBeVisible();

  // Another resident never inherits Kamla's journey.
  await page.getByLabel('Whose wallet?').selectOption('ravi');
  await expect(page.getByTestId('seva-other-profile')).toContainText('belongs to Kamla Devi');
  await expect(page.getByTestId('seva-detour')).toHaveCount(0);
  await expect(page.getByTestId('journey-panel')).toHaveCount(0);

  // Cancelling the detour returns to the original service.
  await page.getByLabel('Whose wallet?').selectOption('kamla');
  await page.getByTestId('service-ayushman-enrolment').click();
  await page.getByRole('button', { name: 'Cancel this detour' }).click();
  await expect(page.getByTestId('service-eye-appointment')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('seva-detour')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('pratinidhi.seva.detour'))).toBeNull();
});

test('a changed policy after a detour asks for a fresh review', async ({ page }) => {
  await getAadhaar(page, 'kamla');
  await page.goto('/services?profile=kamla&service=eye-appointment');
  await page.getByTestId('service-next-steps').getByRole('button', { name: /Get a demo Ayushman card/ }).click();
  await page.getByRole('button', { name: 'Yes, get this card first' }).click();
  // Simulate the hospital publishing a new policy while Kamla was away.
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('pratinidhi.seva.detour')!);
    localStorage.setItem('pratinidhi.seva.detour', JSON.stringify({ ...d, originPolicyDigest: 'x'.repeat(43) }));
  });
  await page.reload(); // Kamla comes back later
  await page.getByRole('button', { name: /Back to/ }).click();
  await expect(page.getByTestId('seva-policy-changed')).toContainText('Review the evidence again');
});

test('a simulated service failure is shown as failed, with the evidence intact and recovery guidance', async ({ page }) => {
  await getAadhaar(page, 'kamla');
  await page.goto('/services?profile=kamla&service=bank-passbook');
  await page.locator('summary', { hasText: 'Demo setting: simulated service outcome' }).click();
  await page.getByLabel('Simulated service outcome').selectOption('fail');
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/services/bank-passbook/requests');
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  expect((await created).request().postDataJSON()).toMatchObject({ simulate: 'fail' });
  const consent = page.getByRole('dialog');
  await consent.getByRole('button', { name: 'Share these' }).click();
  await consent.getByTestId('see-journey').click();
  const panel = page.getByTestId('journey-panel');
  await expect(panel).toHaveAttribute('data-stage', 'service-failed', { timeout: 15_000 });
  await expect(panel).toHaveAttribute('data-completed', 'false');
  await expect(panel.locator('[data-dimension="verification"]')).toHaveAttribute('data-state', 'done');
  await expect(panel.locator('[data-dimension="action-outcome"]')).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('journey-next')).toContainText('fresh request');
  await page.screenshot({ path: shot('27-seva-service-failed'), fullPage: true });
  await page.getByRole('button', { name: 'Start a fresh request' }).click();
  await expect(page.getByTestId('journey-panel')).toHaveCount(0);
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
});

test('voice guide answers in English and Hindi and refuses to approve by voice', async ({ page }) => {
  await page.addInitScript(() => {
    // A stand-in speech recogniser: whatever is "heard" comes from window.__say.
    class FakeRecognition {
      lang = 'en-IN'; interimResults = false; maxAlternatives = 1;
      onresult: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null; onend: (() => void) | null = null;
      start() { setTimeout(() => { this.onresult?.({ results: [[{ transcript: (window as unknown as { __say: string }).__say }]] }); this.onend?.(); }, 10); }
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
    (window as unknown as { __say: string }).__say = 'yes share it now';
  });
  await getAadhaar(page, 'kamla');
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST') posts.push(r.url()); });
  await page.goto('/services?profile=kamla&service=bank-passbook');
  const guide = page.getByTestId('voice-guide');
  await guide.getByRole('button', { name: 'Ask by voice' }).click();
  await expect(page.getByTestId('voice-reply')).toContainText('cannot approve or share anything by voice');
  await page.evaluate(() => { (window as unknown as { __say: string }).__say = 'what is needed'; });
  await guide.getByRole('button', { name: 'Ask by voice' }).click();
  await expect(page.getByTestId('voice-reply')).toContainText('Name');
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await page.evaluate(() => { (window as unknown as { __say: string }).__say = 'हाँ साझा करो'; });
  await guide.getByRole('button', { name: 'बोलकर पूछें' }).click();
  await expect(page.getByTestId('voice-reply')).toContainText('आवाज़ से कुछ भी स्वीकृत');
  expect(posts).toEqual([]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
