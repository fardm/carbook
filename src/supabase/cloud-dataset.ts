import type { Dataset } from "../domain/types";
import { defaultDataset, CURRENT_VERSION } from "../domain/defaults";
import { canonicalIconForCatalogId } from "../domain/service-icon";
import { normalizeReminders } from "../persistence/reminder-normalize";
import { migrateRepairsInDataset } from "../persistence/repository";
import type {
  MaintenanceItem,
  MaintenanceRule,
  NotificationOffset,
  Reminder,
  ServiceRecord,
  Settings,
  Vehicle,
  Repair,
  RepairRecord,
  OtherExpense,
  ExpenseCategory,
} from "../domain/types";

/**
 * Cloud dataset mapping — the ONLY translation between the app's Dataset
 * envelope and per-user Supabase rows.
 *
 * The schema mirrors the ACTUAL data model — no parallel or simplified
 * variant: every entity keeps its client-generated id (a string, stored in a
 * uuid-typed column; guest ids that are not uuid-shaped are deterministically
 * converted, see toUuid), every field maps 1:1, and relations keep the same
 * semantics (vehicleId nullable = unassigned).
 */

export interface AuthIdentity {
  userId: string;
}

/* ------------------------------------------------------------------ */
/* Column names (must match supabase/schema.sql)                       */
/* ------------------------------------------------------------------ */

export const CLOUD_TABLES = {
  vehicles: "vehicles",
  maintenanceItems: "maintenance_items",
  serviceHistory: "service_history",
  reminders: "reminders",
  settings: "app_settings",
  tires: "tires",
  tireEvents: "tire_events",
  tireEventItems: "tire_event_items",
  repairs: "repairs",
  repairHistory: "repair_history",
  expenses: "expenses",
  expenseCategories: "expense_categories",
} as const;

/* ------------------------------------------------------------------ */
/* Deterministic uuid for client-generated ids                         */
/* ------------------------------------------------------------------ */

/**
 * New rows are created with crypto.randomUUID() (the existing createId()),
 * which is already a valid uuid. Data imported from older JSON exports may
 * carry non-uuid ids ("id-…"), so any non-uuid id is mapped deterministically
 * to a uuid (v5-style via two MD-free hashing passes with crypto.getRandomValues
 * avoided — we use a stable FNV-based scheme so the mapping is pure and
 * idempotent for tests).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stable namespace that separates CarBook ids from other uuid uses. */
