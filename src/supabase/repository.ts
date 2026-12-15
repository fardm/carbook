import type { Dataset } from "../domain/types";
import { defaultDataset } from "../domain/defaults";
import type { AsyncRepository } from "../persistence/repository";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CLOUD_TABLES,
  datasetToCloudPayload,
  rowsToDataset,
  type MaintenanceItemRow,
  type ReminderRow,
  type ServiceRecordRow,
  type SettingsRow,
  type TireEventItemRow,
  type TireEventRow,
  type TireRow,
  type RepairRow,
  type RepairRecordRow,
  type OtherExpenseRow,
  type ExpenseCategoryRow,
  type VehicleRow,
} from "./cloud-dataset";

/**
 * Supabase-backed AsyncRepository — the cloud half of the data layer.
 *
 * The WHOLE dataset is read/written per save (the same envelope the local
 * IndexedDB repository persists), translated to per-user rows through
 * cloud-dataset.ts. RLS on every table guarantees a user can only ever
 * touch their own rows; the client holds the publishable (anon) key only.
 *
 * Saves go through the `replace_user_dataset` RPC, which replaces the whole
 * user dataset in one PostgreSQL transaction (delete + insert) with ownership
 * derived from auth.uid(). A backend error rolls the whole transaction back.
 */

export class SupabaseRepository implements AsyncRepository {
  constructor(
    private readonly client: SupabaseClient,
    private readonly userId: string,
  ) {}

  /** Loads the user's dataset from Supabase. Any query error (network, RLS
   * misconfiguration) throws so the caller can decide — silently returning
   * defaults would risk OVERWRITING cloud data with an empty dataset. */
  async load(): Promise<Dataset> {
    const [vehicles, items, records, reminders, settings, tires, tireEvents, tireEventItems, repairs, repairHistory, expenses, expenseCategories] =
      await Promise.all([
        this.select<VehicleRow>(CLOUD_TABLES.vehicles),
        this.select<MaintenanceItemRow>(CLOUD_TABLES.maintenanceItems),
        this.select<ServiceRecordRow>(CLOUD_TABLES.serviceHistory),
        this.select<ReminderRow>(CLOUD_TABLES.reminders),
        this.selectOne<SettingsRow>(CLOUD_TABLES.settings),
        this.select<TireRow>(CLOUD_TABLES.tires),
        this.select<TireEventRow>(CLOUD_TABLES.tireEvents),
        this.select<TireEventItemRow>(CLOUD_TABLES.tireEventItems),
        this.select<RepairRow>(CLOUD_TABLES.repairs),
        this.select<RepairRecordRow>(CLOUD_TABLES.repairHistory),
        this.select<OtherExpenseRow>(CLOUD_TABLES.expenses),
        this.select<ExpenseCategoryRow>(CLOUD_TABLES.expenseCategories),
      ]);
    if (this.isEmptyCloud(vehicles, items, records, reminders, settings, tires, tireEvents, tireEventItems, repairs, repairHistory, expenses, expenseCategories)) {
      // Empty account: return the default dataset. Settings will be
      // seeded on the first save. Previously, save(defaultDataset())
      // was called here which would deleteMissing() on every table,
      // destroying existing rows if the cloud appeared empty due to
      // RLS filtering or an expired token.
      return defaultDataset();
    }
    return rowsToDataset(
      vehicles,
      items,
      records,
      reminders,
      settings,
      tires,
      tireEvents,
      tireEventItems,
      repairs,
      repairHistory,
      expenses,
      expenseCategories,
    );
  }

  /** Writes the whole dataset atomically through the PostgreSQL RPC. */
  async save(dataset: Dataset): Promise<void> {
    await this.replaceDataset(dataset);
  }

  /** Atomic replacement used by normal saves and by guest→cloud migration.
   * `requireEmpty` makes the database reject the write if any data row exists,
   * so a race can never overwrite an account that became non-empty. */
  async replaceDataset(
    dataset: Dataset,
    options: { requireEmpty?: boolean } = {},
  ): Promise<void> {
    const payload = datasetToCloudPayload(dataset, this.userId);
    const { error } = await this.client.rpc("replace_user_dataset", {
      p_dataset: payload,
      p_require_empty: options.requireEmpty === true,
    });
    if (error) throw error;
  }

  /** Deletes ALL of the user's rows (used by account deletion flows and
   * tests). Guarded by RLS like every other operation. */
  async clear(): Promise<void> {
    await this.deleteFrom(CLOUD_TABLES.tireEventItems);
    await this.deleteFrom(CLOUD_TABLES.tireEvents);
    await this.deleteFrom(CLOUD_TABLES.tires);
    await this.deleteFrom(CLOUD_TABLES.repairHistory);
    await this.deleteFrom(CLOUD_TABLES.repairs);
    // expenses reference expense_categories: delete children before parents.
    await this.deleteFrom(CLOUD_TABLES.expenses);
    await this.deleteFrom(CLOUD_TABLES.expenseCategories);
    await this.deleteFrom(CLOUD_TABLES.serviceHistory);
    await this.deleteFrom(CLOUD_TABLES.maintenanceItems);
    await this.deleteFrom(CLOUD_TABLES.reminders);
    await this.deleteFrom(CLOUD_TABLES.vehicles);
    await this.deleteFrom(CLOUD_TABLES.settings);
  }

  /* ---------------- loaders ---------------- */

  private async select<Row>(table: string): Promise<Row[]> {
    const { data, error } = await this.client.from(table).select("*");
    if (error) throw error;
    return (data ?? []) as Row[];
  }

  private async selectOne<Row>(table: string): Promise<Row | null> {
    const { data, error } = await this.client.from(table).select("*").maybeSingle();
    if (error) throw error;
    return (data as Row | null) ?? null;
  }

  private async deleteFrom(table: string): Promise<void> {
    const { error } = await this.client.from(table).delete().eq("user_id", this.userId);
    if (error) throw error;
  }

  /* ---------------- helpers ---------------- */

  private isEmptyCloud(
    vehicles: VehicleRow[],
    items: MaintenanceItemRow[],
    records: ServiceRecordRow[],
    reminders: ReminderRow[],
    settings: SettingsRow | null,
    tires: TireRow[],
    tireEvents: TireEventRow[],
    tireEventItems: TireEventItemRow[],
    repairs: RepairRow[],
    repairHistory: RepairRecordRow[],
    expenses: OtherExpenseRow[],
    expenseCategories: ExpenseCategoryRow[],
  ): boolean {
    return (
      vehicles.length === 0 &&
      items.length === 0 &&
      records.length === 0 &&
      reminders.length === 0 &&
      settings == null &&
      tires.length === 0 &&
      tireEvents.length === 0 &&
      tireEventItems.length === 0 &&
      repairs.length === 0 &&
      repairHistory.length === 0 &&
      expenses.length === 0 &&
      expenseCategories.length === 0
    );
  }
}
