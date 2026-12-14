/**
 * Tire utilities: positions, display names, health calculation and
 * rotation-pattern generation.
 *
 * Health follows the SAME logic the app used before: kilometers used are
 * current odometer − the tire's FIRST installation odometer, and a tire also
 * ages by calendar time from its installation date. A rotation never resets
 * either value.
 */

import { addMonths, todayIso } from "../domain/calendar";
import type { Dataset } from "./types";
import type {
  CurrentTirePositions,
  Tire,
  TireCondition,
  TireEvent,
  TireEventItem,
  TireHealth,
  TirePosition,
  TirePositionAssignment,
  RotationPattern,
} from "./tire-types";

/**
 * Short human-readable label for a tire ("T-0001", "T-0002", …).
 *
 * The internal id is a random UUID and never changes; this is display only.
 * Legacy records whose id already looks like "T-0001" keep that exact code.
 * Otherwise the tire is numbered by creation order inside its vehicle, so the
 * label is stable for a given dataset and never used as a key.
 */
export function tireDisplayCode(dataset: Dataset, tire: Tire): string {
  if (/^T-\d+$/i.test(tire.id)) return tire.id.toUpperCase();
  const siblings = dataset.tires
    .filter((candidate) => candidate.vehicleId === tire.vehicleId)
    .slice()
    .sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  const index = siblings.findIndex((candidate) => candidate.id === tire.id);
  return `T-${String(index + 1).padStart(4, "0")}`;
}

export const ALL_TIRE_POSITIONS: readonly TirePosition[] = [
  "front_left",
  "front_right",
  "rear_left",
  "rear_right",
  "spare",
];

export const VEHICLE_POSITIONS: readonly TirePosition[] = [
  "front_left",
  "front_right",
  "rear_left",
  "rear_right",
];

export const TIRE_POSITION_DISPLAY_NAMES: Record<TirePosition, string> = {
  front_left: "جلو چپ",
  front_right: "جلو راست",
  rear_left: "عقب چپ",
  rear_right: "عقب راست",
  spare: "زاپاس",
};

/** The two positions of one axle, in order: left then right. */
export type TireAxle = "front" | "rear";

export const AXLE_POSITIONS: Record<TireAxle, readonly [TirePosition, TirePosition]> = {
  front: ["front_left", "front_right"],
  rear: ["rear_left", "rear_right"],
};

export function getTirePositionDisplayName(position: TirePosition): string {
  return TIRE_POSITION_DISPLAY_NAMES[position];
}

export function isVehiclePosition(position: TirePosition): boolean {
  return position !== "spare";
}

/** Expected tread life in km (the catalog's tire recommendation). */
export const DEFAULT_TIRE_LIFESPAN_KM = 40_000;

/** Expected calendar life of a tire in months (rubber aging). */
export const DEFAULT_TIRE_LIFESPAN_MONTHS = 60;

/** Wear state of a stored value; anything but "used" counts as new. */
export function normalizeCondition(value: unknown): TireCondition {
  return value === "used" ? "used" : "new";
}

/**
 * Earlier kilometers of a used tire. A new tire always has none; a missing or
 * invalid value means "unknown" and counts as zero.
 */
