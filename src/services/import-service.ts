import type { Dataset } from "../domain/types";
import { remapDatasetIds } from "../domain/id-remap";

/**
 * Import confirmation service.
 *
 * Replaces the whole dataset with fresh ids and waits for the backend to
 * confirm the write. The Store applies the new dataset only after Supabase
 * confirms it, so a failed write leaves the previous dataset untouched and
 * the promise rejects with the real error.
 */
export interface ImportStore {
  commitReplace(dataset: Dataset): Promise<void>;
}

export async function commitImport(store: ImportStore, dataset: Dataset): Promise<void> {
  // Fresh ids for every imported record: a backup may come from another
  // account, and its ids are primary keys shared by all users.
  await store.commitReplace(remapDatasetIds(dataset));
}
