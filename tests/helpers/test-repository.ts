import { defaultDataset } from "../../src/domain/defaults";
import type { Dataset } from "../../src/domain/types";
import type { Repository } from "../../src/persistence/repository";

/**
 * In-memory Repository for tests only. Production code has NO local storage
 * backend: Supabase is the only persistence source for user data.
 */
const TEST_KEY = "test.dataset";

export interface TestBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function memoryBackend(): TestBackend & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}

export function createTestRepository(backend: TestBackend = memoryBackend()): Repository {
  return {
    load(): Dataset {
      const raw = backend.getItem(TEST_KEY);
      if (raw == null) return defaultDataset();
      try {
        return { ...defaultDataset(), ...(JSON.parse(raw) as Partial<Dataset>) };
      } catch {
        return defaultDataset();
      }
    },
    save(dataset: Dataset): void {
      backend.setItem(TEST_KEY, JSON.stringify(dataset));
    },
    clear(): void {
      backend.removeItem(TEST_KEY);
    },
    canWrite(): boolean {
      return true;
    },
  };
}
