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
import type {
  CurrentTirePositions,
  Tire,
  TireCondition,
  TireHealth,
  TirePosition,
  TirePositionAssignment,
  RotationPattern,
} from "./tire-types";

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
 * Calculates usage and health for one tire.
 *
 * @param currentOdometer Current vehicle odometer, null when unknown.
 * @param expectedLifespanKm Expected life in km.
 * @param currentDate "yyyy-mm-dd" for deterministic tests.
 * @param timeLifespanMonths Expected calendar life in months.
 */
export function calculateTireHealth(
  tire: Tire,
  currentOdometer: number | null,
  expectedLifespanKm: number = DEFAULT_TIRE_LIFESPAN_KM,
  currentDate: string = todayIso(),
  timeLifespanMonths: number | null = DEFAULT_TIRE_LIFESPAN_MONTHS,
): TireHealth {
  const previousKilometers = Math.max(0, tire.previousKilometers ?? 0);
  const kilometersUsed =
    previousKilometers +
    (currentOdometer != null ? Math.max(0, currentOdometer - tire.installationOdometer) : 0);

  let healthByDistance = 100;
  let estimatedRemainingKm: number | null = null;
  let suggestedReplacementOdometer: number | null = null;

  if (expectedLifespanKm > 0) {
    healthByDistance = Math.max(
      0,
      Math.min(100, ((expectedLifespanKm - kilometersUsed) / expectedLifespanKm) * 100),
    );
    estimatedRemainingKm = Math.max(0, expectedLifespanKm - kilometersUsed);
    // The odometer at which THIS tire reaches its lifespan: earlier kilometers
    // of a used tire shorten the distance left on the vehicle.
    suggestedReplacementOdometer =
      tire.installationOdometer + Math.max(0, expectedLifespanKm - previousKilometers);
  }

  let healthByTime = 100;
  let suggestedReplacementDate: string | null = null;

  if (timeLifespanMonths != null && timeLifespanMonths > 0) {
    const monthsUsed = monthsBetween(tire.installationDate, currentDate);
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
