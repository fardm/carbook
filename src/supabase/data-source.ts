import { store } from "../state/store";
import {
  createReadOnlyRepository,
  SyncRepositoryAdapter,
  type Repository,
} from "../persistence/repository";
import { auth } from "./auth";
import { getSupabase } from "./client";
import { SupabaseRepository } from "./repository";

/**
 * Centralized data source — the ONLY place in the app that decides which
 * persistence backend is active:
 *
 *   if authenticated  →  SupabaseRepository (user's own rows, RLS-scoped)
 *   else (guest)      →  read-only repository (empty dataset, writes rejected)
 *
 * Supabase is the single source of truth for all user data. Guest mode is
 * read-only: no local database, no fallback storage, no guest migration.
 * This module listens to auth transitions and swaps the store's repository
 * atomically so the UI never shows one user's data to another.
 */

/** Read-only guest repository: load returns the default dataset; save/clear
 * throw AuthRequiredError (enforced again in the store and repository). */
const guestRepository: Repository = createReadOnlyRepository();

function repositoryForUser(userId: string): Repository | null {
  const client = getSupabase();
  if (!client) return null;
  return new SyncRepositoryAdapter(new SupabaseRepository(client, userId));
}

/* Backend swaps are serialized through a promise chain so rapid auth
 * transitions (login → logout in quick succession) can never interleave
 * half-finished repository swaps. */
let swapChain: Promise<void> = Promise.resolve();

/** Auth state already applied to the store (undefined = nothing yet). */
let lastAppliedUserId: string | null | undefined = undefined;

/**
 * Boots the data layer: initializes auth state (which resolves the persisted
 * Supabase session from localStorage), then applies the correct repository
 * for the restored session. Views must await this before their first data
 * read (main.ts does).
 */
export async function initializeDataSource(): Promise<void> {
  await auth.initialize();
  auth.subscribe(() => {
    void applyAuthState();
  });
  await applyAuthState();
}

/**
 * Applies the backend matching the CURRENT auth state:
 *   - authenticated → swap the store to that user's Supabase repository;
 *   - guest → swap to the read-only guest repository (empty dataset).
 */
export function applyAuthState(): Promise<void> {
  const next = swapChain.then(applyAuthStateInner);
  swapChain = next.catch(() => undefined);
  return next;
}

async function applyAuthStateInner(): Promise<void> {
  const user = auth.getUser();
  if (user?.id != null && user.id === lastAppliedUserId) return;
  if (user == null && lastAppliedUserId === null) return;
  if (user) {
    const cloudRepository = repositoryForUser(user.id);
    if (!cloudRepository) {
      // No Supabase env: there is no writable backend, stay read-only.
      lastAppliedUserId = null;
      await store.setRepository(guestRepository);
      return;
    }
    const ok = await store.setRepository(cloudRepository);
    // Only mark the backend as active if the load succeeded, so the next auth
    // event retries a failed swap instead of keeping a stale backend.
    if (ok) lastAppliedUserId = user.id;
    return;
  }
  lastAppliedUserId = null;
  await store.setRepository(guestRepository);
}

/** Test hook: forget applied state between tests. */
export function resetDataSourceForTests(): void {
  lastAppliedUserId = undefined;
  swapChain = Promise.resolve();
}
