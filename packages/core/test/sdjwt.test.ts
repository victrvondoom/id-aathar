import { describe, expect, it } from 'vitest';
import { addKeyBinding, b64u, createDisclosure, joinSdJwt, selectDisclosures, splitSdJwt, verifyKeyBinding, verifySdJwt } from '../src';
import { makeWorld, NOW } from './fixtures';

describe('SD-JWT VC', async () => {
  const w = await makeWorld();
  const resolve = w.env.resolveIssuerJwk;

  it('verifies the issuer signature and reveals only the presented claims', async () => {
    const p = await selectDisclosures(w.aadhaar.token, ['ResidentName', 'AgeAbove75']);
    const v = await verifySdJwt(p, { resolveIssuerJwk: resolve, now: NOW });
    expect(v.claims).toEqual({ ResidentName: 'Kamla Devi', AgeAbove75: true });
    expect(JSON.stringify(v.payload)).not.toContain('1950-03-14');
    expect(v.header.typ).toBe('vc+sd-jwt');
  });

  it('hides how many claims exist using decoy digests', async () => {
    const v = await verifySdJwt(w.aadhaar.token, { resolveIssuerJwk: resolve, now: NOW });
    expect((v.payload._sd as string[]).length).toBeGreaterThan(w.aadhaar.disclosures.length);
  });

  it('rejects a disclosure the issuer never signed (forged claim)', async () => {
    const { jwt, disclosures } = splitSdJwt(w.aadhaar.token);
    const fake = await createDisclosure('AgeAbove75', true);
    const forged = joinSdJwt(jwt, [...disclosures.slice(0, 1), fake.encoded]);
    await expect(verifySdJwt(forged, { resolveIssuerJwk: resolve, now: NOW })).rejects.toMatchObject({ code: 'sdjwt.disclosure_unreferenced' });
  });

  it('rejects a tampered issuer payload', async () => {
    const { jwt, disclosures } = splitSdJwt(w.aadhaar.token);
    const [h, p, s] = jwt.split('.');
    const payload = JSON.parse(b64u.decodeText(p!));
    payload.vct = 'something-else';
    const tampered = joinSdJwt(`${h}.${b64u.encode(JSON.stringify(payload))}.${s}`, disclosures);
    await expect(verifySdJwt(tampered, { resolveIssuerJwk: resolve, now: NOW })).rejects.toMatchObject({ code: 'sdjwt.issuer.signature_invalid' });
  });

  it('rejects duplicate disclosures', async () => {
    const { jwt, disclosures } = splitSdJwt(w.aadhaar.token);
    const dup = joinSdJwt(jwt, [disclosures[0]!, disclosures[0]!]);
    await expect(verifySdJwt(dup, { resolveIssuerJwk: resolve, now: NOW })).rejects.toMatchObject({ code: 'sdjwt.disclosure_duplicate' });
  });

  it('binds a presentation to the holder key, verifier and nonce', async () => {
    const p = await selectDisclosures(w.aadhaar.token, ['ResidentName']);
    const kb = await addKeyBinding({ presentation: p, key: w.kamla.privateKey, aud: 'ovse:a', nonce: 'n1', now: NOW });
    const v = await verifySdJwt(kb, { resolveIssuerJwk: resolve, now: NOW });
    await expect(verifyKeyBinding(v, w.kamla.publicJwk, { aud: 'ovse:a', nonce: 'n1', now: NOW })).resolves.toBeTruthy();
    await expect(verifyKeyBinding(v, w.kamla.publicJwk, { aud: 'ovse:b', nonce: 'n1', now: NOW })).rejects.toMatchObject({ code: 'kb.aud_mismatch' });
    await expect(verifyKeyBinding(v, w.kamla.publicJwk, { aud: 'ovse:a', nonce: 'n2', now: NOW })).rejects.toMatchObject({ code: 'kb.nonce_mismatch' });
    await expect(verifyKeyBinding(v, w.ravi.publicJwk, { aud: 'ovse:a', nonce: 'n1', now: NOW })).rejects.toMatchObject({ code: 'kb.signature_invalid' });
  });

  it('detects disclosures added after key binding (sd_hash)', async () => {
    const p = await selectDisclosures(w.aadhaar.token, ['ResidentName']);
    const kb = await addKeyBinding({ presentation: p, key: w.kamla.privateKey, aud: 'ovse:a', nonce: 'n1', now: NOW });
    const parts = splitSdJwt(kb);
    const extra = splitSdJwt(w.aadhaar.token).disclosures.find((d) => !parts.disclosures.includes(d))!;
    const widened = joinSdJwt(parts.jwt, [...parts.disclosures, extra], parts.kbJwt!);
    const v = await verifySdJwt(widened, { resolveIssuerJwk: resolve, now: NOW });
    await expect(verifyKeyBinding(v, w.kamla.publicJwk, { aud: 'ovse:a', nonce: 'n1', now: NOW })).rejects.toMatchObject({ code: 'kb.sd_hash_mismatch' });
  });

  it('refuses to select claims the token cannot disclose', async () => {
    const reduced = await selectDisclosures(w.aadhaar.token, ['ResidentName']);
    await expect(selectDisclosures(reduced, ['Address'])).rejects.toMatchObject({ code: 'sdjwt.claims_unavailable' });
  });

  it('rejects expired credentials', async () => {
    const later = new Date(NOW.getTime() + 400 * 86400_000);
    await expect(verifySdJwt(w.aadhaar.token, { resolveIssuerJwk: resolve, now: later })).rejects.toMatchObject({ code: 'sdjwt.issuer.expired' });
  });
});
