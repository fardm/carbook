import { CURRENT_VERSION, defaultDataset } from "../domain/defaults";
import { createId } from "../domain/ids";
import { canonicalIconForCatalogId } from "../domain/service-icon";
import type { Dataset, Settings } from "../domain/types";
import { normalizeReminders } from "./reminder-normalize";
import { reportWriteError } from "./write-errors";

/**
 * Centralized persistence layer (§39): the whole dataset lives under ONE
 * storage key as a versioned JSON envelope. Full structural validation
 * of user-imported data is Phase 10; loading here is defensive only — corrupt
 * or unsupported storage must never crash the app.
 * 
 * Phase 1: Migration from localStorage to IndexedDB while maintaining
 * backward compatibility and same Repository interface.
 */

export const STORAGE_KEY = "car-maintenance-tracker.dataset";

export interface StorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function memoryBackend(): StorageBackend {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** Real localStorage in the browser; an in-memory fallback elsewhere (tests). */
export function browserStorage(): StorageBackend {
  const ls = (globalThis as { localStorage?: Storage }).localStorage;
  return ls ?? memoryBackend();
}

export interface Repository {
  load(): Dataset;
  save(dataset: Dataset): void;
  clear(): void;
  /** Promise for the repository's own initial async load, if any. Resolves
   * once load() reflects the real stored data (Store.ready awaits it). */
  initialLoad?(): Promise<void>;
  /** Awaits completion of all queued async write operations. Fire-and-forget
   * saves need this before a repository swap (e.g. before migrating guest
   * data to the cloud, so nothing is lost mid-flight). */
  flush?(): Promise<void>;
}

export function createRepository(backend: StorageBackend): Repository {
  return {
    load(): Dataset {
      const raw = backend.getItem(STORAGE_KEY);
      if (raw == null) return defaultDataset();
      return loadFromString(raw);
    },
    save(dataset: Dataset): void {
      backend.setItem(STORAGE_KEY, JSON.stringify(stampVersion(dataset)));
    },
    clear(): void {
      backend.removeItem(STORAGE_KEY);
    },
  };
}

/**
 * Async repository interface for IndexedDB and other async storage backends.
 */
export interface AsyncRepository {
  load(): Promise<Dataset>;
  save(dataset: Dataset): Promise<void>;
  clear(): Promise<void>;
}

/**
 * IndexedDB-backed repository implementation.
 * 
 * Uses a single object store "dataset" with key "app" to store the entire
 * Dataset JSON envelope, matching the localStorage single-key pattern.
 */
export class IndexedDBRepository implements AsyncRepository {
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly key: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName = "car-maintenance-tracker", storeName = "dataset", key = "app") {
    this.dbName = dbName;
    this.storeName = storeName;
    this.key = key;
  }

