import { CURRENT_VERSION } from "../domain/defaults";
import { migrateRepairsInDataset } from "./repository";
import { isIsoDate } from "../domain/odometer";
import { isValidProductionYear } from "../domain/vehicle";
import type { Dataset, ExpenseCategory } from "../domain/types";

/**
 * JSON backup / restore (§40–§43).
 *
 * Loading from local storage (repository.ts) is deliberately DEFENSIVE:
 * corrupt storage falls back to the default dataset so the app never crashes
 * (decision 13). Import is the opposite — STRICT and fail-closed: an invalid
 * file must never modify current data (§42 "If invalid: do not modify
 * existing data"). Only the current schema version is accepted — no
 * migration paths are maintained — and the object is validated field by
 * field against the current schema. This module is pure (no DOM/browser
 * APIs) so it is fully unit-testable.
 */

export type ImportIssueKind =
  | "notJson"
  | "notObject"
  | "missingField"
  | "wrongType"
  | "invalidValue"
  | "unsupportedVersion"
  | "duplicateId"
  | "duplicateName"
  | "conflictingDuplicate"
  | "unknownReference";

export interface ImportIssue {
  /** JSON path such as `maintenanceItems[0].rule.intervalKm`; "" for root. */
  path: string;
  kind: ImportIssueKind;
}

export type ImportResult =
  | { ok: true; dataset: Dataset }
  | { ok: false; issues: ImportIssue[] };

/** Runtime values of the model's string unions (mirrors of types.ts). */
const FUEL_TYPES = [
  "gasoline",
  "diesel",
  "hybrid",
  "electric",
  "cng",
  "lpg",
  "other",
] as const;
const DISPLAY_MODES = ["auto", "km", "time", "both"] as const;
const TRIGGERS = ["any"] as const;
const THEME_PREFERENCES = ["system", "light", "dark"] as const;
const CALENDAR_PREFERENCES = ["jalali", "gregorian"] as const;
const CURRENCIES = ["IRR", "USD", "EUR"] as const;

const TOP_LEVEL_FIELDS = [
  "exportedAt",
  "vehicles",
  "maintenanceItems",
  "serviceHistory",
  "reminders",
  "settings",
  "tires",
  "tireEvents",
  "tireEventItems",
  "repairs",
  "repairHistory",
] as const;

// Standalone "other" expense collections. A backup may store them under any
// of these keys (or several at once); import merges them all (dedup by id)
// so no record is lost, and export keeps them in sync.
const EXPENSE_ALIAS_KEYS = [
  "expenses",
  "otherExpenses",
  "expenseHistory",
  "otherExpenseHistory",
  "customExpenses",
  "manualExpenses",
] as const;

const TIRE_POSITIONS = ["front_left", "front_right", "rear_left", "rear_right", "spare"] as const;
// sold/scrapped are legacy values from older backups; they normalize to
// "inactive" while the file is assembled.
const TIRE_STATUSES = ["active", "inactive", "sold", "scrapped"] as const;
const ACTIVE_TIRE_STATUSES = ["active", "inactive"] as const;
const TIRE_CONDITIONS = ["new", "used"] as const;
const TIRE_EVENT_TYPES = [
  "purchase_install",
  "rotation",
  "replacement",
  "retire",
  "reactivate",
] as const;

