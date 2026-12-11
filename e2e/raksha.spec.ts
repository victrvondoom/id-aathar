import { expect, test, type Page } from '@playwright/test';

const shot = (name: string) => `docs/screenshots/${name}.png`;

test('Raksha: co-sign, proof of life, nominee, unlinkable copies, incapacity switch, death registration', async ({ context }) => {
  test.setTimeout(150_000);
  const page = await context.newPage();
  context.on('page', (p) => p.on('dialog', (d) => d.accept()));
  page.on('dialog', (d) => d.accept());
  // Contacts (as if QR-exchanged)
  for (const p of ['ravi', 'meena']) { await page.goto(`/wallet/${p}`); await expect(page.getByRole('button', { name: /Verify face/ })).toBeVisible(); }

  // Kamla: Aadhaar (primary + 3 pairwise copies) and three Raksha permission letters for Ravi
  await page.goto('/wallet/kamla');
  await page.getByRole('button', { name: /Verify face & download/ }).click();
  await expect(page.getByText('कमला देवी')).toBeVisible();
  const ravi = await context.newPage();
  for (const tpl of [/Large withdrawals/, /Pension life certificate/, /If I can no longer decide/]) {
    await page.getByRole('button', { name: 'Permission letters' }).click();
    await page.getByLabel(tpl).check();
    await page.getByRole('button', { name: 'Sign & send to Ravi' }).click();
    const link = await page.getByTestId('drop-link').getAttribute('href');
    await ravi.goto(link!);
    await ravi.getByRole('button', { name: 'Permission letters' }).click();
    await expect(ravi.getByRole('heading', { level: 3, name: tpl })).toBeVisible();
    await page.reload();
  }
  await page.getByRole('button', { name: 'Permission letters' }).click();
  await expect(page.getByText(/2 of 2 family must approve/)).toBeVisible();
  await expect(page.getByTestId('dormancy')).toContainText('sleeping');
  await page.screenshot({ path: shot('10-raksha-letters'), fullPage: true });

  const desk = await context.newPage();
  await desk.goto('/raksha');
  const openDesk = async (i: number, who: Page) => {
    const link = desk.getByTestId(`desk-link-${i}`);
    const before = (await link.count()) ? await link.getAttribute('href') : null;
    await desk.getByTestId(`desk-${i}`).getByRole('button', { name: 'Create request' }).click();
    await expect(link).not.toHaveAttribute('href', before ?? '__none__');
    await who.goto((await link.getAttribute('href'))!);
    return who.getByRole('dialog');
  };

  // 1. ₹80,000 withdrawal: Ravi needs Meena's approval
  let sheet = await openDesk(0, ravi);
  await expect(sheet.getByTestId('on-behalf')).toContainText('Kamla Devi');
  await expect(sheet.getByRole('button', { name: 'Share these' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Ask family to co-sign' }).click();
  const meena = await context.newPage();
  await meena.goto('/wallet/meena');
  await expect(meena.locator('[data-kind="cosign.requested"]')).toContainText('Aravali Kisan Bank', { timeout: 10_000 });
  await meena.screenshot({ path: shot('11-meena-cosign') });
  await meena.getByRole('button', { name: 'Approve this one time' }).click();
  await expect(sheet.getByText('Approved by family')).toBeVisible({ timeout: 10_000 });
  await sheet.getByRole('button', { name: 'Share these' }).click();
  await expect(sheet.getByTestId('share-result')).toContainText('Shared and verified');
  await ravi.screenshot({ path: shot('12-ravi-withdrawal-cosigned') });

  // 2. Pension life certificate: Amma confirms on her own phone
  sheet = await openDesk(1, ravi);
  await sheet.getByRole('button', { name: /Ask Kamla Devi to confirm/ }).click();
  await page.goto('/wallet/kamla');
  await expect(page.locator('[data-kind="presence.requested"]')).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: shot('13-kamla-proof-of-life') });
  await page.getByRole('button', { name: "It's me — confirm" }).click();
  await expect(page.getByText('Confirmed')).toBeVisible({ timeout: 10_000 });
  await expect(sheet.getByText('She confirmed on her phone')).toBeVisible({ timeout: 10_000 });
  await sheet.getByRole('button', { name: 'Share these' }).click();
  await expect(sheet.getByTestId('share-result')).toContainText('Shared and verified');

  // 3. Ration as nominee
  sheet = await openDesk(2, ravi);
  await sheet.getByRole('button', { name: 'Share these' }).click();
  await expect(sheet.getByTestId('share-result')).toContainText('Shared and verified');

  // Seva previews Ravi's own cards. His existing nominee mandate must not silently switch the
  // reviewed request to Kamla; the ordinary desk requests above and below still use that mandate.
  await ravi.goto('/wallet/ravi');
  await ravi.getByRole('button', { name: 'Verify face & download' }).click();
  await expect(ravi.getByLabel('Aadhaar Verifiable Credential')).toContainText('Ravi Kumar');
  await ravi.goto('/services?profile=ravi&service=ration-collection');
  await expect(ravi.getByTestId('service-plan-status')).toHaveAttribute('data-status', 'ready');
  await ravi.getByRole('button', { name: 'Review in wallet' }).click();
  sheet = ravi.getByRole('dialog');
  await expect(sheet.getByTestId('service-consent')).toContainText('ration-collection');
  await expect(sheet.getByTestId('on-behalf')).toHaveCount(0);
  const selfResponse = ravi.waitForResponse((r) => /\/api\/ovse\/requests\/[^/]+\/response$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
  await sheet.getByRole('button', { name: 'Share these' }).click();
  const selfResult = await (await selfResponse).json();
  expect(selfResult.status).toBe('verified');
  expect(selfResult.result.actor.kind).toBe('self');
  expect(selfResult.result.credentials[0].disclosed.ResidentName).toBe('Ravi Kumar');

  // 4. Kamla herself at the ration shop and the hospital: private copies → collusion test
  for (const i of [3, 4]) {
    sheet = await openDesk(i, page);
    await expect(sheet.getByText(/Private copy/)).toBeVisible();
    await sheet.getByRole('button', { name: 'Share these' }).click();
    await expect(sheet.getByTestId('share-result')).toContainText('Shared and verified');
  }
  await expect(desk.getByTestId('collusion')).toContainText('Unlinkable', { timeout: 10_000 });

  // 5. Incapacity switch: medical board wakes the sleeping mandate
  await expect(desk.getByTestId('dormant-item')).toContainText('sleeping');
  await desk.getByRole('button', { name: 'Sign incapacity certificate' }).click();
  await expect(desk.getByTestId('dormant-item')).toContainText('ACTIVE', { timeout: 10_000 });
  await desk.screenshot({ path: shot('14-raksha-desk'), fullPage: true });

  // 6. Death registration: the nominee can no longer collect ration
  await desk.getByRole('button', { name: /Register death of Kamla Devi/ }).click();
  await expect(desk.getByText(/\d+ credential copies deactivated/)).toBeVisible();
  sheet = await openDesk(2, ravi);
  await sheet.getByRole('button', { name: 'Share these' }).click();
  await expect(sheet.getByTestId('share-result')).toContainText('suspended or revoked');
});
