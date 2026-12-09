export class ApiError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
export async function api<T = any>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!r.ok) throw new ApiError(json?.error ?? 'http.' + r.status, json?.message ?? `Request failed (${r.status})`);
  return json as T;
}