const REMINDER_TYPES = ["date", "mileage", "date_mileage"] as const;
const REPEAT_MODES = ["none", "weekly", "monthly", "yearly", "km"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNonEmptyString = (v: unknown): v is string => isString(v) && v.trim() !== "";

/* --- Export helpers (§41) --- */

/** Stamps `exportedAt` and the current schema version onto a copy. */
export function buildExport(dataset: Dataset, exportedAtIso: string): Dataset {
  return { ...dataset, version: CURRENT_VERSION, exportedAt: exportedAtIso };
}

/** Pretty-printed JSON — the downloadable backup file content. */
export function serializeExport(dataset: Dataset): string {
  return JSON.stringify(dataset, null, 2);
}

/** e.g. backupFilename("2026-09-04") → "car-maintenance-backup-2026-09-04.json". */
export function backupFilename(dateIso: string): string {
  return `car-maintenance-backup-${dateIso}.json`;
}

/* --- Strict import validation (§40 step 1–4, §42, §47) --- */

/**
 * Parses + strictly validates an imported backup file.
 * Returns the validated dataset ONLY when every check passes; any issue
 * returns ok:false and the caller must leave current data untouched.
 */
export function validateImportText(text: string): ImportResult {
  const issues: ImportIssue[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    issues.push({ path: "", kind: "notJson" });
    return { ok: false, issues };
  }

  if (!isRecord(parsed)) {
    issues.push({ path: "", kind: "notObject" });
    return { ok: false, issues };
  }

  // Version gate before anything else (§40 step 3–4): only the current
  // schema version is supported — older versions have no migration path and
  // are rejected exactly like future ones.
  if (!("version" in parsed)) {
    issues.push({ path: "version", kind: "missingField" });
    return { ok: false, issues };
  }
  if (!isNumber(parsed.version)) {
    issues.push({ path: "version", kind: "wrongType" });
    return { ok: false, issues };
  }
  if (!Number.isInteger(parsed.version) || parsed.version < 0) {
    issues.push({ path: "version", kind: "invalidValue" });
    return { ok: false, issues };
  }
  // v14 is the immediately previous schema (pre-expenses); it is migrated to
  // v15 on import, mirroring loadFromString's defensive migration path.
  if (parsed.version !== CURRENT_VERSION && parsed.version !== CURRENT_VERSION - 1) {
    issues.push({ path: "version", kind: "unsupportedVersion" });
    return { ok: false, issues };
  }

  const raw: Record<string, unknown> = parsed;

  // Required top-level fields (§42: missing fields / wrong types are fatal).
  for (const field of TOP_LEVEL_FIELDS) {
    if (!(field in raw)) {
      issues.push({ path: field, kind: "missingField" });
    }
  }
  // v15 adds standalone expense categories; v14 backups predate them and stay
  // valid without the field.
  if (parsed.version === CURRENT_VERSION && !("expenseCategories" in raw)) {
    issues.push({ path: "expenseCategories", kind: "missingField" });
  }
  if (issues.length > 0) return { ok: false, issues };

  validateExportedAt(raw.exportedAt, issues);

  const vehicleIds = new Set<string>();
  validateVehicles(raw.vehicles, vehicleIds, issues);

  const itemIds = new Set<string>();
  validateMaintenanceItems(raw.maintenanceItems, vehicleIds, itemIds, issues);

  validateServiceHistory(raw.serviceHistory, vehicleIds, itemIds, issues);
  validateSettings(raw.settings, vehicleIds, issues);

  // Tires are validated before reminders so every reminder.tireId can be
  // checked against the tire ids present in the SAME file.
  const tireIds = new Set<string>();
  validateTires(raw.tires, vehicleIds, tireIds, issues);
  validateReminders(raw.reminders, vehicleIds, itemIds, tireIds, issues);
  const tireEventIds = new Set<string>();
  validateTireEvents(raw.tireEvents, vehicleIds, tireEventIds, issues);
  validateTireEventItems(raw.tireEventItems, tireIds, tireEventIds, issues);

  const repairIds = new Set<string>();
  validateRepairs(raw.repairs, vehicleIds, repairIds, issues);
  validateRepairHistory(raw.repairHistory, vehicleIds, repairIds, issues);

  const expenseCategoryIds = new Set<string>();
  const validatedExpenseCategories: ExpenseCategory[] = [];
  if ("expenseCategories" in raw) {
    validateExpenseCategories(
      raw.expenseCategories,
      expenseCategoryIds,
      validatedExpenseCategories,
      issues,
    );
  }

  // Compare expense ids across ALL alias keys: an identical duplicate is
  // accepted and merged once, a conflicting duplicate rejects the import.
  const expensesById = new Map<string, { row: Record<string, unknown>; path: string }>();
  for (const key of EXPENSE_ALIAS_KEYS) {
    if (key in raw) {
      const seenIds = new Set<string>();
      validateExpenses(
        raw[key],
        vehicleIds,
        expenseCategoryIds,
        seenIds,
        issues,
        key,
        expensesById,
      );
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  return { ok: true, dataset: assembleDataset(raw, validatedExpenseCategories) };
}

/* --- Individual schema sections --- */

function validateExportedAt(value: unknown, issues: ImportIssue[]): void {
  if (value === null) return;
  if (!isString(value)) {
    issues.push({ path: "exportedAt", kind: "wrongType" });
  } else if (Number.isNaN(Date.parse(value))) {
    issues.push({ path: "exportedAt", kind: "invalidValue" });
  }
}

function validateVehicles(
  raw: unknown,
  seenIds: Set<string>,
  issues: ImportIssue[],
): void {
  forEachRow(raw, "vehicles", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "name", `${path}.name`, { type: "string", nonEmpty: true });
    checkField(issues, row, "make", `${path}.make`, { type: "string" });
    checkField(issues, row, "model", `${path}.model`, { type: "string" });
    // Production year accepts Solar Hijri (1300–1500) OR Gregorian (1900–2100).
    checkField(issues, row, "year", `${path}.year`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && isValidProductionYear(v),
    );
    checkField(issues, row, "fuelType", `${path}.fuelType`, { type: "string", allowNull: true }, (v) =>
      (FUEL_TYPES as readonly string[]).includes(v),
    );
    checkField(
      issues,
      row,
      "averageAnnualDistance",
      `${path}.averageAnnualDistance`,
      { type: "number", allowNull: true },
      (v) => v >= 0,
    );
    checkField(
      issues,
      row,
      "currentOdometer",
      `${path}.currentOdometer`,
      { type: "number", allowNull: true },
      (v) => Number.isInteger(v) && v >= 0,
    );
    checkField(
      issues,
      row,
      "odometerUpdatedAt",
      `${path}.odometerUpdatedAt`,
      { type: "string", allowNull: true },
      (v) => Number.isFinite(Date.parse(v)),
    );
    if ("imageUrl" in row) {
      checkField(issues, row, "imageUrl", `${path}.imageUrl`, { type: "string", allowNull: true });
    }
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true });
  });
}

