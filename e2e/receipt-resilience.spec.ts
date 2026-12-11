import { expect, test, type Page, type Route } from '@playwright/test';

async function reviewBank(page: Page) {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
  await page.goto('/services?profile=kamla&service=bank-passbook');
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/services/bank-passbook/requests' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const { id } = await response.json() as { id: string };
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Share these' })).toBeVisible();
  return id;
}

async function approve(page: Page, ref: string) {
  const submitted = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/ovse/requests/${ref}/response` && r.request().method() === 'POST');
  await page.getByRole('dialog').getByRole('button', { name: 'Share these' }).click();
  const result = await (await submitted).json() as { status: string; receipt: string };
  expect(result.status).toBe('verified');
  await expect(page.getByTestId('share-result')).toContainText('Shared and verified');
  return result.receipt;
}

async function storedReceipts(page: Page) {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-wallet');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('wallets', 'readonly');
      const request = tx.objectStore('wallets').get('kamla');
      tx.oncomplete = () => { db.close(); resolve(request.result.receipts); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

test('cached trusted keys keep a returned receipt checked during a registry outage', async ({ page }) => {
  const ref = await reviewBank(page);
  let registryCalls = 0;
  await page.route('**/api/registry', async (route) => {
    registryCalls += 1;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'local-registry-unavailable' }) });
  });
  const receipt = await approve(page, ref);
  expect(await storedReceipts(page)).toEqual([receipt]);
  await expect(page.getByTestId('share-result')).toContainText('A signed consent receipt is in the history');
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByTestId('wallet-receipt')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('wallet-receipt')).toContainText('Historical receipt evidence');
  expect(registryCalls).toBe(0); // A cached snapshot is sufficient for historical signature checking.
});

test('cold History can recheck retained evidence and isolates malformed and altered receipts', async ({ page, browser }) => {
  const ref = await reviewBank(page);
  const valid = await approve(page, ref);
  const segments = valid.split('.');
  const signature = segments[2]!;
  const altered = `${segments[0]}.${segments[1]}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;

  // A fresh browser context models portable receipt evidence without any cached registry.
  // Only local demo receipt strings are imported; wallet keys are never copied or exported.
  const cold = await browser.newContext();
  try {
    const history = await cold.newPage();
    const errors: string[] = [];
    history.on('pageerror', (error) => errors.push(error.message));
    let outage = true;
    let holdRegistry!: (route: Route) => void;
    const firstRegistry = new Promise<Route>((resolve) => { holdRegistry = resolve; });
    let firstRead = true;
    await history.route('**/api/registry', async (route) => {
      if (firstRead) { firstRead = false; holdRegistry(route); return; }
      if (outage) await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'local-registry-unavailable' }) });
      else await route.continue();
    });
    await history.goto(new URL('/wallet/kamla', page.url()).href);
    await expect(history.getByRole('button', { name: 'Verify face & download' })).toBeVisible();
    await history.evaluate((receipts) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('pratinidhi-wallet');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('wallets', 'readwrite');
        const store = tx.objectStore('wallets');
        const request = store.get('kamla');
        request.onsuccess = () => store.put({ ...request.result, receipts });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }), ['malformed-local-receipt', altered, valid]);
    await history.reload();
    await history.getByRole('button', { name: 'History', exact: true }).click();
    const cards = history.getByTestId('wallet-receipt');
    await expect(cards).toHaveCount(3);
    const registryRead = await firstRegistry;
    await expect(history.locator('[data-testid="wallet-receipt"][data-state="checking"]')).toHaveCount(3);
    await registryRead.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'local-registry-unavailable' }) });
    await expect(history.locator('[data-testid="wallet-receipt"][data-state="unavailable"]')).toHaveCount(3);
    await expect(history.getByTestId('receipt-service')).toHaveCount(0);

    outage = false;
    for (let index = 0; index < 3; index += 1) {
      await cards.nth(index).getByRole('button', { name: 'Recheck receipt', exact: true }).click();
      await expect(cards.nth(index)).toHaveAttribute('data-state', index < 2 ? 'invalid' : 'checked');
    }
    await expect(cards.nth(0).locator('b')).toHaveCount(0);
    await expect(cards.nth(1).locator('b')).toHaveCount(0);
    await expect(cards.nth(2)).toContainText('Aravali Kisan Bank, Jhunjhunu (demo)');
    await expect(history.getByTestId('receipt-service')).toHaveCount(1);
    expect(await storedReceipts(history)).toEqual(['malformed-local-receipt', altered, valid]);
    expect(errors).toEqual([]);
  } finally { await cold.close(); }
});

test('a local receipt write failure preserves completed sharing and prevents another submission', async ({ page }) => {
  const ref = await reviewBank(page);
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/api/ovse/requests/${ref}/response`) posts.push(r.url()); });
  // App-owned fixture: fail only writes to this demo wallet after consent is loaded.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'wallets' && this.transaction.db.name === 'pratinidhi-wallet') throw new DOMException('Local test storage full', 'QuotaExceededError');
      return key === undefined ? original.call(this, value) : original.call(this, value, key);
    };
  });
  await approve(page, ref);
  await expect(page.getByTestId('share-result')).toContainText('Some evidence could not be saved on this device');
  await expect(page.getByTestId('share-result')).toContainText('Do not resend this request');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Share these' })).toHaveCount(0);
  expect(await storedReceipts(page)).toEqual([]);
  expect(posts).toHaveLength(1);
});

test('a signed receipt with mismatched saved presentation context stays invalid in History', async ({ page }) => {
  const ref = await reviewBank(page);
  const receipt = await approve(page, ref);
  // Keep the server's signed receipt intact and model a different retained request binding.
  // Signature-only rendering would incorrectly give this fixture a checked badge.
  await page.evaluate(async (receipt) => {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(receipt)));
    const hash = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('pratinidhi-wallet');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('wallets', 'readwrite');
        const store = tx.objectStore('wallets');
        const request = store.get('kamla');
        request.onsuccess = () => {
          const wallet = request.result;
          if (!wallet.receiptExpectations?.[hash]) { tx.abort(); return; }
          wallet.receiptExpectations[hash] = { ...wallet.receiptExpectations[hash], presentationDigest: 'A'.repeat(43) };
          store.put(wallet);
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Receipt context was not saved')); };
      };
    });
  }, receipt);
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByTestId('wallet-receipt')).toHaveAttribute('data-state', 'invalid');
  await expect(page.getByTestId('receipt-service')).toHaveCount(0);
  expect(await storedReceipts(page)).toEqual([receipt]);
});
