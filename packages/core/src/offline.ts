/**
 * Offline presentation for places with no signal (a ration shop in a 2G village). Like ISO 18013-5 reader
 * authentication: while online, the OVSE certifies a key on the shop's device (a "reader certificate") and the
 * device caches the trust registry and the issuer's signed status list. Offline, the device signs a request
 * (QR 1), the wallet answers with a compressed vp_token (QR 2), and the device verifies everything locally:
 * issuer signature, holder binding, nonce, and revocation from the cached list. A list past its expiry fails closed.
 */
import type { JWK } from 'jose';
import { b64u, epochSeconds, fromUtf8, randomId, utf8 } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt, signJwt, verifyJwt } from './jwt';
import { didFromJwk } from './keys';
import { REQUEST_TYP, type DcqlQuery, type RequestObject, type RequestPurpose, type VpToken } from './oid4vp';
import type { RegistrySnapshot } from './registry-types';
import { deflate, inflate, statusListChecker, verifyStatusList, type VerifiedStatusList } from './statuslist';
import { verifyPresentation, type VerificationResult } from './verify';

export const READER_CERT_TYP = 'pratinidhi-reader+jwt';
export const OFFLINE_RESPONSE_URI = 'urn:pratinidhi:offline-qr';

export async function issueReaderCert(args: { ovseKey: CryptoKey; ovseKid?: string; ovseId: string; deviceJwk: JWK; now: Date; ttlSeconds?: number }) {
  const iat = epochSeconds(args.now);
  return signJwt({ iss: args.ovseId, sub: didFromJwk(args.deviceJwk), cnf: { jwk: args.deviceJwk }, iat, exp: iat + (args.ttlSeconds ?? 7 * 86400) }, { key: args.ovseKey, kid: args.ovseKid, typ: READER_CERT_TYP });
}

export async function createOfflineRequest(args: {
  deviceKey: CryptoKey; readerCert: string; clientId: string; clientName: string; category?: string[]; state?: string; dcql: DcqlQuery; purpose: RequestPurpose; now: Date;
}): Promise<{ jwt: string; request: RequestObject }> {
  const iat = epochSeconds(args.now);
  const request: RequestObject & { reader_cert: string } = {
    iss: args.clientId, aud: 'https://self-issued.me/v2', client_id: args.clientId, response_type: 'vp_token', response_mode: 'direct_post',
    response_uri: OFFLINE_RESPONSE_URI, nonce: randomId(16), state: randomId(8), dcql_query: args.dcql, purpose: args.purpose,
    client_metadata: { client_name: args.clientName, category: args.category, state: args.state }, iat, exp: iat + 300, reader_cert: args.readerCert,
  };
  return { jwt: await signJwt(request as unknown as Record<string, unknown>, { key: args.deviceKey, typ: REQUEST_TYP }), request };
}

/** Wallet side, offline: the reader cert must chain to the OVSE key in the wallet's cached registry. */
export async function inspectOfflineRequest(jwt: string, registry: Pick<RegistrySnapshot, 'ovses'>, now: Date): Promise<{ request: RequestObject; reader: string }> {
  const { payload } = peekJwt<RequestObject & { reader_cert?: string } & Record<string, unknown>>(jwt, 'request');
  const ovse = registry.ovses.find((o) => o.id === payload.client_id && o.status === 'active');
  if (!ovse) throw new ProtocolError('offline.reader_unregistered', 'This shop is not in the registry your phone saved');
  if (typeof payload.reader_cert !== 'string') throw new ProtocolError('offline.reader_cert_missing');
  const cert = (await verifyJwt<{ iss: string; sub: string; cnf: { jwk: JWK } }>(payload.reader_cert, ovse.jwk, { typ: READER_CERT_TYP, now, errorPrefix: 'offline.reader_cert' })).payload;
  if (cert.iss !== ovse.id) throw new ProtocolError('offline.reader_cert_issuer');
  await verifyJwt(jwt, cert.cnf.jwk, { typ: REQUEST_TYP, now, errorPrefix: 'offline.request' });
  return { request: payload, reader: cert.sub };
}

