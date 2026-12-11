export class ApiError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
export async function api<T = any>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  return send<T>(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
/** OpenID4VP 1.0 direct_post: the Authorization Response is form-encoded, vp_token as a JSON string, with the request's state. */
export async function directPost<T = any>(responseUri: string, vpToken: unknown, state: string): Promise<T> {
  return send<T>(responseUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ vp_token: JSON.stringify(vpToken), state }).toString(),
  });
}
/** Aadhaar App callback (UIDAI's contract): {txn, token}, authenticated with the scanned QR JWT. */
export async function uidaiPost<T = any>(callBack: string, qrJwt: string, txn: string, token: string): Promise<T> {
  return send<T>(callBack, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${qrJwt}` }, body: JSON.stringify({ txn, token }) });
}
async function send<T>(path: string, init: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const text = await r.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!r.ok) throw new ApiError(json?.error ?? 'http.' + r.status, json?.message ?? `Request failed (${r.status})`);
  return json as T;
}
