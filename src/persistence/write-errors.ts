/**
 * Write-failure reporting for the persistence layer.
 *
 * Saves are queued and run in the background, so a backend error (network,
 * RLS, constraint) would otherwise be lost. Every queued write failure is
 * logged here, and callers that must confirm the write (tire operations,
 * repository swaps) await `flush()` which rethrows it.
 *
 * A DOM event is dispatched too, so the app can tell the user. This module
 * stays free of UI imports so Node tests can load it.
 */
export const WRITE_ERROR_EVENT = "carbook:write-error";

export function reportWriteError(error: unknown): void {
  console.error("[persistence] write failed:", error);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(WRITE_ERROR_EVENT, { detail: error }));
  }
}
