/** Shared helpers for persisting a per-page sort selection in localStorage. */

const PREFIX = "carbook:sort:";

export function sortStorageKey(page: string): string {
  return `${PREFIX}${page}`;
}

export function readSortPreference(
  key: string,
  allowed: readonly string[],
  fallback: string,
): string {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw && allowed.includes(raw)) return raw;
  } catch {
    /* ignore storage errors */
  }
  return fallback;
}

export function writeSortPreference(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* ignore storage errors */
  }
}
