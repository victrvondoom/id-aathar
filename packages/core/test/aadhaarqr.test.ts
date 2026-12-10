import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as C from '../src';

const fields = {
  referenceid: '482120261208101500123', name: 'Kamla Devi', dob: '14-03-1950', gender: 'F', careof: 'W/O Ram Lal',
  district: 'Jhunjhunu', landmark: '', house: '14', location: 'Gandhi Chowk', pincode: '333001', postoffice: 'Jhunjhunu',
  state: 'Rajasthan', street: 'Gandhi Chowk', subdistrict: 'Jhunjhunu', vtc: 'Jhunjhunu',
};
const photo = new Uint8Array([0xff, 0x4f, 0xff, 0x51, 1, 2, 3, 4, 5]);

describe('Aadhaar Secure QR', async () => {
  const signer = await C.generateSecureQrSigner();
  const anchor: C.SecureQrAnchor = { name: 'test', spki: signer.spki, simulated: true };
  const qr = await C.encodeSecureQr({ privateKey: signer.privateKey, fields, photo, mobile: '9000004821' });

  it('round-trips the V2 layout and verifies against the pinned key', async () => {
    expect(qr).toMatch(/^\d+$/);
    const d = await C.verifySecureQr(qr, [anchor]);
    expect(d.version).toBe('V2');
    expect(d.fields.name).toBe('Kamla Devi');
    expect(d.uidLast4).toBe('4821');
    expect(d.generatedAt).toBe('2026-12-08T10:15:00+05:30');
    expect(d.photo?.mime).toBe('image/jp2');
    expect(Array.from(d.photo!.bytes)).toEqual(Array.from(photo));
    expect(C.secureQrDob(d.fields.dob!)).toBe('1950-03-14');
  });

  it('checks the registered mobile with UIDAI iterated SHA-256', async () => {
    const d = await C.decodeSecureQr(qr);
    expect(await C.secureQrMatchesMobile(d, '+91 90000 04821')).toBe(true);
    expect(await C.secureQrMatchesMobile(d, '9000009999')).toBe(false);
  });

  it('rejects a QR signed by any other key', async () => {
    const other = await C.generateSecureQrSigner();
    const forged = await C.encodeSecureQr({ privateKey: other.privateKey, fields, photo });
    await expect(C.verifySecureQr(forged, [anchor])).rejects.toMatchObject({ code: 'secureqr.signature_invalid' });
  });

  it('rejects a tampered QR (name edited)', async () => {
    const d = await C.decodeSecureQr(qr);
    const i = d.signedData.indexOf(0x4b); // 'K' of Kamla
    const bad = new Uint8Array([...d.signedData, ...d.signature]); bad[i] = 0x4c;
    const gz = new Uint8Array(await new Response(new Blob([bad]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    const tampered = BigInt('0x' + C.toHex(gz)).toString(10);
    await expect(C.verifySecureQr(tampered, [anchor])).rejects.toMatchObject({ code: 'secureqr.signature_invalid' });
  });

  it('rejects things that are not Secure QRs', async () => {
    await expect(C.decodeSecureQr('hello')).rejects.toMatchObject({ code: 'secureqr.format' });
    await expect(C.decodeSecureQr('1'.repeat(200))).rejects.toMatchObject({ code: 'secureqr.corrupt' });
  });

  it('reads the public key out of a .cer certificate (as UIDAI publishes it)', () => {
    const cert = readFileSync(new URL('./fixtures/test-qr-signer.cer.pem', import.meta.url), 'utf8');
    const pub = readFileSync(new URL('./fixtures/test-qr-signer.pub.pem', import.meta.url), 'utf8');
    expect(C.spkiFromCertificate(cert)).toBe(C.spkiFromCertificate(pub));
    expect(() => C.spkiFromCertificate('nope')).toThrow();
  });
});
