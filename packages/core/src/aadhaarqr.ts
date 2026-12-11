/**
 * Aadhaar Secure QR (the signed QR on e-Aadhaar, the Aadhaar letter, the PVC card and mAadhaar).
 *
 * Layout, per UIDAI's Secure QR spec and open decoders:
 *   decimal string → big-endian bytes → gzip-decompress →
 *   [text fields separated by 0xFF] [photo (JPEG 2000)] [mobile/email SHA-256 hashes] [256-byte RSA signature]
 * The signature is SHA256withRSA by UIDAI over every byte before it. Text is ISO-8859-1.
 * This module decodes and verifies it locally: nothing leaves the device.
 */
import { compress, decompress } from './compress';
import { ProtocolError } from './errors';
import { b64u, toHex, utf8 } from './encoding';

const V1_FIELDS = ['email_mobile_status', 'referenceid', 'name', 'dob', 'gender', 'careof', 'district', 'landmark', 'house', 'location', 'pincode', 'postoffice', 'state', 'street', 'subdistrict', 'vtc'] as const;
const DELIM = 255;
const SIG_LEN = 256;

export interface SecureQrData {
  version: string | null;
  fields: Record<string, string>;
  /** Last 4 digits of the Aadhaar number (from the reference id). */
  uidLast4: string;
  /** Generation time encoded in the reference id, if parseable. */
  generatedAt: string | null;
  photo: { mime: string; bytes: Uint8Array } | null;
  mobileHash: Uint8Array<ArrayBuffer> | null;
  emailHash: Uint8Array<ArrayBuffer> | null;
  signedData: Uint8Array<ArrayBuffer>;
  signature: Uint8Array<ArrayBuffer>;
}

export interface SecureQrAnchor { name: string; spki: string /* base64url DER SubjectPublicKeyInfo */; simulated: boolean }
export interface SecureQrVerified extends SecureQrData { signer: SecureQrAnchor }

/** A Secure QR's payload (text fields + a ~1-3 KB JPEG 2000 photo) is far below this; a bigger one is a decompression bomb. */
const MAX_SECURE_QR_BYTES = 64 * 1024;

function decimalToBytes(s: string): Uint8Array {
  if (!/^\d{50,8000}$/.test(s)) throw new ProtocolError('secureqr.format', 'Not an Aadhaar Secure QR (expected a long number)');
  let hex = BigInt(s).toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
}
function bytesToDecimal(b: Uint8Array): string {
  return BigInt('0x' + toHex(b)).toString(10);
}
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');
const fromLatin1 = (s: string) => Uint8Array.from(s, (ch) => { const c = ch.charCodeAt(0); if (c > 254) throw new ProtocolError('secureqr.charset', 'Text must be ISO-8859-1'); return c; });

function sniff(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0x4f) return 'image/jp2'; // raw JPEG 2000 codestream (what UIDAI uses)
  if (b[4] === 0x6a && b[5] === 0x50) return 'image/jp2';
  if (b[0] === 0x3c) return 'image/svg+xml';
  return 'application/octet-stream';
}

/** Decode (but do not trust) a Secure QR. */
export async function decodeSecureQr(qr: string): Promise<SecureQrData> {
  const raw = decimalToBytes(qr.trim());
  let data: Uint8Array;
  try { data = await decompress(raw, 'gzip', MAX_SECURE_QR_BYTES, 'secureqr.too_large'); }
  catch (e) { throw (e as ProtocolError).code === 'secureqr.too_large' ? e : new ProtocolError('secureqr.corrupt', 'QR data does not decompress'); }
  if (data.length < SIG_LEN + 40) throw new ProtocolError('secureqr.corrupt', 'QR data too short');
  const v = /^V(\d)$/.test(latin1(data.subarray(0, 2))) ? latin1(data.subarray(0, 2)) : null;
  const names: string[] = v ? ['version', ...V1_FIELDS, 'last_4_digits_mobile_no'] : [...V1_FIELDS];
  const fields: Record<string, string> = {};
  let pos = 0;
  for (const n of names) {
    const end = data.indexOf(DELIM, pos);
    if (end < 0 || end > data.length - SIG_LEN) throw new ProtocolError('secureqr.corrupt', `Missing field ${n}`);
    fields[n] = latin1(data.subarray(pos, end));
    pos = end + 1;
  }
  const status = Number(fields.email_mobile_status);
  if (!(status >= 0 && status <= 3)) throw new ProtocolError('secureqr.corrupt', 'Bad email/mobile status');
  const sigStart = data.length - SIG_LEN;
  let hashEnd = sigStart;
  const take = () => { const h = data.slice(hashEnd - 32, hashEnd); hashEnd -= 32; return h; };
  const mobileHash = status & 2 ? take() : null;
  const emailHash = status & 1 ? take() : null;
  const photoBytes = data.slice(pos, hashEnd);
  const ref = fields.referenceid ?? '';
  const m = /^(\d{4})(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(ref);
  return {
    version: v, fields, uidLast4: ref.slice(0, 4),
    generatedAt: m ? `${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}:${m[7]}+05:30` : null,
    photo: photoBytes.length ? { mime: sniff(photoBytes), bytes: photoBytes } : null,
    mobileHash, emailHash,
    signedData: data.slice(0, sigStart), signature: data.slice(sigStart),
  };
}

/** Verify the signature against pinned anchors. The key is never taken from the QR itself. */
export async function verifySecureQr(qr: string, anchors: SecureQrAnchor[]): Promise<SecureQrVerified> {
  const d = await decodeSecureQr(qr);
  if (!/^\d{4}$/.test(d.uidLast4)) throw new ProtocolError('secureqr.corrupt', 'Bad reference id');
  for (const a of anchors) {
    const key = await crypto.subtle.importKey('spki', b64u.decode(a.spki) as Uint8Array<ArrayBuffer>, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, d.signature, d.signedData)) return { ...d, signer: a };
  }
  throw new ProtocolError('secureqr.signature_invalid', 'Signature does not match any trusted UIDAI key');
}

