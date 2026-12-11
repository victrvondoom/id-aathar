import { expect, test, type Page } from '@playwright/test';

type SavedRequest = { v: 1; profile: string; ref: string; serviceId: string; createdAt: string };
const rowFor = (page: Page, ref: string) => page.locator(`[data-testid="activity-item"][data-ref="${ref}"]`);
const hintFor = (record: SavedRequest) => ({
  profile: record.profile, ref: record.ref, serviceId: record.serviceId,
  requestUri: `/api/ovse/requests/${record.ref}/object`, at: record.createdAt,
});

async function journalRefs(page: Page) {
  return page.evaluate(() => new Promise<{ requests: string[]; removed: string[]; ravi: string[] }>((resolve, reject) => {
    const open = indexedDB.open('pratinidhi-service-activity');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['requests', 'removed'], 'readonly');
      const requests = tx.objectStore('requests').index('profile').getAll('kamla');
      const removed = tx.objectStore('removed').index('profile').getAll('kamla');
      const ravi = tx.objectStore('requests').index('profile').getAll('ravi');
      tx.oncomplete = () => {
        const refs = (rows: Array<{ ref: string }>) => rows.map((row) => row.ref).sort();
        db.close(); resolve({ requests: refs(requests.result), removed: refs(removed.result), ravi: refs(ravi.result) });
      };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

test('capacity pruning stays bounded and old navigation hints cannot restore pruned requests when space opens', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.goto('/activity?profile=kamla');
  await expect(page.getByTestId('activity-empty')).toBeVisible();

  // Seed an already full device journal instead of creating a hundred server requests.
  const requests: SavedRequest[] = Array.from({ length: 100 }, (_, index) => ({
    v: 1, profile: 'kamla', ref: `retention-kamla-${String(index).padStart(3, '0')}`,
    serviceId: 'bank-passbook', createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
  }));
  const oldest = requests[0]!;
  const another = requests[99]!;
  const newest: SavedRequest = { v: 1, profile: 'kamla', ref: 'retention-new-request', serviceId: 'ration-collection', createdAt: '2026-12-10T12:00:00.000Z' };
  const otherResident: SavedRequest = { ...oldest, profile: 'ravi', ref: 'retention-ravi-kept' };
  const hints = { 'kamla|bank-passbook': hintFor(oldest), 'kamla|ration-collection': hintFor(newest) };
  await page.evaluate(async ({ requests, otherResident, hints }) => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('pratinidhi-service-activity');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(['requests', 'removed'], 'readwrite');
        const saved = tx.objectStore('requests');
        for (const record of [...requests, otherResident]) saved.put(record);
        const removed = tx.objectStore('removed');
        for (let index = 0; index < 200; index++) removed.put({
          profile: 'kamla', ref: `previously-removed-${String(index).padStart(3, '0')}`,
          at: new Date(Date.UTC(2025, 0, 1) + index * 1000).toISOString(),
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    localStorage.setItem('pratinidhi.seva.last', JSON.stringify(hints));
  }, { requests, otherResident, hints });

  // Migrating the new hint inserts one record and prunes the oldest in the same transaction.
  await page.reload();
  await expect(page.getByTestId('activity-item')).toHaveCount(100);
  await expect(rowFor(page, newest.ref)).toHaveAttribute('data-status', 'unobserved');
  await expect(rowFor(page, oldest.ref)).toHaveCount(0);
  const full = await journalRefs(page);
  expect(full.requests).toHaveLength(100);
  expect(full.removed).toHaveLength(200);
  expect(full.removed).toContain(oldest.ref);
  expect(full.ravi).toEqual([otherResident.ref]);
  const afterPruning = await page.evaluate(() => JSON.parse(localStorage.getItem('pratinidhi.seva.last') ?? '{}'));
  expect(afterPruning['kamla|bank-passbook']).toBeUndefined();
  expect(afterPruning['kamla|ration-collection']).toEqual(hints['kamla|ration-collection']);

  // Once another entry is removed there is spare capacity. A replayed old hint must still be ignored.
  await rowFor(page, another.ref).getByTestId('activity-remove').click();
  await page.getByTestId('activity-remove-dialog').getByRole('button', { name: 'Remove from this device', exact: true }).click();
  await expect(page.getByTestId('activity-item')).toHaveCount(99);
  await page.evaluate((hint) => {
    const current = JSON.parse(localStorage.getItem('pratinidhi.seva.last') ?? '{}');
    localStorage.setItem('pratinidhi.seva.last', JSON.stringify({ ...current, 'kamla|bank-passbook': hint }));
  }, hintFor(oldest));
  await page.reload();
  await expect(page.getByTestId('activity-item')).toHaveCount(99);
  await expect(rowFor(page, oldest.ref)).toHaveCount(0);
  const afterReplay = await journalRefs(page);
  expect(afterReplay.requests).not.toContain(oldest.ref);
  expect(afterReplay.removed).toHaveLength(200);
  expect(afterReplay.removed).toEqual(expect.arrayContaining([oldest.ref, another.ref]));
  await page.getByTestId('activity-profile').selectOption('ravi');
  await expect(page.getByTestId('activity-item')).toHaveCount(1);
  await expect(rowFor(page, otherResident.ref)).toBeVisible();
  expect(posts).toEqual([]);
});
