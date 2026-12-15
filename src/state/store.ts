import { defaultDataset } from "../domain/defaults";
import type { Dataset } from "../domain/types";
import { createReadOnlyRepository, type Repository } from "../persistence/repository";
import { AuthRequiredError, reportWriteError } from "../persistence/write-errors";

/**
 * Minimal in-memory store: holds the dataset, persists every change through
 * the repository, and notifies subscribers so views can re-render.
 *
 * No optimistic updates: a mutation is applied to the in-memory dataset ONLY
 * after the repository confirms the write (save + flush). If the backend
 * rejects the write (network, RLS, expired session) or the user is a guest
 * (read-only repository), the dataset stays exactly as it was before the
 * call and the error is reported through `reportWriteError`.
 *
 * Backend swap: logging in/out moves the store between the read-only guest
 * repository (empty dataset, writes rejected) and the user's Supabase
 * repository. `setRepository()` waits for pending writes, loads the new
 * backend, then swaps repository + dataset atomically.
 */

export class Store {
  private dataset: Dataset;
  private readonly listeners = new Set<() => void>();
  private readonly initialReady: Promise<void>;
  private repository: Repository;
  /** True once `dataset` reflects the active repository's persisted data. */
  private hydrated = false;
  /** Serializes async writes so each mutation sees the previous confirmed one. */
  private writeChain: Promise<void> = Promise.resolve();
  /** Outcome of the latest async write (flush() reports its failure). */
  private lastWrite: Promise<void> = Promise.resolve();

  constructor(repository: Repository = createReadOnlyRepository()) {
    this.repository = repository;
    this.dataset = repository.load();
    this.initialReady = this.hydrate(repository);
  }

  /** Resolves once the ACTIVE backend's initial async load has settled. */
  ready(): Promise<void> {
    return this.initialReady;
  }

  /** Current dataset snapshot. Do not mutate it directly — use update(). */
  get(): Dataset {
    return this.dataset;
  }

  /** True only when the active backend may persist writes (authenticated). */
  canWrite(): boolean {
    return this.hydrated && this.repository.canWrite();
  }

  private hydrate(repository: Repository): Promise<void> {
    const initial = repository.initialLoad?.();
    if (!initial) {
      this.hydrated = true;
      return Promise.resolve();
    }
    return initial
      .catch(() => undefined)
      .then(() => {
        if (this.repository !== repository) return;
        this.dataset = repository.load();
        this.hydrated = true;
        this.notify();
      });
  }

  /** Waits until the active backend has stored every queued write. */
  async flush(): Promise<void> {
    await this.writeChain;
    await this.repository.flush?.();
    await this.lastWrite;
  }

  /** Restores a snapshot in memory WITHOUT persisting (kept for tests). */
  restore(dataset: Dataset): void {
    this.dataset = dataset;
    this.notify();
  }

  /**
   * Applies `mutate` to a clone and persists it. The in-memory dataset and
   * listeners change only after the backend confirms the write. Failures are
   * reported (never swallowed) and leave the previous dataset untouched.
   */
  update(mutate: (draft: Dataset) => void): void {
    void this.commit(mutate).catch(() => undefined);
  }

  /** Same as update(), but the returned promise settles with the real result. */
  commit(mutate: (draft: Dataset) => void): Promise<void> {
    return this.commitNext(() => {
      const draft: Dataset = structuredClone(this.dataset);
      mutate(draft);
      return draft;
    });
  }

  /** Replaces the whole dataset (import) and persists after confirmation. */
  replace(dataset: Dataset): void {
    void this.commitReplace(dataset).catch(() => undefined);
  }

  commitReplace(dataset: Dataset): Promise<void> {
    return this.commitNext(() => dataset);
  }

  /** Discards all data and restores the default dataset. */
  reset(): void {
    void this.commitReset().catch(() => undefined);
  }

  commitReset(): Promise<void> {
    return this.commitNext(() => defaultDataset(), { clear: true });
  }

  private isSynchronous(): boolean {
    return !this.repository.initialLoad && !this.repository.flush;
  }

  private commitNext(
    buildNext: () => Dataset,
    options: { clear?: boolean } = {},
  ): Promise<void> {
    // Synchronous backends (tests / memory repositories): confirmation is
    // immediate, so apply before returning (no optimistic window exists).
    if (this.hydrated && this.isSynchronous()) {
      try {
        if (!this.repository.canWrite()) throw new AuthRequiredError();
        const next = buildNext();
        if (options.clear) this.repository.clear();
        this.repository.save(next);
        this.dataset = next;
        this.notify();
        return Promise.resolve();
      } catch (error) {
        reportWriteError(error);
        return Promise.reject(error);
      }
    }

    const run = this.writeChain.then(async () => {
      await this.initialReady.catch(() => undefined);
      if (!this.repository.canWrite()) throw new AuthRequiredError();
      const next = buildNext();
      if (options.clear) this.repository.clear();
      this.repository.save(next);
      await this.repository.flush?.();
      this.dataset = next;
      this.notify();
    });
    this.lastWrite = run;
    run.catch(() => undefined);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run.catch((error: unknown) => {
      reportWriteError(error);
      throw error;
    });
  }

  /**
   * Re-binds the persistence backend in one atomic step and returns true on
   * success, false if the new backend's initial load failed (the old backend
   * is kept active in that case).
   */
  async setRepository(repository: Repository): Promise<boolean> {
    await this.writeChain.catch(() => undefined);
    await (this.repository.flush?.() ?? Promise.resolve()).catch(() => undefined);
    const initial = repository.initialLoad?.();
    if (initial) {
      let failed = false;
      await initial.catch(() => {
        failed = true;
      });
      if (failed) return false;
    }
    this.repository = repository;
    this.dataset = repository.load();
    this.hydrated = true;
    this.notify();
    return true;
  }

  /** Registers a change listener; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** Application-wide store. Starts on the read-only guest repository; the
 * data layer swaps it to Supabase once an authenticated session is restored. */
export const store = new Store();