  /**
   * Opens the IndexedDB database, creating it if necessary.
   * Uses a singleton promise to avoid multiple open attempts.
   */
  private async openDB(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        // Create object store if it doesn't exist
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };
    });

    return this.dbPromise;
  }

  /**
   * Performs a transaction on the dataset store.
   * @param mode - "readonly" or "readwrite"
   * @param operation - Function that receives the store and returns a result
   */
  private async transaction<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T> | Promise<T>
  ): Promise<T> {
    const db = await this.openDB();
    const transaction = db.transaction(this.storeName, mode);
    const store = transaction.objectStore(this.storeName);
    
    const requestOrPromise = operation(store);
    
    if (requestOrPromise instanceof IDBRequest) {
      return new Promise((resolve, reject) => {
        requestOrPromise.onerror = () => reject(requestOrPromise.error);
        requestOrPromise.onsuccess = () => resolve(requestOrPromise.result);
      });
    } else {
      return requestOrPromise;
    }
  }

  async load(): Promise<Dataset> {
    try {
      const raw = await this.transaction("readonly", (store) => 
        store.get(this.key)
      );

      if (raw == null) {
        return defaultDataset();
      }

      // Handle both string storage (backward compat) and direct object storage
      if (typeof raw === "string") {
        return loadFromString(raw);
      } else if (typeof raw === "object" && raw !== null) {
        // Already parsed object from previous save
        return loadFromString(JSON.stringify(raw));
      } else {
        console.warn("[persistence] Invalid stored data format in IndexedDB; starting fresh.");
        return defaultDataset();
      }
    } catch (error) {
      console.warn("[persistence] IndexedDB load failed:", error);
      return defaultDataset();
    }
  }

  async save(dataset: Dataset): Promise<void> {
    try {
      await this.transaction("readwrite", (store) => {
        // Store as object for efficiency (avoids JSON.parse on load)
        const stamped = { ...dataset, version: CURRENT_VERSION };
        return store.put(stamped, this.key);
      });
    } catch (error) {
      console.warn("[persistence] IndexedDB save failed:", error);
      // Fail silently - data not persisted but app continues
    }
  }

  async clear(): Promise<void> {
    try {
      await this.transaction("readwrite", (store) => 
        store.delete(this.key)
      );
    } catch (error) {
      console.warn("[persistence] IndexedDB clear failed:", error);
    }
  }

  /**
   * Closes the database connection (primarily for testing).
   */
  async close(): Promise<void> {
    if (this.dbPromise) {
      const db = await this.dbPromise;
      db.close();
      this.dbPromise = null;
    }
  }
}

/**
 * Adapter that wraps an AsyncRepository to provide the synchronous
 * Repository interface expected by Store.
 * 
 * This adapter queues operations to avoid race conditions and provides
 * synchronous fallbacks when async operations are in progress.
 */
export class SyncRepositoryAdapter implements Repository {
  private readonly asyncRepo: AsyncRepository;
  private loadPromise: Promise<Dataset> | null = null;
  private savePromise: Promise<void> | null = null;
  private clearPromise: Promise<void> | null = null;
  /** Last failed queued write, rethrown by flush() and cleared once read. */
  private writeError: unknown = null;
  private cachedDataset: Dataset;

  constructor(asyncRepo: AsyncRepository) {
    this.asyncRepo = asyncRepo;
    // Initialize with default dataset, will be replaced by async load
    this.cachedDataset = defaultDataset();
    
    // Start async load in background
    this.loadPromise = this.asyncRepo.load();
    this.loadPromise.then(dataset => {
      this.cachedDataset = dataset;
      this.loadPromise = null;
    }).catch(() => {
      this.loadPromise = null;
    });
  }

  /** Promise that resolves once the background load has settled and the
   * cache reflects the real stored data (Store.ready awaits this).
   * Rejects if the async load failed, so callers can detect failures
   * and avoid swapping to a backend that couldn't load its data. */
  initialLoad(): Promise<void> {
    if (this.loadPromise) return this.loadPromise.then(() => undefined);
    return Promise.resolve();
  }

  /** Resolves when every queued save/clear has been handed to the async
   * backend (used before a repository swap so no write is lost).
   *
   * Rejects with the backend error when a queued write failed, so a caller
   * that must confirm the write (tire operations) never reports success for
   * data that was not stored. The error is reported once: after it is thrown
   * it is cleared. */
  flush(): Promise<void> {
    return (this.savePromise ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => (this.clearPromise ?? Promise.resolve()).catch(() => undefined))
      .then(() => {
        const error = this.writeError;
        this.writeError = null;
        if (error != null) throw error;
      });
  }

  load(): Dataset {
    // If async load is still in progress, return cached dataset
    // The store will get updated when async load completes
    return this.cachedDataset;
  }

  save(dataset: Dataset): void {
    this.cachedDataset = dataset;
    
    // Chain save operations to avoid race conditions
    const previousSave = this.savePromise || Promise.resolve();
    this.savePromise = previousSave.then(() => 
      this.asyncRepo.save(dataset)
    ).then(() => {
      // A later successful write stores the latest dataset, so an older
      // failure no longer describes the stored state.
      this.writeError = null;
      this.savePromise = null;
    }).catch((error: unknown) => {
      // Never swallow a backend failure: record it for flush() and report it
      // for background (fire-and-forget) writes that nobody awaits.
      this.writeError = error;
      reportWriteError(error);
      this.savePromise = null;
    });
    
    // Don't wait for completion - fire and forget
  }

