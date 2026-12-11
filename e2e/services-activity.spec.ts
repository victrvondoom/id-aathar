import { expect, test, type Page } from '@playwright/test';

const rowFor = (page: Page, ref: string) => page.locator(`[data-testid="activity-item"][data-ref="${ref}"]`);

async function getAadhaar(page: Page) {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
}

/** Creates the request and opens the consent sheet; deliberately does not approve it. */
async function reviewBank(page: Page, scenario: 'confirm' | 'pending' | 'fail' = 'confirm') {
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  if (scenario !== 'confirm') {
    await page.locator('summary', { hasText: 'Demo setting: simulated service outcome' }).click();
    await page.getByLabel('Simulated service outcome').selectOption(scenario);
  }
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/services/bank-passbook/requests' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const result = await response.json();
  await expect(page.getByRole('dialog').getByTestId('consent-principal')).toContainText('Kamla Devi, yourself');
  return result.id as string;
}

async function approveAndObserve(page: Page, stage = 'completed') {
  const consent = page.getByRole('dialog');
  await consent.getByRole('button', { name: 'Share these' }).click();
  await expect(consent.getByTestId('share-result')).toContainText('Shared and verified');
  await consent.getByTestId('see-journey').click();
  await expect(page.getByTestId('journey-panel')).toHaveAttribute('data-stage', stage, { timeout: 15_000 });
}

async function openMyServices(page: Page) {
  // Stay in the application while the just-observed status finishes saving. Reload is tested below.
  await page.getByRole('link', { name: /^My services\b/ }).first().click();
  await expect(page.getByTestId('activity-page')).toBeVisible();
}

async function walletReceipts(page: Page) {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-wallet');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('wallets').objectStore('wallets').get('kamla');
      request.onerror = () => { db.close(); reject(request.error); };
      request.onsuccess = () => { const receipts = request.result.receipts as string[]; db.close(); resolve(receipts); };
    };
  }));
}

/** A local browser fixture: keep the JWT structure for the first case, break it for the second. */
async function corruptStoredReceipt(page: Page, variant: 'forged' | 'malformed') {
  return page.evaluate(async (variant) => {
    const token = await new Promise<string>((resolve, reject) => {
      const open = indexedDB.open('pratinidhi-wallet');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('wallets', 'readwrite');
        const store = tx.objectStore('wallets');
        const request = store.get('kamla');
        let changed = '';
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const wallet = request.result;
          if (variant === 'malformed') changed = 'not-a-receipt';
          else {
            const [header, payload, signature] = (wallet.receipts[0] as string).split('.');
            const decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload!.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
            decoded.verifier_name = 'Changed locally for the integrity test';
            const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(decoded)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            changed = `${header}.${encoded}.${signature}`; // The original signature cannot authenticate the changed payload.
          }
          store.put({ ...wallet, receipts: [changed, ...wallet.receipts.slice(1)] });
        };
        tx.oncomplete = () => { db.close(); resolve(changed); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
    return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }, variant);
}

test('same-service attempts survive reload and profile changes; a fresh request needs fresh consent', async ({ page }) => {
  await getAadhaar(page);
  await page.goto('/services?profile=kamla&service=bank-passbook');
  const first = await reviewBank(page, 'fail');
  await approveAndObserve(page, 'service-failed');
  await openMyServices(page);
  await expect(rowFor(page, first)).toHaveAttribute('data-status', 'service-failed');

  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
  await rowFor(page, first).getByTestId('activity-fresh').click();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({ profile: 'kamla', service: 'bank-passbook', fresh: '1', previous: first });
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('journey-panel')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(posts).toEqual([]);

  const second = await reviewBank(page, 'pending');
  expect(second).not.toBe(first);
  expect(posts.some((path) => /^\/api\/ovse\/requests\/[^/]+\/response$/.test(path))).toBe(false);
  // Opening a credential-bearing wallet can send its maintenance heartbeat, but no other POST is allowed yet.
  expect(posts.filter((path) => path !== '/api/status/heartbeat')).toEqual(['/api/services/bank-passbook/requests']);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Share these' })).toBeVisible();
  await approveAndObserve(page, 'service-pending');
  await openMyServices(page);
  await expect(page.getByTestId('activity-item')).toHaveCount(2);
  await expect(rowFor(page, first)).toHaveAttribute('data-status', 'service-failed');
  await expect(rowFor(page, second)).toHaveAttribute('data-status', 'service-pending');
  await page.reload();
  await expect(page.getByTestId('activity-item')).toHaveCount(2);
  await expect(rowFor(page, second).getByRole('link', { name: 'View previous', exact: true })).toHaveAttribute('href', `/activity?profile=kamla&ref=${first}`);
  await page.getByTestId('activity-profile').selectOption('ravi');
  await expect(page.getByTestId('activity-empty')).toBeVisible();
  await expect(page.getByTestId('activity-item')).toHaveCount(0);
  await page.getByTestId('activity-profile').selectOption('kamla');
  await expect(page.getByTestId('activity-item')).toHaveCount(2);
  await page.screenshot({ path: 'docs/screenshots/28-service-activity-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 360, height: 780 });
  await rowFor(page, second).locator('summary', { hasText: 'Request reference' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'docs/screenshots/29-service-activity-mobile.png', fullPage: true });
});

test('read-only refresh preserves the last observation when offline and after the demo request expires', async ({ page, context }) => {
  await getAadhaar(page);
  await page.goto('/services?profile=kamla&service=bank-passbook');
  const ref = await reviewBank(page);
  await approveAndObserve(page);
  await openMyServices(page);
  const row = rowFor(page, ref);
  await expect(row).toHaveAttribute('data-status', 'completed');
  await expect(row.getByTestId('receipt-status')).toHaveAttribute('data-state', 'checked');
  const methods: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/')) methods.push(r.method()); });

  await context.setOffline(true);
  await row.getByTestId('activity-refresh').click();
  await expect(row).toHaveAttribute('data-availability', 'offline');
  await expect(row).toHaveAttribute('data-status', 'completed');
  await context.setOffline(false);
  await page.route(`**/api/services/journeys/${ref}`, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'journey.unknown', message: 'This demo request is no longer held here.' }) }));
  await row.getByTestId('activity-refresh').click();
  await expect(row).toHaveAttribute('data-availability', 'expired');
  await expect(row).toHaveAttribute('data-status', 'completed');
  await page.reload();
  await expect(row).toHaveAttribute('data-availability', 'expired');
  await expect(row).toHaveAttribute('data-status', 'completed');
  expect(methods.length).toBeGreaterThan(0);
  expect(methods.every((method) => method === 'GET')).toBe(true);
});

