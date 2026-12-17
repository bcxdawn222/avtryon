import type { ConsentStorage } from './consent';

/** In-memory consent storage for tests. */
export function memoryStorage(): ConsentStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
}