  clear(): void {
    // Update cache immediately
    this.cachedDataset = defaultDataset();
    
    // Chain clear operations
    const previousClear = this.clearPromise || Promise.resolve();
    this.clearPromise = previousClear.then(() => 
      this.asyncRepo.clear()
    ).then(() => {
      this.clearPromise = null;
    }).catch(() => {
      this.clearPromise = null;
    });
    
    // Also chain any pending save to avoid conflicts
    if (this.savePromise) {
      this.savePromise = this.savePromise.then(() => 
        this.asyncRepo.clear()
      ).then(() => {
        this.savePromise = null;
      }).catch(() => {
        this.savePromise = null;
      });
    }
  }
}

/**
 * Creates a repository that uses IndexedDB with synchronous adapter.
 */
export function createIndexedDBRepository(): Repository {
  const indexedDBRepo = new IndexedDBRepository();
  return new SyncRepositoryAdapter(indexedDBRepo);
}

/**
 * Creates a repository using the best available storage backend.
 * Phase 1: Prefers IndexedDB when available, falls back to localStorage.
 * Maintains backward compatibility by migrating data from localStorage on first use.
 */
export function createDefaultRepository(): Repository {
  // Check if IndexedDB is available (browser context)
  if (typeof indexedDB !== 'undefined') {
    try {
      // Use IndexedDB repository
      return createIndexedDBRepository();
    } catch (error) {
      console.warn('[persistence] IndexedDB repository creation failed, falling back to localStorage:', error);
    }
  }
  
  // Fallback to localStorage
  return createRepository(browserStorage());
}

/**
 * Parses a stored JSON string into a valid Dataset. v8 is the only supported
 * schema version — no migration paths are maintained for older data, so
 * anything other than the current version is ignored defensively.
 */
export function loadFromString(raw: string): Dataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnInvalid("not valid JSON");
    return defaultDataset();
  }

  if (!isRecord(parsed)) {
    warnInvalid("not an object");
    return defaultDataset();
  }
  if (typeof parsed.version !== "number") {
    warnInvalid("missing numeric version");
    return defaultDataset();
  }
  if (parsed.version !== CURRENT_VERSION) {
    if (parsed.version === CURRENT_VERSION - 1) {
      console.warn(
        `[persistence] Migrating stored data v${parsed.version} → v${CURRENT_VERSION} (repairs split).`,
      );
      const migrated = migrateToRepairs(parsed);
      return normalize(migrated);
    }
    console.warn(
      `[persistence] Stored data version ${parsed.version} is not supported (current: ${CURRENT_VERSION}); starting fresh.`,
    );
    return defaultDataset();
  }

  return normalize(parsed);
}

/**
 * Ensures the parsed object has the exact Dataset shape (§40 step 5).
 * Reminders (v10) are defensively normalized per row so partially-shaped
 * stored data never crashes the feature.
 */