/**
 * UIDAI's mobile/email check: SHA-256 applied n times, n = last digit of the Aadhaar number (0 → 1).
 * Falls back to the last-4-digits field when the QR carries no hash.
 */
export async function secureQrMatchesMobile(d: SecureQrData, mobile: string): Promise<boolean> {
  const m = mobile.replace(/\D/g, '').slice(-10);
  if (m.length !== 10) return false;
  if (d.mobileHash) {
    let h: Uint8Array<ArrayBuffer> = utf8(m);
    const n = Number(d.uidLast4.at(-1)) || 1;
    for (let i = 0; i < n; i++) h = new Uint8Array(await crypto.subtle.digest('SHA-256', h));
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= h[i]! ^ d.mobileHash[i]!;
    return diff === 0;
  }
  const last4 = d.fields.last_4_digits_mobile_no;
  return !!last4 && /^\d{4}$/.test(last4) && last4 === m.slice(-4);
}

/** DD-MM-YYYY (or YYYY) → YYYY-MM-DD (or YYYY). */
export function secureQrDob(dob: string): string {
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(dob);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : dob;
}

/** Extract the SubjectPublicKeyInfo from a PEM/DER X.509 certificate (UIDAI ships `.cer` files) or a PEM public key. */
export function spkiFromCertificate(input: string | Uint8Array): string {
  let der: Uint8Array;
  if (typeof input === 'string') {
    const pem = /-----BEGIN ([A-Z ]+)-----([\s\S]+?)-----END/.exec(input);
    if (!pem) throw new ProtocolError('secureqr.cert_invalid', 'Expected a PEM certificate or public key');
    der = Uint8Array.from(atob(pem[2]!.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    if (pem[1] === 'PUBLIC KEY') return b64u.encode(der);
  } else der = input;
  const tlv = (at: number) => {
    let len = der[at + 1]!; let hdr = 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = (len << 8) | der[at + 2 + i]!; hdr += n; }
    return { tag: der[at]!, start: at, body: at + hdr, end: at + hdr + len };
  };
  try {
    const cert = tlv(0); const tbs = tlv(cert.body);
    let p = tbs.body;
    if (tlv(p).tag === 0xa0) p = tlv(p).end; // [0] version
    for (let i = 0; i < 5; i++) p = tlv(p).end; // serial, signature alg, issuer, validity, subject
    const spki = tlv(p);
    if (spki.tag !== 0x30) throw new Error();
    return b64u.encode(der.slice(spki.start, spki.end));
  } catch { throw new ProtocolError('secureqr.cert_invalid', 'Could not read the certificate'); }
}

/**
 * Build a Secure QR in UIDAI's V2 layout. Used only by the simulator, signed with a demo key
 * that is labelled as such: it cannot produce anything a real UIDAI anchor would accept.
 */
export async function encodeSecureQr(args: {
  privateKey: CryptoKey; fields: Record<string, string>; photo?: Uint8Array; mobile?: string;
}): Promise<string> {
  const names = ['version', ...V1_FIELDS, 'last_4_digits_mobile_no'];
  const f: Record<string, string> = { version: 'V2', ...args.fields, email_mobile_status: args.mobile ? '2' : '0', last_4_digits_mobile_no: args.mobile ? args.mobile.slice(-4) : 'xxxx' };
  const parts: Uint8Array[] = [];
  for (const n of names) { parts.push(fromLatin1(f[n] ?? '')); parts.push(Uint8Array.of(DELIM)); }
  if (args.photo) parts.push(args.photo);
  if (args.mobile) {
    let h: Uint8Array<ArrayBuffer> = utf8(args.mobile);
    const n = Number((f.referenceid ?? '').slice(0, 4).at(-1)) || 1;
    for (let i = 0; i < n; i++) h = new Uint8Array(await crypto.subtle.digest('SHA-256', h));
    parts.push(h);
  }
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { body.set(p, o); o += p.length; }
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', args.privateKey, body));
  const all = new Uint8Array(body.length + sig.length); all.set(body); all.set(sig, body.length);
  return bytesToDecimal(await compress(all, 'gzip'));
}

export async function generateSecureQrSigner(): Promise<{ privateKey: CryptoKey; spki: string }> {
  const k = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, true, ['sign', 'verify']);
  return { privateKey: k.privateKey, spki: b64u.encode(new Uint8Array(await crypto.subtle.exportKey('spki', k.publicKey))) };
}
