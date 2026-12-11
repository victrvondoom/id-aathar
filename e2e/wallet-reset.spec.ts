import { expect, test, type Page } from '@playwright/test';

async function walletSnapshot(page: Page, profile: string) {
  return page.evaluate((profile) => new Promise<{
    did: string; credentialIds: string[]; hasPrivateKey: boolean;
  } | null>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-wallet');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('wallets', 'readonly');
      const read = tx.objectStore('wallets').get(profile);
      tx.oncomplete = () => {
        const wallet = read.result;
        db.close();
        resolve(wallet ? { did: wallet.did, credentialIds: wallet.credentials.map((c: { id: string }) => c.id), hasPrivateKey: wallet.key.privateKey instanceof CryptoKey } : null);
      };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), profile);
}

async function activityRefs(page: Page) {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-service-activity');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('requests', 'readonly');
      const read = tx.objectStore('requests').getAll();
      tx.oncomplete = () => { db.close(); resolve(read.result.map((row: { ref: string }) => row.ref).sort()); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
}

/** Real demo keys/cards, plus explicitly unverified local navigation fixtures for two residents. */
async function prepareReset(page: Page) {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
  const kamla = await walletSnapshot(page, 'kamla');
  expect(kamla?.credentialIds.length).toBeGreaterThan(0);
  expect(kamla?.hasPrivateKey).toBe(true);
  await page.goto('/wallet/ravi');
  await expect(page.getByRole('button', { name: 'Verify face & download' })).toBeVisible();
  const ravi = await walletSnapshot(page, 'ravi');
  await page.evaluate(() => {
    const hint = (profile: string) => ({ profile, serviceId: 'bank-passbook', ref: `reset-${profile}-history`, requestUri: `/api/ovse/requests/reset-${profile}-history/object`, at: new Date().toISOString() });
    localStorage.setItem('pratinidhi.seva.last', JSON.stringify({ 'kamla|bank-passbook': hint('kamla'), 'ravi|bank-passbook': hint('ravi') }));
  });
  for (const profile of ['kamla', 'ravi']) {
    await page.goto(`/activity?profile=${profile}`);
    await expect(page.getByTestId('activity-item')).toHaveAttribute('data-ref', `reset-${profile}-history`);
  }
  await page.goto('/wallet/kamla');
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
  return { kamla, ravi };
}

async function confirmReset(page: Page) {
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset this demo wallet', exact: true }).click();
}

test('an activity cleanup failure cannot prevent committed wallet/key deletion or create replacement keys', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const { ravi } = await prepareReset(page);
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (this.name === 'pratinidhi-service-activity' && mode === 'readwrite') throw new DOMException('Fixture: activity cleanup storage is unavailable', 'UnknownError');
      return original.call(this, stores, mode, options);
    };
  });

  await confirmReset(page);
  await expect(page.getByTestId('wallet-reset-result')).toHaveAttribute('data-state', 'partial');
  await expect(page.getByTestId('wallet-reset-cleanup-warning')).toContainText('Saved service activity could not be cleared');
  await expect(page.getByTestId('wallet-reset-result')).toContainText('No replacement wallet has been created');
  expect(await walletSnapshot(page, 'kamla')).toBeNull();
  expect(await walletSnapshot(page, 'ravi')).toEqual(ravi);
  expect(await activityRefs(page)).toEqual(['reset-kamla-history', 'reset-ravi-history']);
  expect(await page.evaluate(() => localStorage.getItem('contact:kamla'))).toBeNull();
  await expect(page.getByRole('button', { name: 'Verify face & download' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Set up a new demo wallet' })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('a wallet delete that later aborts reports failure and preserves the original keys and activity', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const { kamla, ravi } = await prepareReset(page);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.delete;
    (window as Window & { restoreResetFixture?: () => void }).restoreResetFixture = () => { IDBObjectStore.prototype.delete = original; };
    IDBObjectStore.prototype.delete = function (key) {
      const request = original.call(this, key);
      if (this.transaction.db.name === 'pratinidhi-wallet' && this.name === 'wallets' && key === 'kamla') {
        const transaction = this.transaction;
        // The request reports success, then the transaction rolls back before it can commit.
        request.addEventListener('success', () => transaction.abort(), { once: true });
      }
      return request;
    };
  });

  await confirmReset(page);
  await expect(page.getByTestId('wallet-error')).toContainText('Wallet deletion was not confirmed. Reset is incomplete');
  await expect(page.getByTestId('wallet-reset-result')).toHaveCount(0);
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
  expect(await walletSnapshot(page, 'kamla')).toEqual(kamla);
  expect(await walletSnapshot(page, 'ravi')).toEqual(ravi);
  expect(await activityRefs(page)).toEqual(['reset-kamla-history', 'reset-ravi-history']);
  expect(await page.evaluate(() => localStorage.getItem('contact:kamla'))).not.toBeNull();
  expect(pageErrors).toEqual([]);

  await page.evaluate(() => (window as Window & { restoreResetFixture?: () => void }).restoreResetFixture?.());
  await confirmReset(page);
  await expect(page.getByTestId('wallet-reset-result')).toHaveAttribute('data-state', 'complete');
  expect(await walletSnapshot(page, 'kamla')).toBeNull();
  expect(await walletSnapshot(page, 'ravi')).toEqual(ravi);
  expect(await activityRefs(page)).toEqual(['reset-ravi-history']);
  expect(pageErrors).toEqual([]);
});

test('a browser contact cleanup error is reported separately after wallet deletion', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const { ravi } = await prepareReset(page);
  await page.evaluate(() => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (this === localStorage && key === 'contact:kamla') throw new DOMException('Fixture: contact storage removal is blocked', 'SecurityError');
      return original.call(this, key);
    };
  });

  await confirmReset(page);
  await expect(page.getByTestId('wallet-reset-result')).toHaveAttribute('data-state', 'partial');
  await expect(page.getByTestId('wallet-reset-cleanup-warning')).toContainText('The public contact card could not be removed');
  expect(await walletSnapshot(page, 'kamla')).toBeNull();
  expect(await walletSnapshot(page, 'ravi')).toEqual(ravi);
  expect(await activityRefs(page)).toEqual(['reset-ravi-history']);
  expect(await page.evaluate(() => localStorage.getItem('contact:kamla'))).not.toBeNull();
  await expect(page.getByRole('button', { name: 'Verify face & download' })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