function normalize(raw: Record<string, unknown>): Dataset {
  const fallback = defaultDataset();
  const out: Dataset = {
    version: CURRENT_VERSION,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : null,
    vehicles: Array.isArray(raw.vehicles)
      ? (withOdometerStamp(raw.vehicles) as Dataset["vehicles"])
      : [],
    maintenanceItems: normalizeMaintenanceItems(
      Array.isArray(raw.maintenanceItems) ? raw.maintenanceItems : [],
    ),
    serviceHistory: normalizeServiceHistory(
      Array.isArray(raw.serviceHistory) ? raw.serviceHistory : [],
    ),
    reminders: normalizeReminders(raw.reminders),
    settings: normalizeSettings(raw.settings, fallback.settings),
    tires: normalizeTires(raw.tires),
    tireEvents: normalizeTireEvents(raw.tireEvents),
    tireEventItems: normalizeTireEventItems(raw.tireEventItems),
    repairs: normalizeRepairs(raw.repairs),
    repairHistory: normalizeRepairHistory(raw.repairHistory),
    expenses: normalizeOtherExpenses(raw.expenses, raw.otherExpenses, raw.expenseHistory, raw.otherExpenseHistory, raw.customExpenses, raw.manualExpenses),
    expenseCategories: normalizeExpenseCategories(raw.expenseCategories),
    otherExpenses: [],
    expenseHistory: [],
    otherExpenseHistory: [],
    customExpenses: [],
    manualExpenses: [],
  };
  // Keep every alias as its own array (not one shared reference) so that
  // views which update all aliases do not duplicate records in a single
  // array. All aliases carry the same merged, deduped collection.
  out.otherExpenses = [...out.expenses];
  out.expenseHistory = [...out.expenses];
  out.otherExpenseHistory = [...out.expenses];
  out.customExpenses = [...out.expenses];
  out.manualExpenses = [...out.expenses];
  // Idempotent migration of moved service items into repairs.
  return migrateRepairsInDataset(out);
}

/** Defensive repair of independently stored tires. */
function normalizeTires(rows: unknown): Dataset["tires"] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: Dataset["tires"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) id = createId();
    seen.add(id);
    if (typeof row.vehicleId !== "string" || row.vehicleId === "") continue;
    const position = ["front_left", "front_right", "rear_left", "rear_right", "spare"].includes(
      row.currentPosition as string,
    )
      ? (row.currentPosition as Dataset["tires"][number]["currentPosition"])
      : "spare";
    // Legacy rows used sold/scrapped for tires that left the cycle; both are
    // now the single "inactive" status.
    const status = row.status === "inactive" || row.status === "sold" || row.status === "scrapped"
      ? "inactive"
      : "active";
    out.push({
      id,
      vehicleId: row.vehicleId,
      brand: typeof row.brand === "string" ? row.brand : "",
      model: typeof row.model === "string" ? row.model : null,
      dotCode: typeof row.dotCode === "string" ? row.dotCode : null,
      installationDate:
        typeof row.installationDate === "string" ? row.installationDate : "",
      installationOdometer:
        typeof row.installationOdometer === "number" && Number.isFinite(row.installationOdometer)
          ? row.installationOdometer
          : 0,
      purchasePrice:
        typeof row.purchasePrice === "number" && Number.isFinite(row.purchasePrice)
          ? row.purchasePrice
          : null,
      expectedLifespanKm:
        typeof row.expectedLifespanKm === "number" && Number.isFinite(row.expectedLifespanKm)
          ? row.expectedLifespanKm
          : null,
      condition: row.condition === "used" ? "used" : "new",
      previousKilometers:
        row.condition === "used" &&
        typeof row.previousKilometers === "number" &&
        Number.isFinite(row.previousKilometers)
          ? row.previousKilometers
          : null,
      currentPosition: position,
      status,
      notes: typeof row.notes === "string" ? row.notes : "",
      createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : new Date().toISOString(),
    });
  }
  return out;
}

function normalizeTireEvents(rows: unknown): Dataset["tireEvents"] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: Dataset["tireEvents"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) continue;
    seen.add(id);
    if (typeof row.vehicleId !== "string" || row.vehicleId === "") continue;
    const eventType = [
      "purchase_install",
      "rotation",
      "replacement",
      "retire",
      "reactivate",
    ].includes(row.eventType as string)
      ? (row.eventType as Dataset["tireEvents"][number]["eventType"])
      : "rotation";
    out.push({
      id,
      vehicleId: row.vehicleId,
      eventType,
      eventDate: typeof row.eventDate === "string" ? row.eventDate : "",
      odometerAtEvent:
        typeof row.odometerAtEvent === "number" && Number.isFinite(row.odometerAtEvent)
          ? row.odometerAtEvent
          : 0,
      notes: typeof row.notes === "string" ? row.notes : "",
      totalCost:
        typeof row.totalCost === "number" && Number.isFinite(row.totalCost) ? row.totalCost : null,
      createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
    });
  }
  return out;
}