function validateMaintenanceItems(
  raw: unknown,
  vehicleIds: Set<string>,
  seenIds: Set<string>,
  issues: ImportIssue[],
): void {
  forEachRow(raw, "maintenanceItems", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkVehicleField(row, path, vehicleIds, issues);
    checkField(issues, row, "catalogId", `${path}.catalogId`, { type: "string", allowNull: true });
    checkField(issues, row, "name", `${path}.name`, { type: "string", nonEmpty: true });
    checkField(issues, row, "category", `${path}.category`, { type: "string", nonEmpty: true });
    checkField(issues, row, "icon", `${path}.icon`, { type: "string", nonEmpty: true });
    checkField(issues, row, "active", `${path}.active`, { type: "boolean" });
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true });

    // rule (object) + its criteria
    if (!("rule" in row)) {
      issues.push({ path: `${path}.rule`, kind: "missingField" });
      return;
    }
    if (!isRecord(row.rule)) {
      issues.push({ path: `${path}.rule`, kind: "wrongType" });
      return;
    }
    const rule = row.rule;
    const rulePath = `${path}.rule`;
    checkField(issues, rule, "intervalKm", `${rulePath}.intervalKm`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v > 0,
    );
    checkField(issues, rule, "intervalMonths", `${rulePath}.intervalMonths`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v > 0,
    );
    checkField(issues, rule, "trigger", `${rulePath}.trigger`, { type: "string", nonEmpty: true }, (v) =>
      (TRIGGERS as readonly string[]).includes(v),
    );
    checkField(issues, rule, "displayMode", `${rulePath}.displayMode`, { type: "string", nonEmpty: true }, (v) =>
      (DISPLAY_MODES as readonly string[]).includes(v),
    );
    // A rule must actually track something (§16/§37) — the UI enforces this
    // at creation, so an imported item with no criterion is malformed.
    if (rule.intervalKm == null && rule.intervalMonths == null) {
      issues.push({ path: rulePath, kind: "invalidValue" });
    }
  });
}

function validateServiceHistory(
  raw: unknown,
  vehicleIds: Set<string>,
  itemIds: Set<string>,
  issues: ImportIssue[],
): void {
  const seenIds = new Set<string>();
  forEachRow(raw, "serviceHistory", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkItemReference(row, path, itemIds, issues);
    checkVehicleField(row, path, vehicleIds, issues);
    checkField(issues, row, "date", `${path}.date`, { type: "string", nonEmpty: true }, (v) =>
      isIsoDate(v),
    );
    checkField(issues, row, "odometer", `${path}.odometer`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v >= 0,
    );
    checkField(issues, row, "notes", `${path}.notes`, { type: "string" });
    checkField(issues, row, "cost", `${path}.cost`, { type: "number", allowNull: true }, (v) => v >= 0);
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
  });
}