export function normalizePreviousKilometers(
  condition: TireCondition,
  value: number | null | undefined,
): number | null {
  if (condition !== "used") return null;
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

/**
 * Kilometers a tire REALLY traveled: the sum of every interval in which it sat
 * on a wheel (never in the spare slot and never inactive), read from its own
 * event history, plus the earlier kilometers of a used tire.
 *
 * A spare collects no kilometers while the vehicle odometer grows; a move
 * between wheels keeps all earlier kilometers, and a re-installation adds a
 * new interval on top of the old total.
 */
export function tireMileageKm(
  tire: Tire,
  eventItems: readonly TireEventItem[],
  events: readonly TireEvent[],
  currentOdometer: number | null,
): number {
  const eventById = new Map(events.map((event) => [event.id, event]));
  const ownItems = eventItems
    .filter((item) => item.tireId === tire.id)
    .map((item) => ({ item, event: eventById.get(item.tireEventId) }))
    .filter((entry): entry is { item: TireEventItem; event: TireEvent } => entry.event != null)
    .sort((a, b) =>
      a.event.eventDate === b.event.eventDate
        ? a.event.createdAt < b.event.createdAt
          ? -1
          : 1
        : a.event.eventDate < b.event.eventDate
          ? -1
          : 1,
    );

  let traveled = 0;
  let mountedAtOdometer: number | null = null;

  for (const { item, event } of ownItems) {
    // Close the open wheel interval at this event's odometer.
    if (mountedAtOdometer != null) {
      traveled += Math.max(0, event.odometerAtEvent - mountedAtOdometer);
      mountedAtOdometer = null;
    }
    // A wheel position that is not being retired opens a new interval.
    const onWheel = item.toPosition != null && item.toPosition !== "spare";
    if (onWheel && item.newStatus !== "inactive") {
      // The purchase/install event's starting odometer follows the tire's
      // (possibly corrected) installationOdometer, so an edited value is
      // reflected in usage without rewriting event history.
      mountedAtOdometer =
        event.eventType === "purchase_install"
          ? tire.installationOdometer
          : event.odometerAtEvent;
    }
  }

  // Still on a wheel: the distance from the last event to today's odometer.
  if (mountedAtOdometer != null && currentOdometer != null) {
    traveled += Math.max(0, currentOdometer - mountedAtOdometer);
  }

  return Math.round(traveled) + Math.max(0, tire.previousKilometers ?? 0);
}

/** Four-digit DOT code: week (01-53) + year (last two digits). */
const DOT_CODE_PATTERN = /^(\d{2})(\d{2})$/;

/**
 * Production date of a tire as "yyyy-mm-dd", read from its DOT code when the
 * code is a valid week/year value; null otherwise. The date is the first day
 * of the production week, so it is an estimate (DOT stores week, not day).
 */
export function tireProductionDate(tire: Tire): string | null {
  const match = tire.dotCode ? DOT_CODE_PATTERN.exec(tire.dotCode.trim()) : null;
  if (!match) return null;
  const week = Number(match[1]);
  const year = 2000 + Number(match[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  // Monday of ISO week 01, then step forward whole weeks.
  const weekday = (jan4.getUTCDay() + 6) % 7;
  const weekOneMonday = jan4.getTime() - weekday * 86_400_000;
  const date = new Date(weekOneMonday + (week - 1) * 7 * 86_400_000);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

/**
 * Calculates usage and health for one tire.
 *
 * Health is the WORSE of two estimates, both kept at 100% at the start:
 * - distance: kilometers the tire really traveled vs its expected life in km;
 * - time: age in months vs the expected calendar life in months.
 * Both are software estimates, never a safety assessment.
 *
 * @param kilometersUsed Kilometers the tire really traveled (see tireMileageKm).
 * @param expectedLifespanKm Expected life in km.
 * @param currentDate "yyyy-mm-dd" for deterministic tests.
 * @param timeLifespanMonths Expected calendar life in months.
 * @param ageStartIso Production date, or the installation date when unknown.
 */
export function calculateTireHealth(
  tire: Tire,
  kilometersUsed: number,
  expectedLifespanKm: number = DEFAULT_TIRE_LIFESPAN_KM,
  currentDate: string = todayIso(),
  timeLifespanMonths: number | null = DEFAULT_TIRE_LIFESPAN_MONTHS,
  ageStartIso: string = tire.installationDate,
): TireHealth {
  const previousKilometers = Math.max(0, tire.previousKilometers ?? 0);
  const used = Math.max(0, kilometersUsed);
  let healthByDistance = 100;
  let estimatedRemainingKm: number | null = null;
  let suggestedReplacementOdometer: number | null = null;

  if (expectedLifespanKm > 0) {
    healthByDistance = Math.max(
      0,
      Math.min(100, ((expectedLifespanKm - used) / expectedLifespanKm) * 100),
    );
    estimatedRemainingKm = Math.max(0, expectedLifespanKm - used);
    // The odometer at which THIS tire reaches its lifespan: earlier kilometers
    // of a used tire shorten the distance left on the vehicle.
    suggestedReplacementOdometer =
      tire.installationOdometer + Math.max(0, expectedLifespanKm - previousKilometers);
  }

  let healthByTime = 100;
  let suggestedReplacementDate: string | null = null;

  if (timeLifespanMonths != null && timeLifespanMonths > 0) {
    const monthsUsed = monthsBetween(ageStartIso, currentDate);
    healthByTime = Math.max(
      0,
      Math.min(100, ((timeLifespanMonths - monthsUsed) / timeLifespanMonths) * 100),
    );
    try {
      suggestedReplacementDate = addMonths(tire.installationDate, timeLifespanMonths);
    } catch {
      suggestedReplacementDate = null;
    }
  }

  const healthPercentage = Math.round(Math.min(healthByDistance, healthByTime));

  let healthStatus: TireHealth["healthStatus"] = "healthy";
  if (healthPercentage <= 5) healthStatus = "overdue";
  else if (healthPercentage <= 20) healthStatus = "due";
  else if (healthPercentage <= 40) healthStatus = "due_soon";

  return {
    kilometersUsed,
    healthPercentage,
    estimatedRemainingKm,
    suggestedReplacementDate,
    suggestedReplacementOdometer,
    healthStatus,
  };
}

/** Whole calendar months from `fromIso` to `toIso` (0 when negative). */
export function monthsBetween(fromIso: string, toIso: string): number {
  const from = parseDateParts(fromIso);
  const to = parseDateParts(toIso);
  if (!from || !to) return 0;
  const months =
    (to.year - from.year) * 12 + (to.month - from.month) - (to.day < from.day ? 1 : 0);
  return Math.max(0, months);
}

function parseDateParts(iso: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/**
 * The active tire in every position for one vehicle. Illegal duplicates can
 * never be produced by the operations, but the last active row wins here so
 * a corrupt dataset still renders.
 */
export function getCurrentTirePositions(
  tires: readonly Tire[],
  vehicleId: string,
): CurrentTirePositions {
  const result: CurrentTirePositions = {
    front_left: null,
    front_right: null,
    rear_left: null,
    rear_right: null,
    spare: null,
  };
  for (const tire of tires) {
    if (tire.vehicleId !== vehicleId || tire.status !== "active") continue;
    result[tire.currentPosition] = tire;
  }
  return result;
}

/** True when no OTHER active tire of the vehicle occupies `position`. */
export function isPositionAvailable(
  tires: readonly Tire[],
  vehicleId: string,
  position: TirePosition,
  excludeTireIds: readonly string[] = [],
): boolean {
  return !tires.some(
    (tire) =>
      tire.vehicleId === vehicleId &&
      tire.status === "active" &&
      tire.currentPosition === position &&
      !excludeTireIds.includes(tire.id),
  );
}

/**
 * Validates a set of target positions: no duplicate target, and every target
 * that is not vacated by a participating tire must be free.
 */
export function validatePositionAssignments(
  tires: readonly Tire[],
  vehicleId: string,
  assignments: readonly TirePositionAssignment[],
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const targets = new Set<TirePosition>();
  const movingIds = assignments.map((assignment) => assignment.tireId);

  for (const assignment of assignments) {
    if (targets.has(assignment.toPosition)) {
      errors.push(`موقعیت ${getTirePositionDisplayName(assignment.toPosition)} دو بار انتخاب شده است`);
    }
    targets.add(assignment.toPosition);

    if (!isPositionAvailable(tires, vehicleId, assignment.toPosition, movingIds)) {
      const occupant = tires.find(
        (tire) =>
          tire.vehicleId === vehicleId &&
          tire.status === "active" &&
          tire.currentPosition === assignment.toPosition &&
          !movingIds.includes(tire.id),
      );
      errors.push(
        `موقعیت ${getTirePositionDisplayName(assignment.toPosition)} توسط لاستیک ${
          occupant?.brand ?? "دیگر"
        } اشغال شده است`,
      );
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Builds the assignments for a standard pattern from the current positions.
 * Only active tires on the vehicle take part; the spare is never moved by a
 * pattern (the user can swap it manually).
 */
export function generateRotationAssignments(
  positions: CurrentTirePositions,
  pattern: Exclude<RotationPattern, "manual">,
): TirePositionAssignment[] {
  const map: Record<string, TirePosition> =
    pattern === "front_to_rear"
      ? {
          front_left: "rear_left",
          rear_left: "front_left",
          front_right: "rear_right",
          rear_right: "front_right",
        }
      : {
          front_left: "rear_right",
          rear_right: "front_left",
          front_right: "rear_left",
          rear_left: "front_right",
        };

  const assignments: TirePositionAssignment[] = [];
  for (const from of VEHICLE_POSITIONS) {
    const tire = positions[from];
    if (!tire) continue;
    const to = map[from];
    if (to === from) continue;
    assignments.push({ tireId: tire.id, fromPosition: from, toPosition: to });
  }
  return assignments;
}

/** "جلو چپ ← عقب راست" style position-change label for history rows. */
export function positionChangeLabel(
  from: TirePosition | null,
  to: TirePosition | null,
): string {
  const fromLabel = from ? getTirePositionDisplayName(from) : "—";
  const toLabel = to ? getTirePositionDisplayName(to) : "—";
  return `${fromLabel} ← ${toLabel}`;
}