test('forged and malformed stored receipts fail checking without crashing the activity page', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await getAadhaar(page);
  await page.goto('/services?profile=kamla&service=bank-passbook');
  const ref = await reviewBank(page);
  await approveAndObserve(page);
  const response = await page.request.get(`/api/services/journeys/${ref}`);
  expect(response.ok()).toBe(true);
  const observed = await response.json();
  expect(observed.consent).not.toBeNull();
  let replacementHash = '';
  // Make the local fixture's hash match the mocked observation: a hash match alone must not pass.
  await page.route(`**/api/services/journeys/${ref}`, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...observed, consent: { ...observed.consent, receipt_sha256: replacementHash } }),
  }));
  for (const variant of ['forged', 'malformed'] as const) {
    replacementHash = await corruptStoredReceipt(page, variant);
    await page.goto('/activity?profile=kamla');
    const row = rowFor(page, ref);
    await row.getByTestId('activity-refresh').click();
    await expect(row.getByTestId('receipt-status')).toHaveAttribute('data-state', 'invalid');
    await expect(page.getByTestId('activity-page')).toBeVisible();
    await row.getByTestId('activity-open').click();
    await expect(page.getByTestId('journey-panel')).toHaveAttribute('data-stage', 'completed');
    expect(pageErrors).toEqual([]);
  }
});

test('removing a device-local request requires a choice and leaves wallet receipts intact', async ({ page }) => {
  await getAadhaar(page);
  await page.goto('/services?profile=kamla&service=bank-passbook');
  const ref = await reviewBank(page, 'fail');
  await approveAndObserve(page, 'service-failed');
  const receipts = await walletReceipts(page);
  expect(receipts).toHaveLength(1);
  await openMyServices(page);
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST') posts.push(r.url()); });
  const row = rowFor(page, ref);
  await row.getByTestId('activity-remove').click();
  const dialog = page.getByTestId('activity-remove-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep record', exact: true }).click();
  await expect(row).toBeVisible();
  await row.getByTestId('activity-remove').click();
  await dialog.getByRole('button', { name: 'Remove from this device', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId('activity-empty')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('activity-empty')).toBeVisible();
  expect(await walletReceipts(page)).toEqual(receipts);
  expect(posts).toEqual([]);
});

test('legacy hints migrate without inventing evidence and cannot resurrect removed or reset activity', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST') posts.push(r.url()); });
  await page.goto('/activity?profile=kamla');
  const hint = (profile: string, ref: string) => ({ profile, ref, serviceId: 'bank-passbook', requestUri: `/api/ovse/requests/${ref}/object`, at: '2026-12-10T12:00:00.000Z' });
  const first = hint('kamla', 'legacy-bank-kamla-001');
  const second = hint('kamla', 'legacy-bank-kamla-002');
  const other = hint('ravi', 'legacy-bank-ravi-001');
  const seed = (kamla: ReturnType<typeof hint>) => page.evaluate((hints) => localStorage.setItem('pratinidhi.seva.last', JSON.stringify(hints)), { 'kamla|bank-passbook': kamla, 'ravi|bank-passbook': other });
  await seed(first);
  await page.reload();
  await expect(rowFor(page, first.ref)).toHaveAttribute('data-status', 'unobserved');
  await expect(rowFor(page, first.ref).getByTestId('receipt-status')).toHaveAttribute('data-state', 'not-checked');
  await rowFor(page, first.ref).getByTestId('activity-remove').click();
  await page.getByTestId('activity-remove-dialog').getByRole('button', { name: 'Remove from this device', exact: true }).click();
  await expect(page.getByTestId('activity-empty')).toBeVisible();
  // A stale navigation hint, such as another tab writing an old snapshot, must not resurrect it.
  await seed(first);
  await page.reload();
  await expect(page.getByTestId('activity-empty')).toBeVisible();

  await seed(second);
  await page.reload();
  await expect(rowFor(page, second.ref)).toBeVisible();
  await page.getByTestId('activity-profile').selectOption('ravi');
  await expect(rowFor(page, other.ref)).toBeVisible();
  await page.goto('/wallet/kamla');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset this demo wallet', exact: true }).click();
  await expect(page.getByTestId('wallet-reset-result')).toHaveAttribute('data-state', 'complete');
  await expect(page.getByTestId('wallet-reset-result')).toContainText('No replacement wallet has been created');
  await expect(page.getByRole('button', { name: 'Verify face & download' })).toHaveCount(0);
  await page.goto('/activity?profile=kamla');
  await expect(page.getByTestId('activity-empty')).toBeVisible();
  await seed(second);
  await page.reload();
  await expect(page.getByTestId('activity-empty')).toBeVisible();
  await page.getByTestId('activity-profile').selectOption('ravi');
  await expect(rowFor(page, other.ref)).toBeVisible();
  expect(posts).toEqual([]);
});
