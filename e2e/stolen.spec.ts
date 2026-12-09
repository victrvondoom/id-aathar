import { expect, test, type Page } from '@playwright/test';

const shot = (name: string) => `docs/screenshots/${name}.png`;

test('stolen phone, no signal: guardian recovery, status list, offline QR shop, attack console', async ({ browser, context }) => {
  test.setTimeout(150_000);
  // Phone A: Kamla's old phone (later the thief's). Ravi and Meena's wallets share this browser for contact cards.
  const old = await context.newPage();
  const ravi = await context.newPage();
  const meena = await context.newPage();
  await ravi.goto('/wallet/ravi'); await meena.goto('/wallet/meena');
  await expect(meena.getByRole('button', { name: /Verify face/ })).toBeVisible();
  await old.goto('/wallet/kamla');
  await old.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(old.getByText('कमला देवी')).toBeVisible();
  await old.getByRole('button', { name: /Make them my guardians/ }).click();
  await expect(old.getByTestId('guardians')).toContainText('2 of your 2 guardians');
  await expect(ravi.locator('[data-kind="guardian.added"]')).toBeVisible({ timeout: 10_000 });

  // The ration shop syncs in the morning, then loses signal.
  const shopCtx = await browser.newContext();
  const shop = await shopCtx.newPage();
  await shop.goto('/shop');
  const sync = async () => {
    await shopCtx.setOffline(false);
    const info = shop.getByTestId('sync-info');
    const before = (await info.count()) ? await info.textContent() : '';
    await shop.waitForTimeout(1100); // the sync time shown has one-second resolution
    await shop.getByRole('button', { name: /Sync now/ }).click();
    await expect(info).toBeVisible();
    await expect(info).not.toHaveText(before ?? '');
    await shopCtx.setOffline(true);
    await expect(shop.getByTestId('net')).toContainText('Offline');
  };
  await sync();

  const visit = async (wallet: Page) => {
    const box = shop.getByTestId('shop-request');
    const prev = (await box.count()) ? await box.inputValue() : '';
    await shop.getByRole('button', { name: 'Show request QR' }).click();
    await expect(box).not.toHaveValue(prev);
    const code = await box.inputValue();
    expect(code.startsWith('PVR1:')).toBe(true);
    await wallet.locator('#req').fill(code);
    await wallet.getByRole('button', { name: 'Check request' }).click();
    const dlg = wallet.getByRole('dialog', { name: 'Offline request' });
    await expect(dlg).toContainText('certified by a registered shop');
    await dlg.getByRole('button', { name: 'Share these' }).click();
    const resp = await dlg.getByTestId('offline-response').inputValue();
    expect(resp.length).toBeLessThan(2900); // one QR code
    await dlg.getByRole('button', { name: 'Done' }).click();
    await shop.getByTestId('shop-response-input').fill(resp);
    await shop.getByRole('button', { name: 'Verify', exact: true }).click();
    return shop.getByTestId('shop-result');
  };

  // 1. Kamla collects ration with both phones and shop offline.
  await context.setOffline(true);
  await expect(await visit(old)).toContainText('Give ration');
  await shop.screenshot({ path: shot('15-shop-offline-verified'), fullPage: true });
  await context.setOffline(false);

  // 2. Phone stolen. A new phone (fresh browser) asks her guardians.
  const newCtx = await browser.newContext();
  const fresh = await newCtx.newPage();
  await fresh.goto('/wallet/kamla');
  await fresh.getByRole('button', { name: /Lost your old phone/ }).click();
  await expect(fresh.getByTestId('recovery-count')).toContainText('0 / 2');
  for (const g of [ravi, meena]) {
    const ask = g.locator('[data-kind="recovery.requested"]');
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await ask.getByRole('button', { name: /I spoke to her/ }).click();
    await expect(ask).toContainText('Approved');
  }
  await ravi.screenshot({ path: shot('16-guardian-approves'), fullPage: true });
  await expect(fresh.getByText('कमला देवी')).toBeVisible({ timeout: 15_000 });
  await expect(old.locator('[data-kind="recovery.completed"]')).toBeVisible({ timeout: 10_000 });

  // 3. The shop syncs once (one bit flipped), goes offline: the thief is refused, Kamla's new phone is served.
  await sync();
  await context.setOffline(true);
  const thief = await visit(old);
  await expect(thief).toContainText('Do not give ration');
  await expect(thief).toContainText('vp.credential_inactive');
  await shop.screenshot({ path: shot('17-thief-refused-offline'), fullPage: true });
  await newCtx.setOffline(true);
  await expect(await visit(fresh)).toContainText('Give ration');
  await context.setOffline(false); await newCtx.setOffline(false);

  // 4. Attack console: ten real attacks, ten blocks, ten honest twins passing.
  const lab = await context.newPage();
  await lab.goto('/attacks');
  await lab.getByRole('button', { name: /Run all 10 attacks/ }).click();
  await expect(lab.getByTestId('attack-score')).toHaveText('10 / 10 blocked', { timeout: 20_000 });
  await expect(lab.getByText('honest twin passed')).toHaveCount(10);
  await lab.screenshot({ path: shot('18-attack-console'), fullPage: true });
  await shopCtx.close(); await newCtx.close();
});
