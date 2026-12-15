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
  deleteTire as deleteTireDomain,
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

/**
 * Runs one tire write, then WAITS for the backend to confirm it.
 *
 * Tire operations are the only UI path that must not report success before
 * storage succeeded: a Supabase save runs in the background, so the old code
 * showed "saved" even when the cloud rejected the write (RLS error 42501).
 * On failure the in-memory dataset is rolled back to `before` and the real
 * backend message is thrown, so the form shows the true error.
 */
async function commitTireWrite<T>(
  action: (draft: Dataset) => T,
  failureMessage: string,
): Promise<T> {
  let result: T | undefined;
  try {
    // store.commit applies the mutation ONLY after Supabase confirms it and
    // rejects with the real backend error otherwise (no optimistic state).
    await store.commit((draft) => {
      result = action(draft);
    });
  } catch (error) {
    throw new Error(writeErrorMessage(error) ?? failureMessage);
  }
  return result as T;
}

/** A readable message from a backend error, or null when it has none. */
function writeErrorMessage(error: unknown): string | null {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim() !== "") return message;
  }
  return error instanceof Error && error.message.trim() !== "" ? error.message : null;
}

export async function createTire(
  params: InstallTireParams,
): Promise<{ tire: Tire; event: TireEvent }> {
  return commitTireWrite((draft) => installTire(draft, params), "ثبت لاستیک انجام نشد");
}

/** Records two identical tires of one axle in one atomic event. */
export async function createTirePair(params: InstallTirePairParams): Promise<{
  tires: Tire[];
  event: TireEvent;
  replaced: Tire[];
}> {
  return commitTireWrite(
    (draft) => installTirePair(draft, params),
    "ثبت جفتی لاستیک انجام نشد",
  );
}

/** Corrections of a tire's own fields; writes no event and moves nothing. */
export async function updateTire(params: EditTireParams): Promise<Tire> {
  return commitTireWrite((draft) => editTire(draft, params), "ویرایش لاستیک انجام نشد");
}

export async function rotateVehicleTires(params: RotateTiresParams): Promise<{
  event: TireEvent;
  assignments: TirePositionAssignment[];
}> {
  return commitTireWrite(
    (draft) => rotateTires(draft, params),
    "جابه‌جایی لاستیک انجام نشد",
  );
}

export async function moveVehicleTire(params: {
  tireId: string;
  toPosition: TirePosition;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): Promise<{ event: TireEvent }> {
  return commitTireWrite((draft) => moveTire(draft, params), "جابه‌جایی لاستیک انجام نشد");
}

export async function replaceVehicleTires(params: ReplaceTiresParams): Promise<{
  event: TireEvent;
  newTires: Tire[];
  oldTires: Tire[];
}> {
  return commitTireWrite(
    (draft) => replaceTires(draft, params),
    "جایگزینی لاستیک انجام نشد",
  );
}

export async function deactivateVehicleTire(params: {
  tireId: string;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): Promise<{ event: TireEvent }> {
  return commitTireWrite(
    (draft) => deactivateTire(draft, params),
    "غیرفعال کردن لاستیک انجام نشد",
  );
}

export async function reactivateVehicleTire(params: {
  tireId: string;
  position: TirePosition;
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}): Promise<{ event: TireEvent }> {
  return commitTireWrite(
    (draft) => reactivateTire(draft, params),
    "فعال‌سازی مجدد لاستیک انجام نشد",
  );
}

/** Permanently removes a tire (and its now-empty history) from the dataset. */
export async function deleteTire(tireIdOrParams: string | { tireId: string }): Promise<void> {
  const tireId = typeof tireIdOrParams === "string" ? tireIdOrParams : tireIdOrParams.tireId;
  return commitTireWrite((draft) => deleteTireDomain(draft, tireId), "حذف لاستیک انجام نشد");
}

/** Alias kept for callers that address inactive tires specifically. */
export const deleteInactiveTire = deleteTire;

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
export async function saveTireReminder(params: TireReminderParams): Promise<Reminder> {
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

  await store.commit((draft) => {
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
export async function createTireReminder(
  tireId: string,
  options?: { title?: string; leadDays?: number },
): Promise<void> {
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

  await store.commit((draft) => {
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