/** A QR code holds at most ~4 KB; a presentation inflates to a few KB. Anything bigger is not ours. */
const MAX_QR_CHARS = 16_000;
const MAX_QR_JSON_BYTES = 128 * 1024;
/** Compact QR payload: zlib(JSON) → base64url, with a prefix so a scanner can tell what it read. */
export async function packQr(prefix: 'PVR1' | 'PVP1', value: unknown) { return `${prefix}:${b64u.encode(await deflate(utf8(JSON.stringify(value))))}`; }
export async function unpackQr<T>(prefix: 'PVR1' | 'PVP1', text: string): Promise<T> {
  const t = text.trim();
  if (!t.startsWith(prefix + ':')) throw new ProtocolError('offline.qr_kind', `Expected a ${prefix === 'PVR1' ? 'request' : 'response'} QR`);
  if (t.length > MAX_QR_CHARS) throw new ProtocolError('offline.qr_too_large', 'QR data is too long');
  let raw: Uint8Array;
  try { raw = await inflate(b64u.decode(t.slice(prefix.length + 1)), MAX_QR_JSON_BYTES, 'offline.qr_too_large'); }
  catch (e) { throw (e as ProtocolError).code === 'offline.qr_too_large' ? e : new ProtocolError('offline.qr_corrupt', 'QR could not be read'); }
  try { return JSON.parse(fromUtf8(raw)) as T; } catch { throw new ProtocolError('offline.qr_corrupt', 'QR could not be read'); }
}

export interface TrustBundle { syncedAt: string; registry: RegistrySnapshot; statusLists: Array<{ iss: string; uri: string; jwt: string }> }

/** Verify a presentation with no network. Self-presentation only: delegation needs the live mandate registry. */
export async function verifyOffline(args: { vp: VpToken; request: RequestObject; verifier: { id: string; categories: string[]; state?: string }; bundle: TrustBundle; now: Date; usedNonces: Set<string> }): Promise<VerificationResult> {
  const { bundle, now } = args;
  const fail = (code: string, message: string): VerificationResult => ({ ok: false, checks: [{ id: code, ok: false, detail: message }], credentials: [], actor: { kind: 'self' }, presentationDigest: '', error: { code, message } });
  if (args.usedNonces.has(args.request.nonce)) return fail('offline.replay', 'This request was already answered');
  if (args.request.exp < epochSeconds(now)) return fail('offline.request_expired', 'Request QR expired; show a new one');
  const issuerKey = (iss: string) => bundle.registry.issuers.find((i) => i.id === iss)?.jwks[0];
  let lists: VerifiedStatusList[] | null = null;
  const result = await verifyPresentation(args.vp, args.request, args.verifier, {
    now,
    requireStatus: true,
    resolveIssuerJwk: async (iss) => { const k = issuerKey(iss); if (!k) throw new ProtocolError('vp.issuer_unknown'); return k; },
    issuerAccreditedFor: async (iss, vct) => !!bundle.registry.issuers.find((i) => i.id === iss && i.vcts.includes(vct)),
    credentialActive: async (ref) => {
      const uri = (ref as { status_list?: { uri?: string } })?.status_list?.uri;
      if (!lists) {
        lists = [];
        for (const s of bundle.statusLists) {
          const k = issuerKey(s.iss);
          if (k) lists.push(await verifyStatusList(s.jwt, k, s.uri, now));
        }
      }
      if (!lists.some((l) => l.uri === uri)) throw new ProtocolError('status.list_missing', 'No status list cached for this issuer; sync first');
      return statusListChecker(lists)(ref);
    },
    mandateState: async () => { throw new ProtocolError('offline.delegation_unsupported', 'Permission letters need a live check; ask the nominee to come when the network is up'); },
    agentRegistration: async () => ({ registered: false }),
  });
  if (result.ok) args.usedNonces.add(args.request.nonce);
  return result;
}
