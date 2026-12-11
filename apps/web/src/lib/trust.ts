import type * as C from '@pratinidhi/core';
import { api } from './api';

let registryCache: C.RegistrySnapshot | null = null;
let registryRead: Promise<C.RegistrySnapshot> | null = null;

/** Registry keys come from the configured application, never from a receipt's JWT headers. */
export async function registry(refresh = false): Promise<C.RegistrySnapshot> {
  if (registryCache && !refresh) return registryCache;
  // Receipt verification may request current keys. Coalesce simultaneous reads and keep
  // the last successful snapshot if the network fails; ordinary request callers stay cached.
  if (!registryRead) {
    registryRead = api<C.RegistrySnapshot>('/api/registry').then((snapshot) => {
      registryCache = snapshot;
      try { localStorage.setItem('registry-cache', JSON.stringify(snapshot)); } catch { /* storage may be unavailable */ }
      return snapshot;
    }).finally(() => { registryRead = null; });
  }
  return registryRead;
}

/** Cached keys support historical signature checking; they do not establish current authorization. */
export function cachedRegistry(): C.RegistrySnapshot | null {
  if (registryCache) return registryCache;
  try { return JSON.parse(localStorage.getItem('registry-cache') ?? 'null') as C.RegistrySnapshot | null; }
  catch { return null; }
}
