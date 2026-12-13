/**
 * Tire service layer — the only place the tire UI writes through.
 * Every operation runs inside store.update(), so the store's cloned draft
 * gives the operation all-or-nothing behavior automatically.
 */

import { store } from "../state/store";
import { createId } from "../domain/ids";
import type { Dataset, Reminder } from "../domain/types";
import type {
  Tire,
  TireEvent,
  TireEventItem,
  TirePosition,
  TirePositionAssignment,
  RotationPattern,
  TireSetSummary,
  TireCalculation,
} from "../domain/tire-types";
import {
  calculateTire,
  calculateTireSetSummary,
  editTire,
  installTire,
  installTirePair,
  deactivateTire,
  moveTire,
  reactivateTire,
  replaceTires,
  resolveRotationAssignments,
  rotateTires,
  tireHistory,
  tireUsageKm,
  vehicleTireHistory,
  type EditTireParams,
  type InstallTirePairParams,
  type InstallTireParams,
  type ReplaceTiresParams,
  type RotateTiresParams,
} from "../domain/tire-calculations";
import { getCurrentTirePositions, getTirePositionDisplayName } from "../domain/tire-utils";

export function getTiresForVehicle(vehicleId: string): Tire[] {
  return store.get().tires.filter((tire) => tire.vehicleId === vehicleId);
}

export function getActiveTiresForVehicle(vehicleId: string): Tire[] {
  return store
    .get()
    .tires.filter((tire) => tire.vehicleId === vehicleId && tire.status === "active");
}

export function getTireById(tireId: string): Tire | null {
  return store.get().tires.find((tire) => tire.id === tireId) ?? null;
}

export function getCurrentPositions(vehicleId: string) {
  return getCurrentTirePositions(store.get().tires, vehicleId);
}

export function getTireSetSummary(vehicleId: string): TireSetSummary {
  return calculateTireSetSummary(store.get(), vehicleId);
}

export function getTireCalculation(tireId: string): TireCalculation | null {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire) return null;
  const vehicle = dataset.vehicles.find((candidate) => candidate.id === tire.vehicleId);
  const odometer = vehicle?.currentOdometer ?? null;
  return calculateTire(tire, vehicle ?? { currentOdometer: null }, undefined, undefined, tireUsageKm(dataset, tire, odometer));
}

export function getTireHistory(tireId: string) {
  return tireHistory(store.get(), tireId);
}

export function getVehicleTireHistory(vehicleId: string): TireEvent[] {
  return vehicleTireHistory(store.get(), vehicleId);
}

export function getTireEventItems(eventId: string): TireEventItem[] {
  return store.get().tireEventItems.filter((item) => item.tireEventId === eventId);
}

export function getEventTires(event: TireEvent): Array<{ item: TireEventItem; tire: Tire | null }> {
  const dataset = store.get();
  return getTireEventItems(event.id).map((item) => ({
    item,
    tire: dataset.tires.find((tire) => tire.id === item.tireId) ?? null,
  }));
}

/** Validates nothing; just previews the automatic pattern assignments. */
export function previewRotation(
  vehicleId: string,
  pattern: RotationPattern,
): TirePositionAssignment[] {
  if (pattern === "manual") return [];
  return resolveRotationAssignments(store.get(), {
    vehicleId,
    pattern,
    eventDate: "",
    odometerAtEvent: 0,
    notes: "",
  });
}

export function createTire(params: InstallTireParams): { tire: Tire; event: TireEvent } {
  let result: { tire: Tire; event: TireEvent } | null = null;
  store.update((draft) => {
    result = installTire(draft, params);
  });
  if (!result) throw new Error("ثبت لاستیک انجام نشد");
  return result;
}

/** Records two identical tires of one axle in one atomic event. */
export function createTirePair(params: InstallTirePairParams): {
  tires: Tire[];
  event: TireEvent;
  replaced: Tire[];
} {
  let result: { tires: Tire[]; event: TireEvent; replaced: Tire[] } | null = null;
  store.update((draft) => {
    result = installTirePair(draft, params);
  });
  if (!result) throw new Error("ثبت جفتی لاستیک انجام نشد");
  return result;
}

/** Corrections of a tire's own fields; writes no event and moves nothing. */
export function updateTire(params: EditTireParams): Tire {
  let result: Tire | null = null;
  store.update((draft) => {
    result = editTire(draft, params);
  });
  if (!result) throw new Error("ویرایش لاستیک انجام نشد");
  return result;
}

export function rotateVehicleTires(params: RotateTiresParams): {
  event: TireEvent;
  assignments: TirePositionAssignment[];
} {
  let result: { event: TireEvent; assignments: TirePositionAssignment[] } | null = null;
  store.update((draft) => {
    result = rotateTires(draft, params);
  });
  if (!result) throw new Error("جابه‌جایی لاستیک انجام نشد");
  return result;
}

