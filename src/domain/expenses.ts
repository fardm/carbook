import type { Dataset } from "./types";
import type { Tire } from "./tire-types";

export type ExpenseType = "service" | "repair" | "tire" | "other";

export interface Expense {
  id: string;
  type: ExpenseType;
  title: string;
  date: string;
  amount: number;
  vehicleId: string | null;
  targetId: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string | null | undefined): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const time = Date.parse(value);
  return !Number.isNaN(time);
}

export function extractExpenses(dataset: Dataset, vehicleId: string | null): Expense[] {
  if (!vehicleId) return [];
  const expenses: Expense[] = [];

  for (const record of dataset.serviceHistory) {
    if (record.vehicleId !== vehicleId) continue;
    if (record.cost == null || !Number.isFinite(record.cost)) continue;
    if (!isValidDate(record.date)) continue;
    const item = dataset.maintenanceItems.find((entry) => entry.id === record.maintenanceItemId);
    expenses.push({
      id: `service:${record.id}`,
      type: "service",
      title: item?.name ?? "سرویس",
      date: record.date,
      amount: record.cost,
      vehicleId: record.vehicleId,
      targetId: record.maintenanceItemId,
    });
  }

  for (const record of dataset.repairHistory) {
    if (record.vehicleId !== vehicleId) continue;
    if (record.cost == null || !Number.isFinite(record.cost)) continue;
    if (!isValidDate(record.date)) continue;
    const repair = dataset.repairs.find((entry) => entry.id === record.repairId);
    expenses.push({
      id: `repair:${record.id}`,
      type: "repair",
      title: repair?.name ?? "تعمیر",
      date: record.date,
      amount: record.cost,
      vehicleId: record.vehicleId,
      targetId: record.repairId,
    });
  }

  for (const tire of dataset.tires as Tire[]) {
    if (tire.vehicleId !== vehicleId) continue;
    if (tire.purchasePrice == null || !Number.isFinite(tire.purchasePrice)) continue;
    if (!isValidDate(tire.installationDate)) continue;
    const title = [tire.brand, tire.model].filter(Boolean).join(" ").trim() || "لاستیک";
    expenses.push({
      id: `tire:${tire.id}`,
      type: "tire",
      title,
      date: tire.installationDate,
      amount: tire.purchasePrice,
      vehicleId: tire.vehicleId,
      targetId: tire.id,
    });
  }

  const seenOtherIds = new Set<string>();
  for (const key of EXPENSE_COLLECTION_KEYS) {
    const list = (dataset as unknown as Record<string, unknown>)[key];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const rec = raw as Record<string, unknown>;
      if (rec.vehicleId !== vehicleId) continue;
      let id = typeof rec.id === "string" && rec.id !== "" ? rec.id : null;
      if (!id) continue;
      if (seenOtherIds.has(id)) continue;
      seenOtherIds.add(id);
      const amount = isValidAmount(rec.amount) ? rec.amount : null;
      if (amount == null) continue;
      let date = typeof rec.date === "string" ? rec.date : "";
      if (!ISO_DATE_RE.test(date) || Number.isNaN(Date.parse(date))) {
        const created = typeof rec.createdAt === "string" ? rec.createdAt.slice(0, 10) : "";
        date = ISO_DATE_RE.test(created) && !Number.isNaN(Date.parse(created))
          ? created
          : new Date().toISOString().slice(0, 10);
      }
      const title = typeof rec.title === "string" && rec.title.trim() !== ""
        ? rec.title
        : "هزینه";
      expenses.push({
        id: `other:${id}`,
        type: "other",
        title,
        date,
        amount,
        vehicleId: rec.vehicleId as string,
        targetId: id,
      });
    }
  }

  return expenses;
}

export function expenseTypeLabel(type: ExpenseType): string {
  switch (type) {
    case "service":
      return "سرویس";
    case "repair":
      return "تعمیر";
    case "tire":
      return "لاستیک";
    case "other":
      return "سایر";
  }
}

const EXPENSE_COLLECTION_KEYS = [
  "expenses",
  "otherExpenses",
  "expenseHistory",
  "otherExpenseHistory",
  "customExpenses",
  "manualExpenses",
] as const;

function isValidAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
