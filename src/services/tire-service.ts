/**
 * Tire service layer — the only place the tire UI writes through.
 * Every operation runs inside store.update(), so the store's cloned draft
 * gives the operation all-or-nothing behavior automatically.
 */

import { store } from "../state/store";
import { createId } from "../domain/ids";
import type { Dataset } from "../domain/types";
import type {
  Tire,
  TireEvent,
  TireEventItem,
  TirePosition,
  TirePositionAssignment,
  RotationPattern,
  TireSetSummary,
  TireCalculation,
  TireStatus,
} from "../domain/tire-types";
import {
  calculateTire,
  calculateTireSetSummary,
  editTire,
  installTire,
  moveTire,
  replaceTires,
  retireTire,
  resolveRotationAssignments,
  rotateTires,
  tireHistory,
  vehicleTireHistory,
  type EditTireParams,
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
  return calculateTire(tire, vehicle ?? { currentOdometer: null });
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
  if (!result) throw new Error("چرخش لاستیک انجام نشد");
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
  if (!result) throw new Error("تعویض لاستیک انجام نشد");
  return result;
}

export function retireVehicleTire(params: {
  tireId: string;
  status: Extract<TireStatus, "sold" | "scrapped">;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): { event: TireEvent } {
  let result: { event: TireEvent } | null = null;
  store.update((draft) => {
    result = retireTire(draft, params);
  });
  if (!result) throw new Error("خروج لاستیک از چرخه انجام نشد");
  return result;
}

/**
 * Creates a reminder for one tire's suggested replacement date/mileage and
 * links it by id. Replacement keeps the link when the tire stays active as
 * the spare; selling/scrapping detaches and disables it (see retireTire).
 */
export function createTireReminder(
  tireId: string,
  options?: { title?: string; leadDays?: number },
): void {
  const dataset: Dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire || tire.status !== "active") throw new Error("لاستیک فعال یافت نشد");
  const vehicle = dataset.vehicles.find((candidate) => candidate.id === tire.vehicleId);
  const calculation = calculateTire(tire, vehicle ?? { currentOdometer: null });
  const now = new Date().toISOString();

  store.update((draft) => {
    draft.reminders.push({
      id: createId(),
      vehicleId: tire.vehicleId,
      title:
        options?.title ??
        `تعویض لاستیک ${tire.brand} (${getTirePositionDisplayName(tire.currentPosition)})`,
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
