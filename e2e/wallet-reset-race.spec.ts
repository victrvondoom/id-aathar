import { expect, test, type Page, type Route } from '@playwright/test';

async function walletSnapshot(page: Page) {
  return page.evaluate(() => new Promise<{
    did: string; credentialIds: string[]; receiptCount: number; recoveryId: string | null; hasPrivateKey: boolean;
  } | null>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-wallet');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('wallets', 'readonly');
      const read = tx.objectStore('wallets').get('kamla');
      tx.oncomplete = () => {
        const wallet = read.result;
        db.close();
        resolve(wallet ? {
          did: wallet.did, credentialIds: wallet.credentials.map((card: { id: string }) => card.id),
          receiptCount: wallet.receipts.length, recoveryId: wallet.recovery?.id ?? null,
          hasPrivateKey: wallet.key.privateKey instanceof CryptoKey,
        } : null);
      };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
}

async function seedRecovery(page: Page, id: string) {
  await page.evaluate((id) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-wallet');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('wallets', 'readwrite');
      const store = tx.objectStore('wallets');
      const read = store.get('kamla');
      read.onsuccess = () => store.put({ ...read.result, recovery: { id, startedAt: new Date().toISOString() } });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), id);
}

/** Wait for the old operation's actual persistence attempt, including an intentional abort. */
async function watchNextWalletWrite(page: Page) {
  await page.evaluate(() => {
    const target = window as Window & { lateRecoveryWrite?: Promise<'complete' | 'abort'> };
    const original = IDBDatabase.prototype.transaction;
    target.lateRecoveryWrite = new Promise((resolve) => {
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        const tx = original.call(this, stores, mode, options);
        if (this.name === 'pratinidhi-wallet' && mode === 'readwrite' && tx.objectStoreNames.contains('wallets')) {
          IDBDatabase.prototype.transaction = original;
          tx.addEventListener('complete', () => resolve('complete'), { once: true });
          tx.addEventListener('abort', () => resolve('abort'), { once: true });
        }
        return tx;
      };
    });
  });
}

for (const replacement of [false, true]) {
  test(`a recovery response released after reset cannot ${replacement ? 'overwrite an explicitly created replacement wallet' : 'recreate the deleted wallet and keys'}`, async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto('/wallet/kamla');
    await expect(page.getByRole('button', { name: 'Verify face & download' })).toBeVisible();
    const before = await walletSnapshot(page);
    expect(before?.hasPrivateKey).toBe(true);
    expect(before?.credentialIds).toEqual([]);

    // A real offer from this app's simulated issuer lets the late recovery complete issuance.
    // Only the synthetic recovery-status GET is intercepted; no external service is involved.
    const offered = await page.request.post('/api/issuers/uidai/offer', { data: { residentId: 'kamla', faceAuth: true } });
    expect(offered.ok()).toBe(true);
    const offer = (await offered.json()).grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] as string;
    expect(typeof offer).toBe('string');
    const recoveryId = 'reset-race-synthetic-recovery';
    await seedRecovery(page, recoveryId);
    let releaseFirst!: (route: Route) => void;
    const held = new Promise<Route>((resolve) => { releaseFirst = resolve; });
    let first = true;
    await page.route((url) => url.pathname === `/api/recovery/${recoveryId}`, async (route) => {
      if (first) { first = false; releaseFirst(route); return; }
      // Any subsequent timer tick remains pending; exactly one response carries the offer.
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'pending', approvals: 0, threshold: 2, guardians: 2 }) });
    });
    await page.reload();
    await expect(page.getByTestId('recovery-wait')).toBeVisible();
    const inFlight = await held;

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Reset this demo wallet', exact: true }).click();
    await expect(page.getByTestId('wallet-reset-result')).toHaveAttribute('data-state', 'complete');
    expect(await walletSnapshot(page)).toBeNull();

    let expected = null as Awaited<ReturnType<typeof walletSnapshot>>;
    if (replacement) {
      await page.getByRole('button', { name: 'Set up a new demo wallet', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Verify face & download' })).toBeVisible();
      expected = await walletSnapshot(page);
      expect(expected?.hasPrivateKey).toBe(true);
      expect(expected?.did).not.toBe(before?.did);
      expect(expected?.credentialIds).toEqual([]);
    }

    await watchNextWalletWrite(page);
    const issued = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/issuers/credential' && response.request().method() === 'POST');
    await inFlight.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ status: 'completed', approvals: 2, threshold: 2, guardians: 2, offer, deactivated: 0 }),
    });
    const issuance = await issued;
    expect(issuance.ok()).toBe(true);
    expect((await issuance.json()).credentials).toHaveLength(4);
    const writeOutcome = await page.evaluate(() => (window as Window & { lateRecoveryWrite?: Promise<'complete' | 'abort'> }).lateRecoveryWrite);
    expect(writeOutcome).toBe('abort');
    expect(await walletSnapshot(page)).toEqual(expected);
    if (replacement) {
      await expect(page.getByRole('button', { name: 'Verify face & download' })).toBeVisible();
      const contact = await page.evaluate(() => JSON.parse(localStorage.getItem('contact:kamla') ?? 'null'));
      expect(contact?.did).toBe(expected?.did);
    } else {
      await expect(page.getByTestId('wallet-reset-result')).toHaveAttribute('data-state', 'complete');
      await expect(page.getByRole('button', { name: 'Verify face & download' })).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('contact:kamla'))).toBeNull();
    }
    expect(pageErrors).toEqual([]);
  });
}