const ID_NAMESPACE = "carbook-id-v1";

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** FNV-1a 32-bit → hex, chained with a salt for extra passes. */
function fnv1a(input: string, salt: number): number {
  let hash = 0x811c9dc5 ^ salt;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Converts a client id to the uuid stored in the cloud.
 *
 * A real uuid is passed through unchanged (lowercased): every id the app
 * generates today is already a uuid, and existing cloud rows must keep their
 * id forever.
 *
 * A legacy non-uuid id ("T-0001", "id-…") is hashed into a uuid, salted with
 * the OWNING USER's id. The salt matters: `id` is a primary key shared by all
 * users, so a legacy id must never map to the same uuid for two accounts.
 * Without the salt, every user's first tire ("T-0001") became the same uuid
 * and the second user's save hit the first user's row (RLS error 42501).
 */
export function toUuid(value: string, userId?: string): string {
  if (isUuid(value)) return value.toLowerCase();
  const namespace = userId ? `${ID_NAMESPACE}|user:${userId}` : ID_NAMESPACE;
  const a = fnv1a(namespace + "|" + value, 0x01);
  const b = fnv1a(namespace + "|" + value, 0x02);
  const c = fnv1a(namespace + "|" + value, 0x03);
  const d = fnv1a(namespace + "|" + value, 0x04);
  const hex = a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0") + c.toString(16).padStart(8, "0") + d.toString(16).padStart(8, "0");
  // Version 4 + variant bits so the result is a well-formed uuid.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/* ------------------------------------------------------------------ */
/* Row types (snake_case mirrors of the domain interfaces)             */
/* ------------------------------------------------------------------ */

export interface VehicleRow {
  id: string;
  user_id: string;
  name: string;
  make: string;
  model: string;
  year: number | null;
  fuel_type: string | null;
  average_annual_distance: number | null;
  image_url: string | null;
  current_odometer: number | null;
  odometer_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MaintenanceItemRow {
  id: string;
  user_id: string;
  vehicle_id: string | null;
  catalog_id: string | null;
  name: string;
  category: string;
  icon: string;
  interval_km: number | null;
  interval_months: number | null;
  trigger: string;
  display_mode: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ServiceRecordRow {
  id: string;
  user_id: string;
  maintenance_item_id: string;
  vehicle_id: string | null;
  date: string;
  odometer: number | null;
  notes: string;
  cost: number | null;
  created_at: string;
}

export interface RepairRow {
  id: string;
  user_id: string;
  vehicle_id: string | null;
  catalog_id: string | null;
  name: string;
  icon: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface RepairRecordRow {
  id: string;
  user_id: string;
  repair_id: string;
  vehicle_id: string | null;
  date: string;
  odometer: number | null;
  cost: number | null;
  notes: string;
  created_at: string;
}

export interface OtherExpenseRow {
  id: string;
  user_id: string;
  vehicle_id: string | null;
  title: string;
  amount: number;
  notes: string;
  date: string;
  category_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExpenseCategoryRow {
  id: string;
  user_id: string;
  name: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReminderRow {
  id: string;
  user_id: string;
  vehicle_id: string;
  title: string;
  description: string;
  service_id: string | null;
  tire_id: string | null;
  sync_with_service: boolean;
  type: string;
  due_date: string | null;
  due_mileage: number | null;
  notification_offsets: NotificationOffset[] | null;
  repeat: string;
  repeat_weekday: number | null;
  repeat_every_km: number | null;
  enabled: boolean;
  last_completed_date: string | null;
  last_completed_mileage: number | null;
  created_at: string;
  updated_at: string;
}

export interface TireRow {
  id: string;
  user_id: string;
  vehicle_id: string;
  brand: string;
  model: string | null;
  dot_code: string | null;
  installation_date: string;
  installation_odometer: number;
  purchase_price: number | null;
  expected_lifespan_km: number | null;
  condition: string;
  previous_kilometers: number | null;
  current_position: string;
  status: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface TireEventRow {
  id: string;
  user_id: string;
  vehicle_id: string;
  event_type: string;
  event_date: string;
  odometer_at_event: number;
  notes: string;
  total_cost: number | null;
  created_at: string;
}

export interface TireEventItemRow {
  id: string;
  user_id: string;
  tire_event_id: string;
  tire_id: string;
  from_position: string | null;
  to_position: string | null;
  new_tire_id: string | null;
  new_status: string | null;
  individual_cost: number | null;
  created_at: string;
}

export interface SettingsRow {
  user_id: string;
  due_soon_percent: number;
  due_percent: number;
  theme: string;
  calendar: string;
  currency: string;
  default_vehicle_id: string | null;
  updated_at: string;
}

/* ------------------------------------------------------------------ */
/* Dataset → rows                                                      */
/* ------------------------------------------------------------------ */

export function datasetToVehicleRows(dataset: Dataset, userId: string): VehicleRow[] {
  return dataset.vehicles.map((v) => ({
    id: toUuid(v.id, userId),
    user_id: userId,
    name: v.name,
    make: v.make,
    model: v.model,
    year: v.year,
    fuel_type: v.fuelType,
    average_annual_distance: v.averageAnnualDistance,
    image_url: v.imageUrl ?? null,
    current_odometer: v.currentOdometer,
    odometer_updated_at: v.odometerUpdatedAt,
    created_at: v.createdAt,
    updated_at: v.updatedAt,
  }));
}

export function datasetToItemRows(dataset: Dataset, userId: string): MaintenanceItemRow[] {
  return dataset.maintenanceItems.map((item) => ({
    id: toUuid(item.id, userId),
    user_id: userId,
    vehicle_id: item.vehicleId ? toUuid(item.vehicleId, userId) : null,
    catalog_id: item.catalogId,
    name: item.name,
    category: item.category,
    // Persist the canonical icon for catalog-linked items so cloud rows
    // converge on developer updates; custom items keep the user icon.
    icon: item.catalogId != null ? (canonicalIconForCatalogId(item.catalogId) ?? item.icon) : item.icon,
    interval_km: item.rule.intervalKm,
    interval_months: item.rule.intervalMonths,
    trigger: item.rule.trigger,
    display_mode: item.rule.displayMode,
    active: item.active,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  }));
}

export function datasetToRecordRows(dataset: Dataset, userId: string): ServiceRecordRow[] {
  return dataset.serviceHistory.map((record) => ({
    id: toUuid(record.id, userId),
    user_id: userId,
    maintenance_item_id: toUuid(record.maintenanceItemId, userId),
    vehicle_id: record.vehicleId ? toUuid(record.vehicleId, userId) : null,
    date: record.date,
    odometer: record.odometer,
    notes: record.notes,
    cost: record.cost,
    created_at: record.createdAt,
  }));
}

export function datasetToRepairRows(dataset: Dataset, userId: string): RepairRow[] {
  return dataset.repairs.map((repair) => ({
    id: toUuid(repair.id, userId),
    user_id: userId,
    vehicle_id: repair.vehicleId ? toUuid(repair.vehicleId, userId) : null,
    catalog_id: repair.catalogId,
    name: repair.name,
    icon: repair.icon,
    active: repair.active,
    created_at: repair.createdAt,
    updated_at: repair.updatedAt,
  }));
}

export function datasetToRepairRecordRows(dataset: Dataset, userId: string): RepairRecordRow[] {
  return dataset.repairHistory.map((record) => ({
    id: toUuid(record.id, userId),
    user_id: userId,
    repair_id: toUuid(record.repairId, userId),
    vehicle_id: record.vehicleId ? toUuid(record.vehicleId, userId) : null,
    date: record.date,
    odometer: record.odometer,
    cost: record.cost,
    notes: record.notes,
    created_at: record.createdAt,
  }));
}

export function datasetToReminderRows(dataset: Dataset, userId: string): ReminderRow[] {
  return dataset.reminders.map((reminder) => ({
    id: toUuid(reminder.id, userId),
    user_id: userId,
    vehicle_id: toUuid(reminder.vehicleId, userId),
    title: reminder.title,
    description: reminder.description,
    service_id: reminder.serviceId ? toUuid(reminder.serviceId, userId) : null,
    tire_id: reminder.tireId ? toUuid(reminder.tireId, userId) : null,
    sync_with_service: reminder.syncWithService,
    type: reminder.type,
    due_date: reminder.dueDate,
    due_mileage: reminder.dueMileage,
    notification_offsets: reminder.notificationOffsets,
    repeat: reminder.repeat,
    repeat_weekday: reminder.repeatWeekday,
    repeat_every_km: reminder.repeatEveryKm,
    enabled: reminder.enabled,
    last_completed_date: reminder.lastCompletedDate,
    last_completed_mileage: reminder.lastCompletedMileage,
    created_at: reminder.createdAt,
    updated_at: reminder.updatedAt,
  }));
}

export function datasetToTireRows(dataset: Dataset, userId: string): TireRow[] {
  return dataset.tires.map((tire) => ({
    id: toUuid(tire.id, userId),
    user_id: userId,
    vehicle_id: toUuid(tire.vehicleId, userId),
    brand: tire.brand,
    model: tire.model,
    dot_code: tire.dotCode,
    installation_date: tire.installationDate,
    installation_odometer: tire.installationOdometer,
    purchase_price: tire.purchasePrice,
    expected_lifespan_km: tire.expectedLifespanKm ?? null,
    condition: tire.condition,
    previous_kilometers: tire.previousKilometers,
    current_position: tire.currentPosition,
    status: tire.status,
    notes: tire.notes,
    created_at: tire.createdAt,
    updated_at: tire.updatedAt,
  }));
}

export function datasetToTireEventRows(dataset: Dataset, userId: string): TireEventRow[] {
  return dataset.tireEvents.map((event) => ({
    id: toUuid(event.id, userId),
    user_id: userId,
    vehicle_id: toUuid(event.vehicleId, userId),
    event_type: event.eventType,
    event_date: event.eventDate,
    odometer_at_event: event.odometerAtEvent,
    notes: event.notes,
    total_cost: event.totalCost,
    created_at: event.createdAt,
  }));
}

export function datasetToTireEventItemRows(
  dataset: Dataset,
  userId: string,
): TireEventItemRow[] {
  return dataset.tireEventItems.map((item) => ({
    id: toUuid(item.id, userId),
    user_id: userId,
    tire_event_id: toUuid(item.tireEventId, userId),
    tire_id: toUuid(item.tireId, userId),
    from_position: item.fromPosition,
    to_position: item.toPosition,
    new_tire_id: item.newTireId ? toUuid(item.newTireId, userId) : null,
    new_status: item.newStatus,
    individual_cost: item.individualCost,
    created_at: item.createdAt,
  }));
}

export function datasetToExpenseRows(dataset: Dataset, userId: string): OtherExpenseRow[] {
  // Merge all alias collections, dedupe by id.
  const seen = new Set<string>();
  const rows: OtherExpenseRow[] = [];
  const aliases = [dataset.expenses, dataset.otherExpenses, dataset.expenseHistory, dataset.otherExpenseHistory, dataset.customExpenses, dataset.manualExpenses];
  for (const list of aliases) {
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      rows.push({
        id: toUuid(e.id, userId),
        user_id: userId,
        vehicle_id: e.vehicleId ? toUuid(e.vehicleId, userId) : null,
        title: e.title,
        amount: e.amount,
        notes: e.notes ?? e.description ?? "",
        date: e.date,
        category_id: e.categoryId ? toUuid(e.categoryId, userId) : null,
        created_at: e.createdAt,
        updated_at: e.updatedAt,
      });
    }
  }
  return rows;
}

export function datasetToExpenseCategoryRows(dataset: Dataset, userId: string): ExpenseCategoryRow[] {
  return dataset.expenseCategories.map((category) => ({
    id: toUuid(category.id, userId),
    user_id: userId,
    name: category.name,
    is_default: category.isDefault,
    created_at: category.createdAt,
    updated_at: category.updatedAt,
  }));
}

/* ------------------------------------------------------------------ */
/* Atomic RPC payload                                                  */
/* ------------------------------------------------------------------ */

/** Row payload sent to the `replace_user_dataset` RPC. Rows intentionally
 * omit `user_id`: the database function always uses auth.uid(). */
export interface CloudDatasetPayload {
  vehicles: Array<Omit<VehicleRow, "user_id">>;
  maintenanceItems: Array<Omit<MaintenanceItemRow, "user_id">>;
  serviceHistory: Array<Omit<ServiceRecordRow, "user_id">>;
  tires: Array<Omit<TireRow, "user_id">>;
  tireEvents: Array<Omit<TireEventRow, "user_id">>;
  tireEventItems: Array<Omit<TireEventItemRow, "user_id">>;
  reminders: Array<Omit<ReminderRow, "user_id">>;
  repairs: Array<Omit<RepairRow, "user_id">>;
  repairHistory: Array<Omit<RepairRecordRow, "user_id">>;
  expenseCategories: Array<Omit<ExpenseCategoryRow, "user_id">>;
  expenses: Array<Omit<OtherExpenseRow, "user_id">>;
  settings: Omit<SettingsRow, "user_id">;
}

function stripUserId<T extends { user_id: string }>(rows: T[]): Array<Omit<T, "user_id">> {
  return rows.map((row) => {
    const copy = { ...row } as Record<string, unknown>;
    delete copy.user_id;
    return copy as Omit<T, "user_id">;
  });
}

/** Converts the whole dataset to the RPC payload. Ownership is never sent:
 * the SQL function derives it from auth.uid(). */
export function datasetToCloudPayload(dataset: Dataset, userId: string): CloudDatasetPayload {
  return {
    vehicles: stripUserId(datasetToVehicleRows(dataset, userId)),
    maintenanceItems: stripUserId(datasetToItemRows(dataset, userId)),
    serviceHistory: stripUserId(datasetToRecordRows(dataset, userId)),
    tires: stripUserId(datasetToTireRows(dataset, userId)),
    tireEvents: stripUserId(datasetToTireEventRows(dataset, userId)),
    tireEventItems: stripUserId(datasetToTireEventItemRows(dataset, userId)),
    reminders: stripUserId(datasetToReminderRows(dataset, userId)),
    repairs: stripUserId(datasetToRepairRows(dataset, userId)),
    repairHistory: stripUserId(datasetToRepairRecordRows(dataset, userId)),
    expenseCategories: stripUserId(datasetToExpenseCategoryRows(dataset, userId)),
    expenses: stripUserId(datasetToExpenseRows(dataset, userId)),
    settings: stripUserId([datasetToSettingsRow(dataset, userId)])[0],
  };
}

export function datasetToSettingsRow(dataset: Dataset, userId: string): SettingsRow {
  const thresholds = dataset.settings.statusThresholds;
  return {
    user_id: userId,
    due_soon_percent: thresholds.dueSoonPercent,
    due_percent: thresholds.duePercent,
    theme: dataset.settings.theme,
    calendar: dataset.settings.calendar,
    currency: dataset.settings.currency,
    default_vehicle_id: dataset.settings.defaultVehicleId
      ? toUuid(dataset.settings.defaultVehicleId, userId)
      : null,
    updated_at: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Rows → Dataset                                                      */
/* ------------------------------------------------------------------ */

/** Rows are defensively re-normalized through the same loaders the local
 * persistence uses, so partially-shaped cloud data can never crash the app. */
export function rowsToDataset(
  vehicles: VehicleRow[],
  items: MaintenanceItemRow[],
  records: ServiceRecordRow[],
  reminders: ReminderRow[],
  settings: SettingsRow | null,
  tires: TireRow[] = [],
  tireEvents: TireEventRow[] = [],
  tireEventItems: TireEventItemRow[] = [],
  repairs: RepairRow[] = [],
  repairHistory: RepairRecordRow[] = [],
  expenses: OtherExpenseRow[] = [],
  expenseCategories: ExpenseCategoryRow[] = [],
): Dataset {
  const base: Dataset = {
    version: CURRENT_VERSION,
    exportedAt: null,
    vehicles: vehicles.map(rowToVehicle),
    maintenanceItems: items.map(rowToItem),
    serviceHistory: records.map(rowToRecord),
    reminders: normalizeReminders(reminders.map(rowToReminder)),
    settings: settings ? rowToSettings(settings) : defaultDataset().settings,
    tires: tires.map(rowToTire),
    tireEvents: tireEvents.map(rowToTireEvent),
    tireEventItems: tireEventItems.map(rowToTireEventItem),
    repairs: repairs.map(rowToRepair),
    repairHistory: repairHistory.map(rowToRepairRecord),
    expenses: expenses.map(rowToOtherExpense),
    expenseCategories: expenseCategories.map(rowToExpenseCategory),
    otherExpenses: expenses.map(rowToOtherExpense),
    expenseHistory: expenses.map(rowToOtherExpense),
    otherExpenseHistory: expenses.map(rowToOtherExpense),
    customExpenses: expenses.map(rowToOtherExpense),
    manualExpenses: expenses.map(rowToOtherExpense),
  };
  // Idempotent migration of moved service items into repairs (handles legacy cloud rows).
  return migrateRepairsInDataset(base);
}

function rowToTire(row: TireRow): Dataset["tires"][number] {
  return {
    id: row.id.toLowerCase(),
    vehicleId: row.vehicle_id.toLowerCase(),
    brand: row.brand,
    model: row.model ?? null,
    dotCode: row.dot_code ?? null,
    installationDate: row.installation_date,
    installationOdometer: Number(row.installation_odometer),
    purchasePrice: row.purchase_price != null ? Number(row.purchase_price) : null,
    expectedLifespanKm:
      row.expected_lifespan_km != null ? Number(row.expected_lifespan_km) : null,
    condition: row.condition === "used" ? "used" : "new",
    previousKilometers:
      row.condition === "used" && row.previous_kilometers != null
        ? Number(row.previous_kilometers)
        : null,
    currentPosition: (row.current_position as Dataset["tires"][number]["currentPosition"]) ?? "spare",
    // Legacy cloud rows carry sold/scrapped; both mean "out of the cycle".
    status: row.status === "active" || row.status == null ? "active" : "inactive",
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToTireEvent(row: TireEventRow): Dataset["tireEvents"][number] {
  return {
    id: row.id.toLowerCase(),
    vehicleId: row.vehicle_id.toLowerCase(),
    eventType: (row.event_type as Dataset["tireEvents"][number]["eventType"]) ?? "rotation",
    eventDate: row.event_date,
    odometerAtEvent: Number(row.odometer_at_event),
    notes: row.notes,
    totalCost: row.total_cost != null ? Number(row.total_cost) : null,
    createdAt: row.created_at,
  };
}

function rowToTireEventItem(row: TireEventItemRow): Dataset["tireEventItems"][number] {
  return {
    id: row.id.toLowerCase(),
    tireEventId: row.tire_event_id.toLowerCase(),
    tireId: row.tire_id.toLowerCase(),
    fromPosition: (row.from_position as Dataset["tireEventItems"][number]["fromPosition"]) ?? null,
    toPosition: (row.to_position as Dataset["tireEventItems"][number]["toPosition"]) ?? null,
    newTireId: row.new_tire_id ? row.new_tire_id.toLowerCase() : null,
    newStatus: (row.new_status as Dataset["tireEventItems"][number]["newStatus"]) ?? null,
    individualCost: row.individual_cost != null ? Number(row.individual_cost) : null,
    createdAt: row.created_at,
  };
}

function rowToVehicle(row: VehicleRow): Vehicle {
  return {
    id: row.id.toLowerCase(),
    name: row.name,
    make: row.make,
    model: row.model,
    year: row.year != null ? Number(row.year) : null,
    fuelType: (row.fuel_type as Vehicle["fuelType"]) ?? null,
    averageAnnualDistance: row.average_annual_distance != null ? Number(row.average_annual_distance) : null,
    imageUrl: typeof row.image_url === "string" && row.image_url !== "" ? row.image_url : null,
    currentOdometer: row.current_odometer != null ? Number(row.current_odometer) : null,
    odometerUpdatedAt: row.odometer_updated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToItem(row: MaintenanceItemRow): MaintenanceItem {
  const rule: MaintenanceRule = {
    intervalKm: row.interval_km != null ? Number(row.interval_km) : null,
    intervalMonths: row.interval_months != null ? Number(row.interval_months) : null,
    trigger: (row.trigger as MaintenanceRule["trigger"]) ?? "any",
    displayMode: (row.display_mode as MaintenanceRule["displayMode"]) ?? "auto",
  };
  const catalogId = row.catalog_id ?? null;
  // Catalog-linked items inherit the current canonical icon so a developer
  // icon change propagates to existing cloud users; custom items and unknown
  // catalog ids keep their stored icon. All user facts stay untouched.
  const icon = catalogId != null ? (canonicalIconForCatalogId(catalogId) ?? row.icon) : row.icon;
  return {
    id: row.id.toLowerCase(),
    vehicleId: row.vehicle_id ? row.vehicle_id.toLowerCase() : null,
    catalogId,
    name: row.name,
    category: row.category,
    icon,
    rule,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToRecord(row: ServiceRecordRow): ServiceRecord {
  return {
    id: row.id.toLowerCase(),
    maintenanceItemId: row.maintenance_item_id.toLowerCase(),
    vehicleId: row.vehicle_id ? row.vehicle_id.toLowerCase() : null,
    date: row.date,
    odometer: row.odometer != null ? Number(row.odometer) : null,
    notes: row.notes,
    cost: row.cost != null ? Number(row.cost) : null,
    createdAt: row.created_at,
  };
}

function rowToRepair(row: RepairRow): Repair {
  return {
    id: row.id.toLowerCase(),
    vehicleId: row.vehicle_id ? row.vehicle_id.toLowerCase() : null,
    catalogId: row.catalog_id ?? null,
    name: row.name,
    icon: row.icon,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToRepairRecord(row: RepairRecordRow): RepairRecord {
  return {
    id: row.id.toLowerCase(),
    repairId: row.repair_id.toLowerCase(),
    vehicleId: row.vehicle_id ? row.vehicle_id.toLowerCase() : null,
    date: row.date,
    odometer: row.odometer != null ? Number(row.odometer) : null,
    cost: row.cost != null ? Number(row.cost) : null,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function rowToOtherExpense(row: OtherExpenseRow): OtherExpense {
  const notes = row.notes ?? "";
  return {
    id: row.id.toLowerCase(),
    vehicleId: row.vehicle_id ? row.vehicle_id.toLowerCase() : null,
    title: row.title,
    amount: Number(row.amount),
    notes,
    description: notes,
    date: row.date,
    categoryId: row.category_id ? row.category_id.toLowerCase() : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToExpenseCategory(row: ExpenseCategoryRow): ExpenseCategory {
  return {
    id: row.id.toLowerCase(),
    name: row.name,
    isDefault: row.is_default,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToReminder(row: ReminderRow): Reminder {
  return {
    id: row.id.toLowerCase(),
    vehicleId: row.vehicle_id.toLowerCase(),
    title: row.title,
    description: row.description,
    serviceId: row.service_id ? row.service_id.toLowerCase() : null,
    tireId: row.tire_id ? row.tire_id.toLowerCase() : null,
    syncWithService: row.sync_with_service,
    type: (row.type as Reminder["type"]) ?? "date",
    dueDate: row.due_date ?? null,
    dueMileage: row.due_mileage != null ? Number(row.due_mileage) : null,
    notificationOffsets: Array.isArray(row.notification_offsets)
      ? (row.notification_offsets as NotificationOffset[])
      : [],
    repeat: (row.repeat as Reminder["repeat"]) ?? "none",
    repeatWeekday: row.repeat_weekday != null ? Number(row.repeat_weekday) : null,
    repeatEveryKm: row.repeat_every_km != null ? Number(row.repeat_every_km) : null,
    enabled: row.enabled,
    lastCompletedDate: row.last_completed_date ?? null,
    lastCompletedMileage: row.last_completed_mileage != null ? Number(row.last_completed_mileage) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToSettings(row: SettingsRow): Settings {
  return {
    statusThresholds: {
      dueSoonPercent: row.due_soon_percent != null ? Number(row.due_soon_percent) : 20,
      duePercent: row.due_percent != null ? Number(row.due_percent) : 5,
    },
    theme: row.theme as Settings["theme"],
    calendar: row.calendar as Settings["calendar"],
    currency: row.currency as Settings["currency"],
    defaultVehicleId: row.default_vehicle_id ? row.default_vehicle_id.toLowerCase() : null,
  };
}

/* ------------------------------------------------------------------ */
/* Shared row helpers                                                  */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Migration support: counts + id conversion of a local dataset        */
/* ------------------------------------------------------------------ */

/** Describes a dataset's entity counts (backup preview / diagnostics). */
export interface DatasetCounts {
  vehicles: number;
  items: number;
  services: number;
  reminders: number;
  tires: number;
  tireEvents: number;
  tireEventItems: number;
  repairs: number;
  repairHistory: number;
  expenses: number;
  expenseCategories: number;
}

export function countDataset(dataset: Dataset): DatasetCounts {
  return {
    vehicles: dataset.vehicles.length,
    items: dataset.maintenanceItems.length,
    services: dataset.serviceHistory.length,
    reminders: dataset.reminders.length,
    tires: dataset.tires.length,
    tireEvents: dataset.tireEvents.length,
    tireEventItems: dataset.tireEventItems.length,
    repairs: dataset.repairs.length,
    repairHistory: dataset.repairHistory.length,
    expenses: dataset.expenses.length,
    expenseCategories: dataset.expenseCategories.length,
  };
}

/** True when the guest dataset holds anything the user would notice losing. */
export function hasMeaningfulData(dataset: Dataset): boolean {
  return (
    dataset.vehicles.length > 0 ||
    dataset.maintenanceItems.length > 0 ||
    dataset.serviceHistory.length > 0 ||
    dataset.reminders.length > 0 ||
    dataset.tires.length > 0 ||
    dataset.tireEvents.length > 0 ||
    dataset.tireEventItems.length > 0 ||
    dataset.repairs.length > 0 ||
    dataset.repairHistory.length > 0 ||
    dataset.expenses.length > 0 ||
    dataset.expenseCategories.length > 0
  );
}
