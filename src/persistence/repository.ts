import { CURRENT_VERSION, defaultDataset } from "../domain/defaults";
import { createId } from "../domain/ids";
import { canonicalIconForCatalogId } from "../domain/service-icon";
import type { Dataset, Settings } from "../domain/types";
import { normalizeReminders } from "./reminder-normalize";
import { AuthRequiredError } from "./write-errors";

/**
 * Dataset repository contracts and defensive normalization.
 *
 * Supabase is the ONLY persistence backend for user data (see
 * supabase/repository.ts). Guest sessions use a read-only repository that
 * returns the empty default dataset and rejects every write.
 */

export interface Repository {
  load(): Dataset;
  save(dataset: Dataset): void;
  clear(): void;
  /** Whether this repository may persist writes for the current user. */
  canWrite(): boolean;
  /** Promise for the repository's own initial async load, if any. */
  initialLoad?(): Promise<void>;
  /** Awaits completion of all queued async write operations. */
  flush?(): Promise<void>;
}

/** Read-only repository used for guests: no local storage, no writes. */
export function createReadOnlyRepository(): Repository {
  return {
    load(): Dataset {
      return defaultDataset();
    },
    save(): void {
      throw new AuthRequiredError();
    },
    clear(): void {
      throw new AuthRequiredError();
    },
    canWrite(): boolean {
      return false;
    },
  };
}

/** Async repository interface implemented by the Supabase backend. */
export interface AsyncRepository {
  load(): Promise<Dataset>;
  save(dataset: Dataset): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Adapter that wraps an AsyncRepository to provide the synchronous
 * Repository interface expected by Store.
 *
 * Saves are queued in order; Store.update awaits flush() BEFORE applying the
 * dataset in memory, so a failed backend write never appears as saved.
 */
export class SyncRepositoryAdapter implements Repository {
  private readonly asyncRepo: AsyncRepository;
  private loadDone: Promise<void>;
  private loadError: unknown = null;
  private savePromise: Promise<void> | null = null;
  private clearPromise: Promise<void> | null = null;
  /** Last failed queued write, rethrown by flush() and cleared once read. */
  private writeError: unknown = null;
  private cachedDataset: Dataset;

  constructor(asyncRepo: AsyncRepository) {
    this.asyncRepo = asyncRepo;
    this.cachedDataset = defaultDataset();
    const raw = this.asyncRepo.load().then(
      (dataset) => {
        this.cachedDataset = dataset;
      },
      (error: unknown) => {
        this.loadError = error;
      },
    );
    // Never leave the internal load rejection unhandled; callers observe it
    // through initialLoad().
    this.loadDone = raw;
  }

  /** Resolves once the background load settled; rejects if it failed. */
  initialLoad(): Promise<void> {
    return this.loadDone.then(() => {
      if (this.loadError != null) throw this.loadError;
    });
  }

  canWrite(): boolean {
    return true;
  }

  /** Resolves when every queued save/clear has reached the async backend.
   * Rejects with the backend error when a queued write failed. */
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
    return this.cachedDataset;
  }

  save(dataset: Dataset): void {
    this.cachedDataset = dataset;

    const previousSave = this.savePromise || Promise.resolve();
    this.savePromise = previousSave
      .then(() => this.asyncRepo.save(dataset))
      .then(() => {
        // A later successful write stores the latest dataset, so an older
        // failure no longer describes the stored state.
        this.writeError = null;
        this.savePromise = null;
      })
      .catch((error: unknown) => {
        // Record the failure for flush(); Store reports it and keeps the
        // previous in-memory dataset.
        this.writeError = error;
        this.savePromise = null;
      });
  }

  clear(): void {
    this.cachedDataset = defaultDataset();
    const previousClear = this.clearPromise || Promise.resolve();
    this.clearPromise = previousClear
      .then(() => this.asyncRepo.clear())
      .then(() => {
        this.clearPromise = null;
      })
      .catch((error: unknown) => {
        this.writeError = error;
        this.clearPromise = null;
      });
    if (this.savePromise) {
      this.savePromise = this.savePromise
        .then(() => this.asyncRepo.clear())
        .then(() => {
          this.savePromise = null;
        })
        .catch((error: unknown) => {
          this.writeError = error;
          this.savePromise = null;
        });
    }
  }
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
    const next = { ...row };
    if (next.odometerUpdatedAt === undefined) next.odometerUpdatedAt = null;
    if (typeof next.imageUrl !== "string") next.imageUrl = null;
    return next;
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
