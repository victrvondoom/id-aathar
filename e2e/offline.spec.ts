import { expect, test } from '@playwright/test';

// The offline shell: after one visit with signal, a wallet and the ration-shop reader open (and reload) with none.
test('no signal: the wallet and shop reader open from the offline shell; API answers are never cached', async ({ context, page }) => {
  await page.goto('/wallet/ravi');
  await page.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(page.getByText('रवि कुमार')).toBeVisible();
  // Wait until the service worker controls the page, then visit the shop once so the visit pattern is realistic.
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat());
  expect(cached).toContain('/index.html');
  expect(cached.filter((p) => p.startsWith('/api/')), 'API answers must never be cached').toEqual([]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  await expect(page.getByText('रवि कुमार'), 'credential still shown from the phone').toBeVisible();
  await page.goto('/shop'); // a page never opened before also comes from the shell
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/28-offline-shell.png' });
  await context.setOffline(false);
  await page.goto('/wallet/ravi');
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);
});
