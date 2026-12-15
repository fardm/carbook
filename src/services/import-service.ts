import type { Dataset } from "../domain/types";
import { remapDatasetIds } from "../domain/id-remap";

/**
 * Import confirmation service.
 *
 * Replaces the whole dataset with fresh ids, waits for the backend to confirm
 * the write, and rolls the in-memory dataset back if storage fails. The view
 * reports success only after this promise resolves.
 */
export interface ImportStore {
  ready(): Promise<void>;
  get(): Dataset;
  replace(dataset: Dataset): void;
  flush(): Promise<void>;
  restore(dataset: Dataset): void;
}

export async function commitImport(store: ImportStore, dataset: Dataset): Promise<void> {
  await store.ready().catch(() => undefined);
  const before = store.get();
  // Fresh ids for every imported record: a backup may come from another
  // account, and its ids are primary keys shared by all users.
  store.replace(remapDatasetIds(dataset));
  try {
    await store.flush();
  } catch (error) {
    store.restore(before);
    throw error;
  }
}