function validateReminders(
  raw: unknown,
  vehicleIds: Set<string>,
  itemIds: Set<string>,
  tireIds: Set<string>,
  issues: ImportIssue[],
): void {
  const seenIds = new Set<string>();
  forEachRow(raw, "reminders", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "vehicleId", `${path}.vehicleId`, { type: "string", nonEmpty: true }, (v) =>
      vehicleIds.has(v),
    );
    checkField(issues, row, "title", `${path}.title`, { type: "string", nonEmpty: true });
    checkField(issues, row, "description", `${path}.description`, { type: "string" });
    checkField(issues, row, "serviceId", `${path}.serviceId`, { type: "string", allowNull: true }, (v) =>
      itemIds.has(v),
    );
    checkField(issues, row, "syncWithService", `${path}.syncWithService`, { type: "boolean" });
    if ("tireId" in row && row.tireId != null) {
      checkField(issues, row, "tireId", `${path}.tireId`, { type: "string", allowNull: true });
      if (isString(row.tireId) && (row.tireId === "" || !tireIds.has(row.tireId))) {
        issues.push({ path: `${path}.tireId`, kind: "unknownReference" });
      }
    }
    checkField(issues, row, "type", `${path}.type`, { type: "string", nonEmpty: true }, (v) =>
      (REMINDER_TYPES as readonly string[]).includes(v),
    );
    checkField(issues, row, "dueDate", `${path}.dueDate`, { type: "string", allowNull: true }, (v) =>
      isIsoDate(v),
    );
    checkField(issues, row, "dueMileage", `${path}.dueMileage`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v >= 0,
    );
    // notificationOffsets: array of {days?, km?} objects (at least one unit).
    if (!Array.isArray(row.notificationOffsets)) {
      issues.push({ path: `${path}.notificationOffsets`, kind: "wrongType" });
    } else {
      row.notificationOffsets.forEach((offset, index) => {
        const offsetPath = `${path}.notificationOffsets[${index}]`;
        if (!isRecord(offset)) {
          issues.push({ path: offsetPath, kind: "wrongType" });
          return;
        }
        const hasDays = typeof offset.days === "number" && Number.isInteger(offset.days) && offset.days >= 0;
        const hasKm = typeof offset.km === "number" && Number.isInteger(offset.km) && offset.km >= 0;
        if (!hasDays && !hasKm) {
          issues.push({ path: offsetPath, kind: "invalidValue" });
        }
      });
    }
    checkField(issues, row, "repeat", `${path}.repeat`, { type: "string", nonEmpty: true }, (v) =>
      (REPEAT_MODES as readonly string[]).includes(v),
    );
    checkField(issues, row, "repeatWeekday", `${path}.repeatWeekday`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v >= 0 && v <= 6,
    );
    checkField(issues, row, "repeatEveryKm", `${path}.repeatEveryKm`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v > 0,
    );
    checkField(issues, row, "enabled", `${path}.enabled`, { type: "boolean" });
    checkField(issues, row, "lastCompletedDate", `${path}.lastCompletedDate`, { type: "string", allowNull: true }, (v) =>
      isIsoDate(v),
    );
    checkField(issues, row, "lastCompletedMileage", `${path}.lastCompletedMileage`, { type: "number", allowNull: true }, (v) =>
      Number.isInteger(v) && v >= 0,
    );
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true });

    // Type/condition coherence: a reminder must carry the data its type needs.
    // General reminders (no serviceId) may omit dueDate even when type watches date.
    if (row.type === "date" || row.type === "date_mileage") {
      if (row.dueDate == null && row.serviceId != null) {
        issues.push({ path: `${path}.dueDate`, kind: "invalidValue" });
      }
    }
    if (row.type === "mileage" || row.type === "date_mileage") {
      if (row.dueMileage == null) issues.push({ path: `${path}.dueMileage`, kind: "invalidValue" });
    }
  });
}