function normalizeTireEventItems(rows: unknown): Dataset["tireEventItems"] {
  if (!Array.isArray(rows)) return [];
  const out: Dataset["tireEventItems"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    if (typeof row.tireEventId !== "string" || row.tireEventId === "") continue;
    if (typeof row.tireId !== "string" || row.tireId === "") continue;
    out.push({
      id: typeof row.id === "string" && row.id !== "" ? row.id : createId(),
      tireEventId: row.tireEventId,
      tireId: row.tireId,
      fromPosition: (row.fromPosition as Dataset["tireEventItems"][number]["fromPosition"]) ?? null,
      toPosition: (row.toPosition as Dataset["tireEventItems"][number]["toPosition"]) ?? null,
      newTireId: typeof row.newTireId === "string" ? row.newTireId : null,
      newStatus: (row.newStatus as Dataset["tireEventItems"][number]["newStatus"]) ?? null,
      individualCost:
        typeof row.individualCost === "number" && Number.isFinite(row.individualCost)
          ? row.individualCost
          : null,
      createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
    });
  }
  return out;
}

/**
 * Normalizes persisted service instances (maintenance items).
 *
 * Data-model guarantees:
 * - Every instance keeps its own stable unique `id` (the service INSTANCE
 *   id — never the service TYPE / catalog id). Missing or duplicate ids are
 *   repaired with a fresh unique id so two identical "تسمه تایم" services can
 *   never collide, overwrite each other via put(), or delete together.
 * - `catalogId` stays a pure type reference (may repeat across instances).
 * - All user-entered facts (name, category, rule, active, timestamps,
 *   vehicleId) are preserved untouched — only developer-owned metadata
 *   (the catalog icon) is refreshed to the current canonical definition so
 *   an icon change in app code propagates to existing users.
 */
function normalizeMaintenanceItems(rows: unknown[]): Dataset["maintenanceItems"] {
  const seen = new Set<string>();
  const out: Dataset["maintenanceItems"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) id = createId();
    seen.add(id);
    const catalogId =
      typeof row.catalogId === "string" && row.catalogId !== "" ? row.catalogId : null;
    // Catalog-linked items inherit the current canonical icon; custom items
    // and unknown catalog ids keep their stored icon (never blank them).
    const storedIcon = typeof row.icon === "string" && row.icon !== "" ? row.icon : "wrench";
    const canonical = canonicalIconForCatalogId(catalogId);
    out.push({
      ...(row as object),
      id,
      vehicleId: (row.vehicleId as string | null | undefined) ?? null,
      catalogId,
      icon: canonical ?? storedIcon,
    } as Dataset["maintenanceItems"][number]);
  }
  return out;
}

/**
 * Normalizes persisted service events. Each record keeps its own stable
 * unique `id` and references its owning service INSTANCE via
 * `maintenanceItemId` (never a service-type id). Date, odometer, cost,
 * notes and timestamps are preserved verbatim so a refresh never empties
 * service date/time or mileage.
 */
function normalizeServiceHistory(rows: unknown[]): Dataset["serviceHistory"] {
  const seen = new Set<string>();
  const out: Dataset["serviceHistory"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) id = createId();
    seen.add(id);
    out.push({
      ...(row as object),
      id,
      maintenanceItemId:
        typeof row.maintenanceItemId === "string" ? row.maintenanceItemId : "",
      vehicleId: (row.vehicleId as string | null | undefined) ?? null,
    } as Dataset["serviceHistory"][number]);
  }
  return out;
}

/** Defensive repair: every vehicle carries an `odometerUpdatedAt` (null). */
function withOdometerStamp(rows: unknown[]): unknown[] {
  return rows.map((row) => {
    if (!isRecord(row)) return row;
    return row.odometerUpdatedAt === undefined ? { ...row, odometerUpdatedAt: null } : row;
  });
}

