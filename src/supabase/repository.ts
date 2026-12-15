import type { Dataset } from "../domain/types";
import { CURRENT_VERSION, defaultDataset } from "../domain/defaults";
import type { AsyncRepository } from "../persistence/repository";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CLOUD_TABLES,
  datasetToItemRows,
  datasetToRecordRows,
  datasetToReminderRows,
  datasetToSettingsRow,
  datasetToTireEventItemRows,
  datasetToTireEventRows,
  datasetToTireRows,
  datasetToRepairRows,
  datasetToRepairRecordRows,
  datasetToExpenseRows,
  datasetToExpenseCategoryRows,
  datasetToVehicleRows,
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
 * Writes are sequential (vehicles → items → history → reminders → settings)
 * so foreign keys between the user's own rows resolve deterministically.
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
    if (this.isEmptyCloud(vehicles, items, records, reminders, settings, tires, tireEvents, tireEventItems, repairs, repairHistory, expenses)) {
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

  /** Writes the whole dataset. Deletes rows that vanished from the dataset
   * (delete flows remove rows from arrays), upserts everything present. */
  async save(dataset: Dataset): Promise<void> {
    const stamp = { ...dataset, version: CURRENT_VERSION };
    await this.saveVehicles(stamp);
    await this.saveItems(stamp);
    await this.saveRecords(stamp);
    await this.saveReminders(stamp);
    await this.saveSettings(stamp);
    await this.saveTires(stamp);
    await this.saveRepairs(stamp);
    await this.saveExpensesAndCategories(stamp);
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

  /* ---------------- writers ---------------- */

  private async saveVehicles(dataset: Dataset): Promise<void> {
    const rows = datasetToVehicleRows(dataset, this.userId);
    if (rows.length > 0) await this.upsert(CLOUD_TABLES.vehicles, rows);
    await this.deleteMissing(CLOUD_TABLES.vehicles, rows.map((r) => r.id));
  }

  private async saveItems(dataset: Dataset): Promise<void> {
    const rows = datasetToItemRows(dataset, this.userId);
    if (rows.length > 0) await this.upsert(CLOUD_TABLES.maintenanceItems, rows);
    await this.deleteMissing(CLOUD_TABLES.maintenanceItems, rows.map((r) => r.id));
  }

  private async saveRecords(dataset: Dataset): Promise<void> {
    const rows = datasetToRecordRows(dataset, this.userId);
    if (rows.length > 0) await this.upsert(CLOUD_TABLES.serviceHistory, rows);
    await this.deleteMissing(CLOUD_TABLES.serviceHistory, rows.map((r) => r.id));
  }

  private async saveReminders(dataset: Dataset): Promise<void> {
    const rows = datasetToReminderRows(dataset, this.userId);
    if (rows.length > 0) await this.upsert(CLOUD_TABLES.reminders, rows);
    await this.deleteMissing(CLOUD_TABLES.reminders, rows.map((r) => r.id));
  }

  /**
   * Tire rows are written parent-first (tires → events → items) and deleted
   * child-first, so foreign keys always resolve during a full-dataset save.
   *
   * A rotation swaps two active tires between their positions. The unique
   * indexes `tires_active_position_unique` / `tires_active_spare_unique` are
   * checked row by row inside ONE upsert statement, so writing the swapped
   * rows together fails even though the final layout is valid. Rows whose
   * slot changes are therefore set inactive first (freeing every position),
   * then the final rows are upserted. A failed upsert puts those statuses
   * back. The constraints themselves are never touched.
   */
  private async saveTires(dataset: Dataset): Promise<void> {
    const tireRows = datasetToTireRows(dataset, this.userId);
    const eventRows = datasetToTireEventRows(dataset, this.userId);
    const itemRows = datasetToTireEventItemRows(dataset, this.userId);
    const released = await this.releaseChangedPositions(tireRows);
    try {
      if (tireRows.length > 0) await this.upsert(CLOUD_TABLES.tires, tireRows);
    } catch (error) {
      // The final upsert is atomic, so the cloud still holds the released
      // rows. Put their status back before reporting the failure.
      await this.restoreTireStatus(released).catch(() => undefined);
      throw error;
    }
    if (eventRows.length > 0) await this.upsert(CLOUD_TABLES.tireEvents, eventRows);
    if (itemRows.length > 0) await this.upsert(CLOUD_TABLES.tireEventItems, itemRows);
    await this.deleteMissing(CLOUD_TABLES.tireEventItems, itemRows.map((r) => r.id));
    await this.deleteMissing(CLOUD_TABLES.tireEvents, eventRows.map((r) => r.id));
    await this.deleteMissing(CLOUD_TABLES.tires, tireRows.map((r) => r.id));
  }

  /**
   * Frees the positions that the incoming tire rows will claim.
   *
   * Every active cloud row whose final row has a different position or
   * status is switched to inactive in one statement. Only status changes,
   * so the row keeps its data, and the unique indexes no longer apply while
   * the new positions are written. Returns the affected ids for rollback.
   */
  private async releaseChangedPositions(rows: TireRow[]): Promise<string[]> {
    if (rows.length === 0) return [];
    const { data, error } = await this.client
      .from(CLOUD_TABLES.tires)
      .select("id, current_position, status")
      .eq("user_id", this.userId)
      .eq("status", "active");
    if (error) throw error;
    const finalById = new Map(rows.map((row) => [row.id, row]));
    const released = (
      (data ?? []) as Array<{ id: string; current_position: string; status: string }>
    )
      .filter((row) => {
        const next = finalById.get(row.id);
        return !next || next.current_position !== row.current_position || next.status !== row.status;
      })
      .map((row) => row.id);
    if (released.length === 0) return [];
    const { error: releaseError } = await this.client
      .from(CLOUD_TABLES.tires)
      .update({ status: "inactive" })
      .eq("user_id", this.userId)
      .in("id", released);
    if (releaseError) throw releaseError;
    return released;
  }

  /** Undo of releaseChangedPositions after a failed tire upsert. */
  private async restoreTireStatus(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const { error } = await this.client
      .from(CLOUD_TABLES.tires)
      .update({ status: "active" })
      .eq("user_id", this.userId)
      .in("id", ids);
    if (error) throw error;
  }

  private async saveRepairs(dataset: Dataset): Promise<void> {
    const repairRows = datasetToRepairRows(dataset, this.userId);
    const recordRows = datasetToRepairRecordRows(dataset, this.userId);
    if (repairRows.length > 0) await this.upsert(CLOUD_TABLES.repairs, repairRows);
    if (recordRows.length > 0) await this.upsert(CLOUD_TABLES.repairHistory, recordRows);
    await this.deleteMissing(CLOUD_TABLES.repairHistory, recordRows.map((r) => r.id));
    await this.deleteMissing(CLOUD_TABLES.repairs, repairRows.map((r) => r.id));
  }

  /**
   * Expenses carry a category_id foreign key. Upsert categories first so
   * every referenced parent exists, and delete missing expenses before
   * missing categories so no child row is left pointing at a deleted parent.
   */
  private async saveExpensesAndCategories(dataset: Dataset): Promise<void> {
    const categoryRows = datasetToExpenseCategoryRows(dataset, this.userId);
    const expenseRows = datasetToExpenseRows(dataset, this.userId);
    if (categoryRows.length > 0) await this.upsert(CLOUD_TABLES.expenseCategories, categoryRows);
    if (expenseRows.length > 0) await this.upsert(CLOUD_TABLES.expenses, expenseRows);
    await this.deleteMissing(CLOUD_TABLES.expenses, expenseRows.map((r) => r.id));
    await this.deleteMissing(CLOUD_TABLES.expenseCategories, categoryRows.map((r) => r.id));
  }

  private async saveSettings(dataset: Dataset): Promise<void> {
    // app_settings is keyed by user_id (one row per user) — there is no `id`
    // column, so the conflict target MUST be user_id. Upserting with an
    // `id` conflict target produced PostgREST error 400 on every save.
    await this.upsert(CLOUD_TABLES.settings, [datasetToSettingsRow(dataset, this.userId)], {
      onConflict: "user_id",
    });
  }

  /** Upserts rows with an explicit conflict target: the primary key of the
   * target table (`id` everywhere except app_settings, which is keyed by
   * user_id). Sending a conflict column that does not exist makes PostgREST
   * reject the request with 400. */
  private async upsert(
    table: string,
    rows: Array<object>,
    options?: { onConflict: string },
  ): Promise<void> {
    const { error } = await this.client
      .from(table)
      .upsert(rows, { onConflict: options?.onConflict ?? "id" });
    if (error) throw error;
  }

  /** Removes rows the dataset no longer contains (scoped to user_id so RLS
   * + the WHERE clause together can never touch other users' data). */
  private async deleteMissing(table: string, keepIds: string[]): Promise<void> {
    if (keepIds.length === 0) {
      await this.deleteFrom(table);
      return;
    }
    const { error } = await this.client
      .from(table)
      .delete()
      .eq("user_id", this.userId)
      .not("id", "in", `(${keepIds.join(",")})`);
    if (error) throw error;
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
      expenses.length === 0
    );
  }
}