function validateSettings(
  raw: unknown,
  vehicleIds: Set<string>,
  issues: ImportIssue[],
): void {
  if (!isRecord(raw)) {
    issues.push({ path: "settings", kind: "wrongType" });
    return;
  }
  if (!("statusThresholds" in raw)) {
    issues.push({ path: "settings.statusThresholds", kind: "missingField" });
    return;
  }
  if (!isRecord(raw.statusThresholds)) {
    issues.push({ path: "settings.statusThresholds", kind: "wrongType" });
    return;
  }
  const thresholds = raw.statusThresholds;
  checkField(issues, thresholds, "dueSoonPercent", "settings.statusThresholds.dueSoonPercent", { type: "number" }, (v) =>
    v >= 0 && v <= 100,
  );
  checkField(issues, thresholds, "duePercent", "settings.statusThresholds.duePercent", { type: "number" }, (v) =>
    v >= 0 && v <= 100,
  );
  checkField(issues, raw, "theme", "settings.theme", { type: "string", nonEmpty: true }, (v) =>
    (THEME_PREFERENCES as readonly string[]).includes(v),
  );
  checkField(issues, raw, "calendar", "settings.calendar", { type: "string", nonEmpty: true }, (v) =>
    (CALENDAR_PREFERENCES as readonly string[]).includes(v),
  );
  checkField(issues, raw, "currency", "settings.currency", { type: "string", nonEmpty: true }, (v) =>
    (CURRENCIES as readonly string[]).includes(v),
  );
  checkField(issues, raw, "defaultVehicleId", "settings.defaultVehicleId", { type: "string", allowNull: true }, (v) =>
    v !== "" && vehicleIds.has(v),
  );
  if (
    isNumber(thresholds.dueSoonPercent) &&
    isNumber(thresholds.duePercent) &&
    thresholds.duePercent > thresholds.dueSoonPercent
  ) {
    issues.push({ path: "settings.statusThresholds", kind: "invalidValue" });
  }
}

/* --- Small shared checks --- */

type FieldType = "string" | "number" | "boolean" | "object";

interface FieldOptions<T extends FieldType> {
  type: T;
  /** null is allowed (e.g. vehicle absent, optional odometer). */
  allowNull?: boolean;
  /** Strings must not be blank. */
  nonEmpty?: boolean;
}

type FieldValue<T extends FieldType> = T extends "string"
  ? string
  : T extends "number"
    ? number
    : T extends "boolean"
      ? boolean
      : Record<string, unknown>;

/** Presence + type (+ value-range) check for one object field. */
function checkField<T extends FieldType>(
  issues: ImportIssue[],
  obj: Record<string, unknown>,
  field: string,
  path: string,
  opts: FieldOptions<T>,
  valueCheck?: (value: FieldValue<T>) => boolean,
): void {
  if (!(field in obj)) {
    issues.push({ path, kind: "missingField" });
    return;
  }
  const value = obj[field];
  if (value === null) {
    if (!opts.allowNull) issues.push({ path, kind: "wrongType" });
    return;
  }
  const typeMatches =
    opts.type === "string"
      ? isString(value)
      : opts.type === "number"
        ? isNumber(value)
        : opts.type === "boolean"
          ? typeof value === "boolean"
          : isRecord(value);
  if (!typeMatches) {
    issues.push({ path, kind: "wrongType" });
    return;
  }
  if (opts.type === "string" && opts.nonEmpty && (value as string).trim() === "") {
    issues.push({ path, kind: "invalidValue" });
    return;
  }
  if (valueCheck && !valueCheck(value as FieldValue<T>)) {
    issues.push({ path, kind: "invalidValue" });
  }
}

/** Walks a top-level array field; each element must be an object. */
function forEachRow(
  raw: unknown,
  field: string,
  issues: ImportIssue[],
  visit: (row: Record<string, unknown>, path: string) => void,
): void {
  if (!Array.isArray(raw)) {
    issues.push({ path: field, kind: "wrongType" });
    return;
  }
  raw.forEach((element, index) => {
    const path = `${field}[${index}]`;
    if (!isRecord(element)) {
      issues.push({ path, kind: "wrongType" });
      return;
    }
    visit(element, path);
  });
}

/** Row id: required non-empty string, unique within its collection (§47). */
function checkId(
  row: Record<string, unknown>,
  path: string,
  seenIds: Set<string>,
  issues: ImportIssue[],
): void {
  const value = row.id;
  if (!isNonEmptyString(value)) {
    issues.push({ path: `${path}.id`, kind: value == null ? "missingField" : "invalidValue" });
    return;
  }
  if (seenIds.has(value)) {
    issues.push({ path: `${path}.id`, kind: "duplicateId" });
    return;
  }
  seenIds.add(value);
}

/** service rows must reference an item that exists in the file. */
function checkItemReference(
  row: Record<string, unknown>,
  path: string,
  itemIds: Set<string>,
  issues: ImportIssue[],
): void {
  const value = row.maintenanceItemId;
  if (isNonEmptyString(value) && !itemIds.has(value)) {
    issues.push({ path: `${path}.maintenanceItemId`, kind: "unknownReference" });
  }
}