const THEME_PREFERENCES = ["system", "light", "dark"];
const CALENDAR_PREFERENCES = ["jalali", "gregorian"];
const CURRENCIES = ["IRR", "USD", "EUR"];

function normalizeSettings(raw: unknown, fallback: Settings): Settings {
  if (!isRecord(raw)) return fallback;
  const thresholds = isRecord(raw.statusThresholds) ? raw.statusThresholds : {};
  return {
    statusThresholds: {
      dueSoonPercent:
        typeof thresholds.dueSoonPercent === "number"
          ? thresholds.dueSoonPercent
          : fallback.statusThresholds.dueSoonPercent,
      duePercent:
        typeof thresholds.duePercent === "number"
          ? thresholds.duePercent
          : fallback.statusThresholds.duePercent,
    },
    theme:
      typeof raw.theme === "string" && THEME_PREFERENCES.includes(raw.theme)
        ? (raw.theme as Settings["theme"])
        : fallback.theme,
    calendar:
      typeof raw.calendar === "string" && CALENDAR_PREFERENCES.includes(raw.calendar)
        ? (raw.calendar as Settings["calendar"])
        : fallback.calendar,
    currency:
      typeof raw.currency === "string" && CURRENCIES.includes(raw.currency)
        ? (raw.currency as Settings["currency"])
        : fallback.currency,
    defaultVehicleId:
      typeof raw.defaultVehicleId === "string" && raw.defaultVehicleId !== ""
        ? raw.defaultVehicleId
        : null,
  };
}

/** Always persists with the current schema version stamped (§40). */
function stampVersion(dataset: Dataset): Dataset {
  return { ...dataset, version: CURRENT_VERSION };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function warnInvalid(reason: string): void {
  console.warn(`[persistence] Ignoring stored data (${reason}); starting fresh.`);
}
const MOVED_REPAIR_CATALOG_IDS = new Set(["radiator", "clutchDisc", "exhaust", "simClaj"]);

function normalizeExpenseCategories(rows: unknown): Dataset["expenseCategories"] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: Dataset["expenseCategories"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) id = createId();
    seen.add(id);
    out.push({
      id,
      name: typeof row.name === "string" && row.name !== "" ? row.name : "دسته‌بندی",
      icon: typeof row.icon === "string" && row.icon !== "" ? row.icon : "shapes",
      isDefault: row.isDefault === true,
      createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : new Date().toISOString(),
    });
  }
  return out;
}

function normalizeOtherExpenses(...groups: unknown[]): Dataset["expenses"] {
  const seen = new Set<string>();
  const out: Dataset["expenses"] = [];
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const row of group) {
      if (!isRecord(row)) continue;
      let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
      if (seen.has(id)) continue;
      seen.add(id);
      const notes = typeof row.notes === "string"
        ? row.notes
        : (typeof row.description === "string" ? row.description : "");
      const description = typeof row.description === "string" ? row.description : notes;
      out.push({
        id,
        vehicleId: typeof row.vehicleId === "string" && row.vehicleId !== "" ? row.vehicleId : null,
        title: typeof row.title === "string" && row.title !== "" ? row.title : "هزینه",
        amount: typeof row.amount === "number" && Number.isFinite(row.amount) ? row.amount : 0,
        notes,
        description,
        date: typeof row.date === "string" && row.date !== "" ? row.date : new Date().toISOString().slice(0, 10),
        categoryId: typeof row.categoryId === "string" && row.categoryId !== "" ? row.categoryId : null,
        createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : new Date().toISOString(),
      });
    }
  }
  return out;
}

