import { expect, test, type Page, type Route } from '@playwright/test';

async function savedObservation(page: Page, ref: string) {
  return page.evaluate((ref) => new Promise<{
    checkStartedAt: number; stage: string; verification: string; observedAt: string; receiptState: string;
  }>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-service-activity');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('requests', 'readonly');
      const read = tx.objectStore('requests').get(['kamla', ref]);
      tx.oncomplete = () => {
        const record = read.result;
        db.close();
        resolve({
          checkStartedAt: record.checkStartedAt,
          stage: record.observation?.data.journey.stage,
          verification: record.observation?.data.verification.status,
          observedAt: record.observation?.at,
          receiptState: record.receiptCheck?.state,
        });
      };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), ref);
}

test('an older slow journey read cannot replace a newer completed activity observation', async ({ page }) => {
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(page.getByLabel('Aadhaar Verifiable Credential')).toBeVisible();
  await page.goto('/services?profile=kamla&service=bank-passbook');
  await expect(page.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/services/bank-passbook/requests' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Review in wallet' }).click();
  const creation = await created;
  expect(creation.ok()).toBe(true);
  const { id: ref } = await creation.json() as { id: string };
  const consent = page.getByRole('dialog');
  await consent.getByRole('button', { name: 'Share these' }).click();
  await expect(consent.getByTestId('share-result')).toContainText('Shared and verified');
  await consent.getByTestId('see-journey').click();
  await expect(page.getByTestId('journey-panel')).toHaveAttribute('data-stage', 'completed', { timeout: 15_000 });

  const response = await page.request.get(`/api/services/journeys/${ref}`);
  expect(response.ok()).toBe(true);
  const completed = await response.json();
  expect(completed.action.status).toBe('completed');
  await page.getByRole('link', { name: /^My services\b/ }).first().click();
  const row = page.locator(`[data-testid="activity-item"][data-ref="${ref}"]`);
  await expect(row).toHaveAttribute('data-status', 'completed');

  let holdFirst!: (route: Route) => void;
  const heldRead = new Promise<Route>((resolve) => { holdFirst = resolve; });
  let first = true;
  await page.route(`**/api/services/journeys/${ref}`, async (route) => {
    if (first) { first = false; holdFirst(route); return; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(completed) });
  });
  await row.getByTestId('activity-open').click();
  const olderRead = await heldRead;
  await row.getByTestId('activity-refresh').click();
  await expect(row.getByTestId('activity-refresh')).toBeEnabled();
  // Refresh remounts the details panel. Its live label appears only after the newer
  // response has been saved, so no completed observation remains in flight here.
  await expect(page.getByTestId('journey-panel')).toHaveAttribute('data-freshness', 'live');
  await expect(page.getByTestId('journey-panel')).toHaveAttribute('data-stage', 'completed');
  const latest = await savedObservation(page, ref);
  expect(latest).toMatchObject({ stage: 'completed', verification: 'verified', receiptState: 'checked' });
  expect(Number.isFinite(latest.checkStartedAt)).toBe(true);

  // Wait for the old response's actual IDB transaction, including when the ordering
  // guard keeps the existing row. A network response alone would miss a late write.
  await page.evaluate(() => {
    const target = window as Window & { activityOrderingCommitted?: Promise<void> };
    target.activityOrderingCommitted = new Promise((resolve) => {
      const committed = (event: Event) => {
        if ((event as CustomEvent<{ profile?: string }>).detail?.profile !== 'kamla') return;
        window.removeEventListener('pratinidhi:activity-changed', committed);
        resolve();
      };
      window.addEventListener('pratinidhi:activity-changed', committed);
    });
  });
  await olderRead.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...completed, verification: { status: 'pending', checks: [] }, consent: null, action: null, action_error: null }),
  });
  await page.evaluate(() => (window as Window & { activityOrderingCommitted?: Promise<void> }).activityOrderingCommitted);
  expect(await savedObservation(page, ref)).toEqual(latest);
  await expect(row).toHaveAttribute('data-status', 'completed');
});
