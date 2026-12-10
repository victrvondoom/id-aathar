/**
 * Secure QR → Aadhaar VC bridge.
 * Trust anchors: UIDAI's real Secure QR certificate(s) when the operator points UIDAI_SECURE_QR_CERT at them
 * (comma-separated paths to the .cer files UIDAI publishes), plus, in demo mode only, a demo signer that is
 * labelled "simulated" everywhere. The demo signer's key lives in DATA_DIR and never leaves the server.
 */
import * as C from '@pratinidhi/core';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const STATES: Record<string, string> = {
  'andhra pradesh': 'AP', 'assam': 'AS', 'bihar': 'BR', 'chhattisgarh': 'CG', 'delhi': 'DL', 'goa': 'GA', 'gujarat': 'GJ', 'haryana': 'HR',
  'himachal pradesh': 'HP', 'jharkhand': 'JH', 'karnataka': 'KA', 'kerala': 'KL', 'madhya pradesh': 'MP', 'maharashtra': 'MH',
  'odisha': 'OD', 'punjab': 'PB', 'rajasthan': 'RJ', 'tamil nadu': 'TN', 'telangana': 'TS', 'uttar pradesh': 'UP', 'uttarakhand': 'UK', 'west bengal': 'WB',
};

export async function loadSecureQrTrust(dataDir: string, demo: boolean) {
  const anchors: C.SecureQrAnchor[] = [];
  for (const p of (process.env.UIDAI_SECURE_QR_CERT ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const raw = await readFile(p);
    const text = raw.toString('latin1');
    anchors.push({ name: 'UIDAI', spki: C.spkiFromCertificate(text.includes('-----BEGIN') ? text : new Uint8Array(raw)), simulated: false });
  }
  let demoKey: CryptoKey | null = null;
  if (demo) {
    const file = join(dataDir, 'secure-qr-demo-signer.json');
    let jwk: JsonWebKey;
    try { jwk = JSON.parse(await readFile(file, 'utf8')); } catch {
      const k = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, true, ['sign', 'verify']);
      jwk = await crypto.subtle.exportKey('jwk', k.privateKey);
      await writeFile(file, JSON.stringify(jwk), { mode: 0o600 });
    }
    demoKey = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['sign']);
    const pub = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']);
    anchors.push({ name: 'Demo Secure QR signer (simulated UIDAI)', spki: C.b64u.encode(new Uint8Array(await crypto.subtle.exportKey('spki', pub))), simulated: true });
  }
  return { anchors, demoKey };
}

/** Map a verified Secure QR to UIDAI Aadhaar VC claim names. */
export function claimsFromSecureQr(d: C.SecureQrVerified, now: Date): Record<string, unknown> {
  const f = d.fields;
  const dob = C.secureQrDob(f.dob ?? '');
  const full = /^\d{4}-\d{2}-\d{2}$/.test(dob);
  const age = full ? C.ageOn(dob, now) : null;
  const addr = Object.fromEntries(Object.entries({
    CareOf: f.careof, House: f.house, Street: f.street, Landmark: f.landmark, Locality: f.location, Vtc: f.vtc,
    SubDistrict: f.subdistrict, PostOffice: f.postoffice, District: f.district, State: f.state, Pincode: f.pincode,
  }).filter(([, v]) => v));
  const claims: Record<string, unknown> = {
    ResidentName: f.name, Dob: dob, Gender: f.gender, MaskedUID: `xxxx-xxxx-${d.uidLast4}`,
    Address: addr, District: f.district, State: STATES[(f.state ?? '').toLowerCase()] ?? f.state, Pincode: f.pincode,
  };
  if (d.photo) claims.ResidentImage = `data:${d.photo.mime};base64,${btoa(String.fromCharCode(...d.photo.bytes))}`;
  if (age !== null) Object.assign(claims, { AgeAbove18: age >= 18, AgeAbove50: age >= 50, AgeAbove60: age >= 60, AgeAbove75: age >= 75 });
  return Object.fromEntries(Object.entries(claims).filter(([, v]) => v !== undefined && v !== ''));
}
