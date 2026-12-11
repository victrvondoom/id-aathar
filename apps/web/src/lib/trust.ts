import type * as C from '@pratinidhi/core';
import { api } from './api';

let registryCache: C.RegistrySnapshot | null = null;

/** Registry keys come from the configured application, never from a receipt's JWT headers. */
export async function registry() {
  if (!registryCache) {
    registryCache = await api<C.RegistrySnapshot>('/api/registry');
    try { localStorage.setItem('registry-cache', JSON.stringify(registryCache)); } catch { /* storage may be unavailable */ }
  }
  return registryCache;
}

/** Cached keys support historical signature checking; they do not establish current authorization. */
export function cachedRegistry(): C.RegistrySnapshot | null {
  if (registryCache) return registryCache;
  try { return JSON.parse(localStorage.getItem('registry-cache') ?? 'null') as C.RegistrySnapshot | null; }
  catch { return null; }
}
