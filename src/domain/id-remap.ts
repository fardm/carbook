import { createId } from "./ids";
import type { Dataset } from "./types";

/**
 * Gives every record of an imported dataset a fresh id and rewires all
 * references in the same pass.
 *
 * Why: `id` is the primary key of every cloud table and is shared by ALL
 * users (RLS filters rows, not keys). A backup exported from one account can
 * carry ids that already belong to another account; saving those ids with
 * `upsert ... on_conflict=id` turns into an UPDATE of the other user's row,
 * which RLS rejects (or, worse, would overwrite the row if the policy ever
 * allowed it). Fresh ids make an import safe for any account.
 *
 * The imported FACTS are untouched — only identities change, and every
 * relation (vehicle → item/tire/event, history → service, event item → tire)
 * is remapped consistently.
 */
export function remapDatasetIds(dataset: Dataset): Dataset {
  const vehicleIds = new Map<string, string>();
  const itemIds = new Map<string, string>();
  const serviceIds = new Map<string, string>();
  const tireIds = new Map<string, string>();
  const tireEventIds = new Map<string, string>();
  const repairIds = new Map<string, string>();
  const repairRecordIds = new Map<string, string>();
  const expenseIds = new Map<string, string>();
  const expenseCategoryIds = new Map<string, string>();
  const existingCategoryIds = new Set(dataset.expenseCategories.map((category) => category.id));
  const existingTireIds = new Set(dataset.tires.map((tire) => tire.id));

  const remap = (map: Map<string, string>, id: string): string => {
    if (id === "") return id;
    const known = map.get(id);
    if (known != null) return known;
    const next = createId();
    map.set(id, next);
    return next;
  };

  // Never mint a fresh id for an unknown category: that would turn a dangling
  // reference into an orphan that can never resolve to a row.
  const remapCategoryId = (id: string | null | undefined): string | null =>
    id && existingCategoryIds.has(id) ? remap(expenseCategoryIds, id) : null;

  // Same rule for tire references: never mint an orphan id for a tire that
  // does not exist in this dataset.
  const remapTireId = (id: string | null | undefined): string | null =>
    id && existingTireIds.has(id) ? remap(tireIds, id) : null;

  return {
    version: dataset.version,
    exportedAt: dataset.exportedAt,
    vehicles: dataset.vehicles.map((vehicle) => ({
      ...vehicle,
      id: remap(vehicleIds, vehicle.id),
    })),
    maintenanceItems: dataset.maintenanceItems.map((item) => ({
      ...item,
      id: remap(itemIds, item.id),
      vehicleId: item.vehicleId ? remap(vehicleIds, item.vehicleId) : null,
    })),
    serviceHistory: dataset.serviceHistory.map((record) => ({
      ...record,
      id: remap(serviceIds, record.id),
      maintenanceItemId: remap(itemIds, record.maintenanceItemId),
      vehicleId: record.vehicleId ? remap(vehicleIds, record.vehicleId) : null,
    })),
    reminders: dataset.reminders.map((reminder) => ({
      ...reminder,
      id: createId(),
      vehicleId: remap(vehicleIds, reminder.vehicleId),
      serviceId: reminder.serviceId ? remap(itemIds, reminder.serviceId) : null,
      tireId: remapTireId(reminder.tireId),
    })),
    settings: {
      ...dataset.settings,
      defaultVehicleId: dataset.settings.defaultVehicleId
        ? remap(vehicleIds, dataset.settings.defaultVehicleId)
        : null,
    },
    tires: dataset.tires.map((tire) => ({
      ...tire,
      id: remap(tireIds, tire.id),
      vehicleId: remap(vehicleIds, tire.vehicleId),
    })),
    tireEvents: dataset.tireEvents.map((event) => ({
      ...event,
      id: remap(tireEventIds, event.id),
      vehicleId: remap(vehicleIds, event.vehicleId),
    })),
    tireEventItems: dataset.tireEventItems.map((item) => ({
      ...item,
      id: createId(),
      tireEventId: remap(tireEventIds, item.tireEventId),
      tireId: remapTireId(item.tireId) ?? item.tireId,
      newTireId: remapTireId(item.newTireId),
    })),
    repairs: dataset.repairs.map((repair) => ({
      ...repair,
      id: remap(repairIds, repair.id),
      vehicleId: repair.vehicleId ? remap(vehicleIds, repair.vehicleId) : null,
    })),
    repairHistory: dataset.repairHistory.map((record) => ({
      ...record,
      id: remap(repairRecordIds, record.id),
      repairId: remap(repairIds, record.repairId),
      vehicleId: record.vehicleId ? remap(vehicleIds, record.vehicleId) : null,
    })),
    expenses: dataset.expenses.map((expense) => ({
      ...expense,
      id: remap(expenseIds, expense.id),
      vehicleId: expense.vehicleId ? remap(vehicleIds, expense.vehicleId) : null,
      categoryId: remapCategoryId(expense.categoryId),
    })),
    otherExpenses: dataset.otherExpenses.map((expense) => ({
      ...expense,
      id: remap(expenseIds, expense.id),
      vehicleId: expense.vehicleId ? remap(vehicleIds, expense.vehicleId) : null,
      categoryId: remapCategoryId(expense.categoryId),
    })),
    expenseHistory: dataset.expenseHistory.map((expense) => ({
      ...expense,
      id: remap(expenseIds, expense.id),
      vehicleId: expense.vehicleId ? remap(vehicleIds, expense.vehicleId) : null,
      categoryId: remapCategoryId(expense.categoryId),
    })),
    otherExpenseHistory: dataset.otherExpenseHistory.map((expense) => ({
      ...expense,
      id: remap(expenseIds, expense.id),
      vehicleId: expense.vehicleId ? remap(vehicleIds, expense.vehicleId) : null,
      categoryId: remapCategoryId(expense.categoryId),
    })),
    customExpenses: dataset.customExpenses.map((expense) => ({
      ...expense,
      id: remap(expenseIds, expense.id),
      vehicleId: expense.vehicleId ? remap(vehicleIds, expense.vehicleId) : null,
      categoryId: remapCategoryId(expense.categoryId),
    })),
    manualExpenses: dataset.manualExpenses.map((expense) => ({
      ...expense,
      id: remap(expenseIds, expense.id),
      vehicleId: expense.vehicleId ? remap(vehicleIds, expense.vehicleId) : null,
      categoryId: remapCategoryId(expense.categoryId),
    })),
    expenseCategories: dataset.expenseCategories.map((category) => ({
      ...category,
      id: remap(expenseCategoryIds, category.id),
    })),
  };
}