export function moveVehicleTire(params: {
  tireId: string;
  toPosition: TirePosition;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): { event: TireEvent } {
  let result: { event: TireEvent } | null = null;
  store.update((draft) => {
    result = moveTire(draft, params);
  });
  if (!result) throw new Error("جابه‌جایی لاستیک انجام نشد");
  return result;
}

export function replaceVehicleTires(params: ReplaceTiresParams): {
  event: TireEvent;
  newTires: Tire[];
  oldTires: Tire[];
} {
  let result: { event: TireEvent; newTires: Tire[]; oldTires: Tire[] } | null = null;
  store.update((draft) => {
    result = replaceTires(draft, params);
  });
  if (!result) throw new Error("جایگزینی لاستیک انجام نشد");
  return result;
}

export function deactivateVehicleTire(params: {
  tireId: string;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): { event: TireEvent } {
  let result: { event: TireEvent } | null = null;
  store.update((draft) => {
    result = deactivateTire(draft, params);
  });
  if (!result) throw new Error("غیرفعال کردن لاستیک انجام نشد");
  return result;
}

export function reactivateVehicleTire(params: {
  tireId: string;
  position: TirePosition;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): { event: TireEvent } {
  let result: { event: TireEvent } | null = null;
  store.update((draft) => {
    result = reactivateTire(draft, params);
  });
  if (!result) throw new Error("فعال‌سازی مجدد لاستیک انجام نشد");
  return result;
}

/** Tires of the vehicle that are out of the use cycle. */
export function getInactiveTiresForVehicle(vehicleId: string): Tire[] {
  return store
    .get()
    .tires.filter((tire) => tire.vehicleId === vehicleId && tire.status === "inactive");
}

/** The reminder linked to a tire, if any (one reminder per tire). */
export function getTireReminder(tireId: string): Reminder | null {
  return store.get().reminders.find((reminder) => reminder.tireId === tireId) ?? null;
}

/** Editable values of a tire's replacement reminder. */
export interface TireReminderParams {
  tireId: string;
  title: string;
  dueDate: string | null;
  dueMileage: number | null;
  leadDays: number | null;
}

/**
 * Creates or updates the reminder linked to a tire. The tire reminder uses the
 * same Reminder entity, validation and list as service reminders; it is saved
 * only when the user confirms the form.
 */
export function saveTireReminder(params: TireReminderParams): Reminder {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === params.tireId);
  if (!tire || tire.status !== "active") throw new Error("لاستیک فعال یافت نشد");

  const title = params.title.trim();
  if (title === "") throw new Error("عنوان یادآوری الزامی است");
  if (params.dueDate == null && params.dueMileage == null) {
    throw new Error("حداقل تاریخ یا کیلومتر یادآوری را وارد کنید");
  }
  if (params.dueMileage != null && (!Number.isFinite(params.dueMileage) || params.dueMileage < 0)) {
    throw new Error("کیلومتر یادآوری معتبر نیست");
  }

  const type: Reminder["type"] =
    params.dueDate != null && params.dueMileage != null
      ? "date_mileage"
      : params.dueMileage != null
        ? "mileage"
        : "date";
  const notificationOffsets =
    params.leadDays != null && Number.isFinite(params.leadDays) && params.leadDays >= 0
      ? [{ days: Math.round(params.leadDays) }]
      : [];
  const now = new Date().toISOString();
  let saved: Reminder | null = null;

  store.update((draft) => {
    const existing = draft.reminders.find((reminder) => reminder.tireId === tire.id);
    if (existing) {
      existing.title = title;
      existing.type = type;
      existing.dueDate = params.dueDate;
      existing.dueMileage = params.dueMileage;
      existing.notificationOffsets = notificationOffsets;
      existing.updatedAt = now;
      saved = existing;
      return;
    }
    saved = {
      id: createId(),
      vehicleId: tire.vehicleId,
      title,
      description: '',
      serviceId: null,
      syncWithService: false,
      type,
      dueDate: params.dueDate,
      dueMileage: params.dueMileage,
      notificationOffsets,
      repeat: "none",
      repeatWeekday: null,
      repeatEveryKm: null,
      enabled: true,
      lastCompletedDate: null,
      lastCompletedMileage: null,
      tireId: tire.id,
      createdAt: now,
      updatedAt: now,
    };
    draft.reminders.push(saved);
  });

  if (!saved) throw new Error("ذخیره یادآوری انجام نشد");
  return saved;
}

/**
 * Creates a reminder for one tire's suggested replacement date/mileage and
 * links it by id. Deactivation or replacement detaches and disables the link
 * (see deactivateTire).
 */
export function createTireReminder(
  tireId: string,
  options?: { title?: string; leadDays?: number },
): void {
  const dataset: Dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire || tire.status !== "active") throw new Error("لاستیک فعال یافت نشد");
  const vehicle = dataset.vehicles.find((candidate) => candidate.id === tire.vehicleId);
  const odometer = vehicle?.currentOdometer ?? null;
  const calculation = calculateTire(
    tire,
    vehicle ?? { currentOdometer: null },
    undefined,
    undefined,
    tireUsageKm(dataset, tire, odometer),
  );
  const now = new Date().toISOString();

  store.update((draft) => {
    draft.reminders.push({
      id: createId(),
      vehicleId: tire.vehicleId,
      title:
        options?.title ??
        `جایگزینی لاستیک ${tire.brand} (${getTirePositionDisplayName(tire.currentPosition)})`,
      description:
        calculation.suggestedReplacementDate != null
          ? `تاریخ پیشنهادی تعویض: ${calculation.suggestedReplacementDate}`
          : "",
      serviceId: null,
      syncWithService: false,
      type: "date_mileage",
      dueDate: calculation.suggestedReplacementDate,
      dueMileage: calculation.suggestedReplacementOdometer,
      notificationOffsets: [{ days: options?.leadDays ?? 30 }],
      repeat: "none",
      repeatWeekday: null,
      repeatEveryKm: null,
      enabled: true,
      lastCompletedDate: null,
      lastCompletedMileage: null,
      tireId,
      createdAt: now,
      updatedAt: now,
    });
  });
}
