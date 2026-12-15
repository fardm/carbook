/**
 * Write-failure reporting for the persistence layer.
 *
 * Saves are only applied to the in-memory dataset AFTER the backend confirms
 * them, so a failure (network, RLS, constraint, expired session, guest write)
 * leaves the dataset unchanged. Every failed write is logged and reported to
 * the app through a DOM event so the user sees the real result.
 *
 * This module stays free of UI imports so Node tests can load it.
 */
export const WRITE_ERROR_EVENT = "carbook:write-error";

/** Thrown when a write is attempted without an authenticated user. */
export class AuthRequiredError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export function isAuthRequiredError(error: unknown): boolean {
  return error instanceof AuthRequiredError || (error as { name?: unknown } | null)?.name === "AuthRequiredError";
}

/** True when a backend error means the session/token is invalid or expired. */
export function isSessionExpiredError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  const status = typeof record.status === "number" ? record.status : undefined;
  if (status === 401) return true;
  const text = [record.message, record.details, record.hint, record.code]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
  return /jwt|session.*(missing|expired|invalid|not found)|not authenticated|unauthenticated|token.*expired|auth.*required|pgrst30[01]/.test(
    text,
  );
}

export function reportWriteError(error: unknown): void {
  console.error("[persistence] write failed:", error);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(WRITE_ERROR_EVENT, { detail: error }));
  }
}