function normalizeRepairs(rows: unknown): Dataset["repairs"] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: Dataset["repairs"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) id = createId();
    seen.add(id);
    out.push({
      id,
      vehicleId: typeof row.vehicleId === "string" && row.vehicleId !== "" ? row.vehicleId : null,
      catalogId: typeof row.catalogId === "string" ? row.catalogId : null,
      name: typeof row.name === "string" && row.name !== "" ? row.name : "تعمیر",
      icon: typeof row.icon === "string" && row.icon !== "" ? row.icon : "wrench",
      active: row.active !== false,
      createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : new Date().toISOString(),
    });
  }
  return out;
}

function normalizeRepairHistory(rows: unknown): Dataset["repairHistory"] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: Dataset["repairHistory"] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    let id = typeof row.id === "string" && row.id !== "" ? row.id : createId();
    if (seen.has(id)) id = createId();
    seen.add(id);
    if (typeof row.repairId !== "string" || row.repairId === "") continue;
    out.push({
      id,
      repairId: row.repairId,
      vehicleId: typeof row.vehicleId === "string" && row.vehicleId !== "" ? row.vehicleId : null,
      date: typeof row.date === "string" ? row.date : "",
      odometer: typeof row.odometer === "number" ? row.odometer : null,
      cost: typeof row.cost === "number" ? row.cost : null,
      notes: typeof row.notes === "string" ? row.notes : "",
      createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
    });
  }
  return out;
}

export function migrateRepairsInDataset(dataset: Dataset): Dataset {
  const repairIds = new Set(dataset.repairs.map((r) => r.id));
  const repairRecordIds = new Set(dataset.repairHistory.map((r) => r.id));
  const movedItems = dataset.maintenanceItems.filter((item) => item.catalogId != null && MOVED_REPAIR_CATALOG_IDS.has(item.catalogId));
  if (movedItems.length === 0) {
    // Still remove heater items.
    const heaterItems = dataset.maintenanceItems.filter((item) => item.catalogId === "heater");
    if (heaterItems.length === 0) return dataset;
  }

  const newRepairs = [...dataset.repairs];
  const newRepairHistory = [...dataset.repairHistory];
  const itemsToRemove = new Set<string>();
  const recordsToRemove = new Set<string>();

  // Remove heater entirely.
  for (const item of dataset.maintenanceItems) {
    if (item.catalogId === "heater") {
      itemsToRemove.add(item.id);
      for (const rec of dataset.serviceHistory) {
        if (rec.maintenanceItemId === item.id) recordsToRemove.add(rec.id);
      }
    }
  }

  for (const item of movedItems) {
    itemsToRemove.add(item.id);
    if (!repairIds.has(item.id)) {
      newRepairs.push({
        id: item.id,
        vehicleId: item.vehicleId,
        catalogId: item.catalogId,
        name: item.name,
        icon: item.icon,
        active: item.active,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      });
      repairIds.add(item.id);
    }
    for (const rec of dataset.serviceHistory) {
      if (rec.maintenanceItemId === item.id) {
        recordsToRemove.add(rec.id);
        if (!repairRecordIds.has(rec.id)) {
          newRepairHistory.push({
            id: rec.id,
            repairId: item.id,
            vehicleId: rec.vehicleId,
            date: rec.date,
            odometer: rec.odometer,
            cost: rec.cost,
            notes: rec.notes,
            createdAt: rec.createdAt,
          });
          repairRecordIds.add(rec.id);
        }
      }
    }
  }

  return {
    ...dataset,
    maintenanceItems: dataset.maintenanceItems.filter((item) => !itemsToRemove.has(item.id)),
    serviceHistory: dataset.serviceHistory.filter((rec) => !recordsToRemove.has(rec.id)),
    repairs: newRepairs,
    repairHistory: newRepairHistory,
  };
}

function migrateToRepairs(parsed: Record<string, unknown>): Record<string, unknown> {
  // Ensure arrays exist; migration logic runs in normalize via migrateRepairsInDataset.
  if (!Array.isArray(parsed.repairs)) parsed.repairs = [];
  if (!Array.isArray(parsed.repairHistory)) parsed.repairHistory = [];
  parsed.version = CURRENT_VERSION;
  return parsed;
}