/** items/records: `vehicleId` must exist (or be null = unassigned). */
function checkVehicleField(
  row: Record<string, unknown>,
  path: string,
  vehicleIds: Set<string>,
  issues: ImportIssue[],
): void {
  const value = row.vehicleId;
  if (value === null || value === undefined) return;
  if (!isString(value)) {
    issues.push({ path: `${path}.vehicleId`, kind: "wrongType" });
    return;
  }
  if (value === "" || !vehicleIds.has(value)) {
    issues.push({ path: `${path}.vehicleId`, kind: "unknownReference" });
  }
}

/** Builds the typed dataset. Only called when validation passed. */
function assembleDataset(
  raw: Record<string, unknown>,
  expenseCategories: ExpenseCategory[],
): Dataset {
  const mergedExpenses = mergeExpenseAliases(raw);
  const dataset: Dataset = {
    version: CURRENT_VERSION,
    exportedAt: raw.exportedAt as string | null,
    vehicles: raw.vehicles as Dataset["vehicles"],
    maintenanceItems: raw.maintenanceItems as Dataset["maintenanceItems"],
    serviceHistory: raw.serviceHistory as Dataset["serviceHistory"],
    reminders: raw.reminders as Dataset["reminders"],
    settings: raw.settings as Dataset["settings"],
    tires: (raw.tires as Dataset["tires"]).map((tire) => ({
      ...tire,
      status: tire.status === "active" ? "active" : "inactive",
      condition: tire.condition === "used" ? "used" : "new",
      previousKilometers:
        tire.condition === "used" && isNumber(tire.previousKilometers)
          ? tire.previousKilometers
          : null,
    })),
    tireEvents: raw.tireEvents as Dataset["tireEvents"],
    repairs: raw.repairs as Dataset["repairs"],
    repairHistory: raw.repairHistory as Dataset["repairHistory"],
    expenses: mergedExpenses,
    otherExpenses: mergedExpenses,
    expenseHistory: mergedExpenses,
    otherExpenseHistory: mergedExpenses,
    customExpenses: mergedExpenses,
    manualExpenses: mergedExpenses,
    expenseCategories: expenseCategories.map((category) => ({ ...category })),
    tireEventItems: (raw.tireEventItems as Dataset["tireEventItems"]).map((item) => ({
      ...item,
      newStatus:
        item.newStatus == null
          ? null
          : (ACTIVE_TIRE_STATUSES as readonly string[]).includes(item.newStatus)
            ? item.newStatus
            : "inactive",
    })),
  };
  return migrateRepairsInDataset(dataset);
}

/** Merges all expense alias collections, deduping by id (first wins), so an
 *  import never drops records stored under a non-canonical key. */
function mergeExpenseAliases(raw: Record<string, unknown>): Dataset["expenses"] {
  const seen = new Set<string>();
  const out: Dataset["expenses"] = [];
  for (const key of EXPENSE_ALIAS_KEYS) {
    const list = raw[key];
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!isRecord(row)) continue;
      const id = typeof row.id === "string" ? row.id : "";
      if (id !== "" && seen.has(id)) continue;
      if (id !== "") seen.add(id);
      out.push(row as unknown as Dataset["expenses"][number]);
    }
  }
  return out;
}

function validateTires(
  raw: unknown,
  vehicleIds: Set<string>,
  seenIds: Set<string>,
  issues: ImportIssue[],
): void {
  forEachRow(raw, "tires", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "vehicleId", `${path}.vehicleId`, { type: "string", nonEmpty: true }, (v) =>
      vehicleIds.has(v),
    );
    checkField(issues, row, "brand", `${path}.brand`, { type: "string", nonEmpty: true });
    checkField(issues, row, "model", `${path}.model`, { type: "string", allowNull: true });
    checkField(issues, row, "dotCode", `${path}.dotCode`, { type: "string", allowNull: true }, (v) =>
      /^\d{4}$/.test(v),
    );
    checkField(issues, row, "installationDate", `${path}.installationDate`, {
      type: "string",
      nonEmpty: true,
    }, (v) => isIsoDate(v));
    checkField(issues, row, "installationOdometer", `${path}.installationOdometer`, {
      type: "number",
    }, (v) => Number.isInteger(v) && v >= 0);
    checkField(issues, row, "purchasePrice", `${path}.purchasePrice`, {
      type: "number",
      allowNull: true,
    }, (v) => v >= 0);
    checkField(issues, row, "currentPosition", `${path}.currentPosition`, {
      type: "string",
      nonEmpty: true,
    }, (v) => (TIRE_POSITIONS as readonly string[]).includes(v));
    checkField(issues, row, "status", `${path}.status`, { type: "string", nonEmpty: true }, (v) =>
      (TIRE_STATUSES as readonly string[]).includes(v),
    );
    if (row.condition !== undefined) {
      checkField(issues, row, "condition", `${path}.condition`, { type: "string" }, (v) =>
        (TIRE_CONDITIONS as readonly string[]).includes(v),
      );
    }
    if (row.previousKilometers !== undefined) {
      checkField(
        issues,
        row,
        "previousKilometers",
        `${path}.previousKilometers`,
        { type: "number", allowNull: true },
        (v) => Number.isInteger(v) && v >= 0,
      );
    }
    checkField(issues, row, "notes", `${path}.notes`, { type: "string" });
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true });
  });
}

function validateTireEvents(
  raw: unknown,
  vehicleIds: Set<string>,
  seenIds: Set<string>,
  issues: ImportIssue[],
): void {
  forEachRow(raw, "tireEvents", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "vehicleId", `${path}.vehicleId`, { type: "string", nonEmpty: true }, (v) =>
      vehicleIds.has(v),
    );
    checkField(issues, row, "eventType", `${path}.eventType`, { type: "string", nonEmpty: true }, (v) =>
      (TIRE_EVENT_TYPES as readonly string[]).includes(v),
    );
    checkField(issues, row, "eventDate", `${path}.eventDate`, { type: "string", nonEmpty: true }, (v) =>
      isIsoDate(v),
    );
    checkField(issues, row, "odometerAtEvent", `${path}.odometerAtEvent`, { type: "number" }, (v) =>
      Number.isInteger(v) && v >= 0,
    );
    checkField(issues, row, "notes", `${path}.notes`, { type: "string" });
    checkField(issues, row, "totalCost", `${path}.totalCost`, { type: "number", allowNull: true }, (v) =>
      v >= 0,
    );
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
  });
}

function validateTireEventItems(
  raw: unknown,
  tireIds: Set<string>,
  eventIds: Set<string>,
  issues: ImportIssue[],
): void {
  const seenIds = new Set<string>();
  forEachRow(raw, "tireEventItems", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "tireEventId", `${path}.tireEventId`, { type: "string", nonEmpty: true }, (v) =>
      eventIds.has(v),
    );
    checkField(issues, row, "tireId", `${path}.tireId`, { type: "string", nonEmpty: true }, (v) =>
      tireIds.has(v),
    );
    checkField(issues, row, "fromPosition", `${path}.fromPosition`, { type: "string", allowNull: true }, (v) =>
      (TIRE_POSITIONS as readonly string[]).includes(v),
    );
    checkField(issues, row, "toPosition", `${path}.toPosition`, { type: "string", allowNull: true }, (v) =>
      (TIRE_POSITIONS as readonly string[]).includes(v),
    );
    checkField(issues, row, "newTireId", `${path}.newTireId`, { type: "string", allowNull: true }, (v) =>
      tireIds.has(v),
    );
    checkField(issues, row, "newStatus", `${path}.newStatus`, { type: "string", allowNull: true }, (v) =>
      (TIRE_STATUSES as readonly string[]).includes(v),
    );
    checkField(issues, row, "individualCost", `${path}.individualCost`, {
      type: "number",
      allowNull: true,
    }, (v) => v >= 0);
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
  });
}

function validateRepairs(
  raw: unknown,
  vehicleIds: Set<string>,
  seenIds: Set<string>,
  issues: ImportIssue[],
): void {
  forEachRow(raw, "repairs", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkVehicleField(row, path, vehicleIds, issues);
    checkField(issues, row, "catalogId", `${path}.catalogId`, { type: "string", allowNull: true });
    checkField(issues, row, "name", `${path}.name`, { type: "string", nonEmpty: true });
    checkField(issues, row, "icon", `${path}.icon`, { type: "string", nonEmpty: true });
    checkField(issues, row, "active", `${path}.active`, { type: "boolean" });
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true });
  });
}

function validateExpenseCategories(
  raw: unknown,
  seenIds: Set<string>,
  categories: ExpenseCategory[],
  issues: ImportIssue[],
): void {
  const seenNames = new Set<string>();
  forEachRow(raw, "expenseCategories", issues, (row, path) => {
    const issuesBefore = issues.length;
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "name", `${path}.name`, { type: "string", nonEmpty: true });
    if (isNonEmptyString(row.name)) {
      if (seenNames.has(row.name)) {
        issues.push({ path: `${path}.name`, kind: "duplicateName" });
      } else {
        seenNames.add(row.name);
      }
    }
    checkField(issues, row, "isDefault", `${path}.isDefault`, { type: "boolean" });
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true }, (v) =>
      Number.isFinite(Date.parse(v)),
    );
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true }, (v) =>
      Number.isFinite(Date.parse(v)),
    );
    if (issues.length === issuesBefore) {
      categories.push({
        id: row.id as string,
        name: row.name as string,
        isDefault: row.isDefault as boolean,
        createdAt: row.createdAt as string,
        updatedAt: row.updatedAt as string,
      });
    }
  });
}

function validateExpenses(
  raw: unknown,
  vehicleIds: Set<string>,
  categoryIds: Set<string>,
  seenIds: Set<string>,
  issues: ImportIssue[],
  field: string = "expenses",
  expensesById: Map<string, { row: Record<string, unknown>; path: string }> = new Map(),
): void {
  forEachRow(raw, field, issues, (row, path) => {
    const id = typeof row.id === "string" && row.id !== "" ? row.id : null;
    const duplicateInAlias = id != null && seenIds.has(id);
    checkId(row, path, seenIds, issues);
    checkVehicleField(row, path, vehicleIds, issues);
    checkField(issues, row, "title", `${path}.title`, { type: "string", nonEmpty: true });
    checkField(issues, row, "amount", `${path}.amount`, { type: "number" }, (v) => v >= 0);
    checkField(issues, row, "notes", `${path}.notes`, { type: "string" });
    if ("description" in row) {
      checkField(issues, row, "description", `${path}.description`, { type: "string" });
    }
    checkField(issues, row, "date", `${path}.date`, { type: "string", nonEmpty: true }, (v) => isIsoDate(v));
    checkCategoryReference(row, path, categoryIds, issues);
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
    checkField(issues, row, "updatedAt", `${path}.updatedAt`, { type: "string", nonEmpty: true });

    if (id != null && !duplicateInAlias) {
      const first = expensesById.get(id);
      if (!first) {
        expensesById.set(id, { row, path });
      } else if (expenseSemanticKey(first.row) !== expenseSemanticKey(row)) {
        issues.push({ path: `${path}.id`, kind: "conflictingDuplicate" });
      }
    }
  });
}

/** Meaningful fields compared for an expense id repeated across aliases. */
function expenseSemanticKey(row: Record<string, unknown>): string {
  const normalize = (value: unknown): unknown => (value === undefined ? null : value);
  return JSON.stringify({
    vehicleId: normalize(row.vehicleId),
    title: normalize(row.title),
    amount: normalize(row.amount),
    notes: normalize(row.notes),
    description: row.description === undefined ? "" : normalize(row.description),
    date: normalize(row.date),
    categoryId: normalize(row.categoryId),
    createdAt: normalize(row.createdAt),
    updatedAt: normalize(row.updatedAt),
  });
}

/** expense.categoryId must be null/absent or an id from the same backup. */
function checkCategoryReference(
  row: Record<string, unknown>,
  path: string,
  categoryIds: Set<string>,
  issues: ImportIssue[],
): void {
  const value = row.categoryId;
  if (value === null || value === undefined) return;
  if (!isString(value)) {
    issues.push({ path: `${path}.categoryId`, kind: "wrongType" });
    return;
  }
  if (value === "" || !categoryIds.has(value)) {
    issues.push({ path: `${path}.categoryId`, kind: "unknownReference" });
  }
}

function validateRepairHistory(
  raw: unknown,
  vehicleIds: Set<string>,
  repairIds: Set<string>,
  issues: ImportIssue[],
): void {
  const seenIds = new Set<string>();
  forEachRow(raw, "repairHistory", issues, (row, path) => {
    checkId(row, path, seenIds, issues);
    checkField(issues, row, "repairId", `${path}.repairId`, { type: "string", nonEmpty: true }, (v) =>
      repairIds.has(v),
    );
    checkVehicleField(row, path, vehicleIds, issues);
    checkField(issues, row, "date", `${path}.date`, { type: "string", nonEmpty: true }, (v) => isIsoDate(v));
    checkField(issues, row, "odometer", `${path}.odometer`, { type: "number", allowNull: true }, (v) => Number.isInteger(v) && v >= 0);
    checkField(issues, row, "cost", `${path}.cost`, { type: "number", allowNull: true }, (v) => v >= 0);
    checkField(issues, row, "notes", `${path}.notes`, { type: "string" });
    checkField(issues, row, "createdAt", `${path}.createdAt`, { type: "string", nonEmpty: true });
  });
}
