/**
 * Tire business logic.
 *
 * Every write operation is a pure function over a Dataset DRAFT: it validates
 * first, then mutates the draft. The service runs it inside store.update(),
 * which works on a clone — so a thrown validation error rolls the WHOLE
 * operation back and no partial event/tire write is ever saved.
 */

import { createId } from "./ids";
import { todayIso } from "./calendar";
import type { Dataset, Vehicle } from "./types";
import type {
  NewTireInfo,
  Tire,
  TireCondition,
  TireEvent,
  TireEventItem,
  TirePosition,
  TirePositionAssignment,
  TireReplacement,
  TireSetSummary,
  TireCalculation,
  RotationPattern,
} from "./tire-types";
import {
  DEFAULT_TIRE_LIFESPAN_KM,
  DEFAULT_TIRE_LIFESPAN_MONTHS,
  calculateTireHealth,
  generateRotationAssignments,
  getCurrentTirePositions,
  getTirePositionDisplayName,
  isPositionAvailable,
  monthsBetween,
  normalizeCondition,
  normalizePreviousKilometers,
  tireMileageKm,
  tireProductionDate,
  validatePositionAssignments,
} from "./tire-utils";

/* ------------------------------------------------------------------------- */
/* Calculation                                                               */
/* ------------------------------------------------------------------------- */

/**
 * Kilometers one tire really traveled: its own wheel intervals from the
 * dataset history plus the earlier kilometers of a used tire. This is the
 * single usage source for every tire, spare included.
 */
export function tireUsageKm(
  dataset: Dataset,
  tire: Tire,
  currentOdometer: number | null,
): number {
  return tireMileageKm(tire, dataset.tireEventItems, dataset.tireEvents, currentOdometer);
}

/**
 * Calculates usage, age and health for one tire.
 *
 * @param usageKilometers Real traveled kilometers (tireUsageKm). When omitted,
 * the legacy estimate (odometer − first installation odometer) is used.
 */
export function calculateTire(
  tire: Tire,
  vehicle: Pick<Vehicle, "currentOdometer">,
  currentDate: string = todayIso(),
  expectedLifespanKm?: number,
  usageKilometers?: number | null,
): TireCalculation {
  const lifespan = normalizeLifespan(expectedLifespanKm ?? tire.expectedLifespanKm);
  const kilometersUsed =
    usageKilometers ??
    Math.max(0, tire.previousKilometers ?? 0) +
      (vehicle.currentOdometer != null
        ? Math.max(0, vehicle.currentOdometer - tire.installationOdometer)
        : 0);
  // A tire ages from its production date when the DOT code carries one; the
  // installation date is the fallback (older rows without a usable code).
  const productionDate = tireProductionDate(tire);
  const ageStart = productionDate ?? tire.installationDate;
  const health = calculateTireHealth(
    tire,
    kilometersUsed,
    lifespan,
    currentDate,
    DEFAULT_TIRE_LIFESPAN_MONTHS,
    ageStart,
  );
  return {
    ...health,
    tire,
    expectedLifespanKm: lifespan,
    ageInMonths: monthsBetween(ageStart, currentDate),
    ageFromProduction: productionDate != null,
    isSpare: tire.currentPosition === "spare",
    isOnVehicle: tire.currentPosition !== "spare",
  };
}

/** A tire's own lifespan, or the app default when absent/invalid. */
export function normalizeLifespan(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_TIRE_LIFESPAN_KM;
  }
  return Math.round(value);
}

export function calculateTireSetSummary(
  dataset: Dataset,
  vehicleId: string,
  currentDate: string = todayIso(),
): TireSetSummary {
  const vehicle = dataset.vehicles.find((candidate) => candidate.id === vehicleId);
  const active = dataset.tires.filter(
    (tire) => tire.vehicleId === vehicleId && tire.status === "active",
  );
  const positions = getCurrentTirePositions(dataset.tires, vehicleId);
  const calculations = active.map((tire) =>
    calculateTire(
      tire,
      { currentOdometer: vehicle?.currentOdometer ?? null },
      currentDate,
      undefined,
      tireUsageKm(dataset, tire, vehicle?.currentOdometer ?? null),
    ),
  );

  const averageHealth =
    calculations.length === 0
      ? 0
      : Math.round(
          calculations.reduce((sum, calc) => sum + calc.healthPercentage, 0) /
            calculations.length,
        );
  const worstHealth =
    calculations.length === 0
      ? 0
      : Math.min(...calculations.map((calc) => calc.healthPercentage));

  const lastRotation = dataset.tireEvents
    .filter((event) => event.vehicleId === vehicleId && event.eventType === "rotation")
    .sort((a, b) => (a.eventDate < b.eventDate ? 1 : a.eventDate > b.eventDate ? -1 : 0))[0];

  const healthStatus =
    calculations.length === 0
      ? "healthy"
      : calculations.reduce<TireCalculation["healthStatus"]>(
          (worst, calc) => worseStatus(worst, calc.healthStatus),
          "healthy",
        );

  let summary = "لاستیکی ثبت نشده است";
  if (active.length > 0) {
    if (healthStatus === "overdue") summary = "نیاز به تعویض فوری";
    else if (healthStatus === "due") summary = "زمان تعویض نزدیک است";
    else if (healthStatus === "due_soon") summary = "نیاز به بررسی";
    else summary = "وضعیت مناسب";
  }

  return {
    activeTires: active.length,
    vehicleTires: active.filter((tire) => tire.currentPosition !== "spare").length,
    spareTire: positions.spare,
    averageHealth,
    worstHealth,
    healthStatus,
    lastRotationDate: lastRotation?.eventDate ?? null,
    summary,
  };
}

function worseStatus(
  a: TireCalculation["healthStatus"],
  b: TireCalculation["healthStatus"],
): TireCalculation["healthStatus"] {
  const rank = { healthy: 0, due_soon: 1, due: 2, overdue: 3 } as const;
  return rank[b] > rank[a] ? b : a;
}

/* ------------------------------------------------------------------------- */
/* Installation                                                              */
/* ------------------------------------------------------------------------- */

export interface InstallTireParams {
  vehicleId: string;
  brand: string;
  model: string | null;
  dotCode: string | null;
  installationDate: string;
  installationOdometer: number;
  purchasePrice: number | null;
  /** Expected tread life of this tire in km; null = app default. */
  expectedLifespanKm?: number | null;
  /** New or used; absent = new. */
  condition?: TireCondition;
  /** Earlier kilometers of a used tire (optional). */
  previousKilometers?: number | null;
  position: TirePosition;
  notes: string;
}

/** Shared check of the wear state and its optional earlier kilometers. */
export function conditionErrors(
  condition: TireCondition,
  previousKilometers: number | null | undefined,
): string[] {
  if (condition !== "used" || previousKilometers == null) return [];
  if (!Number.isFinite(previousKilometers) || previousKilometers < 0) {
    return ["کیلومتر کارکرد قبلی معتبر نیست"];
  }
  return [];
}

export function validateTireInstallation(
  dataset: Dataset,
  params: InstallTireParams,
): string[] {
  const errors: string[] = [];
  if (params.brand.trim() === "") errors.push("برند لاستیک الزامی است");
  if (!Number.isFinite(params.installationOdometer) || params.installationOdometer < 0) {
    errors.push("کیلومتر نصب معتبر نیست");
  }
  if (params.dotCode != null && !/^\d{4}$/.test(params.dotCode)) {
    errors.push("کد DOT باید چهار رقم باشد");
  }
  if (
    params.expectedLifespanKm != null &&
    (!Number.isFinite(params.expectedLifespanKm) || params.expectedLifespanKm <= 0)
  ) {
    errors.push("کارکرد تخمینی باید عددی مثبت باشد");
  }
  errors.push(
    ...conditionErrors(
      normalizeCondition(params.condition),
      params.previousKilometers,
    ),
  );
  if (!isPositionAvailable(dataset.tires, params.vehicleId, params.position)) {
    errors.push(
      `موقعیت ${getTirePositionDisplayName(params.position)} قبلاً اشغال شده است`,
    );
  }
  return errors;
}

/** Adds a new tire and its purchase+installation event to the draft. */
export function installTire(
  draft: Dataset,
  params: InstallTireParams,
): { tire: Tire; event: TireEvent } {
  const errors = validateTireInstallation(draft, params);
  if (errors.length > 0) throw new Error(errors.join("؛ "));

  const now = new Date().toISOString();
  const tire: Tire = {
    id: createId(),
    vehicleId: params.vehicleId,
    brand: params.brand.trim(),
    model: params.model?.trim() || null,
    dotCode: params.dotCode?.trim() || null,
    installationDate: params.installationDate,
    installationOdometer: params.installationOdometer,
    purchasePrice: params.purchasePrice,
    expectedLifespanKm: normalizeLifespan(params.expectedLifespanKm),
    condition: normalizeCondition(params.condition),
    previousKilometers: normalizePreviousKilometers(
      normalizeCondition(params.condition),
      params.previousKilometers,
    ),
    currentPosition: params.position,
    status: "active",
    notes: params.notes.trim(),
    createdAt: now,
    updatedAt: now,
  };

  const event: TireEvent = {
    id: createId(),
    vehicleId: params.vehicleId,
    eventType: "purchase_install",
    eventDate: params.installationDate,
    odometerAtEvent: params.installationOdometer,
    notes:
      params.notes.trim() ||
      `نصب لاستیک ${tire.brand}${tire.model ? ` ${tire.model}` : ""}`,
    totalCost: params.purchasePrice,
    createdAt: now,
  };

  draft.tires.push(tire);
  draft.tireEvents.push(event);
  draft.tireEventItems.push({
    id: createId(),
    tireEventId: event.id,
    tireId: tire.id,
    fromPosition: null,
    toPosition: params.position,
    newTireId: null,
    newStatus: null,
    individualCost: params.purchasePrice,
    createdAt: now,
  });

  return { tire, event };
}

/* ------------------------------------------------------------------------- */
/* Paired installation (one axle)                                            */
/* ------------------------------------------------------------------------- */

export interface InstallTirePairParams {
  vehicleId: string;
  brand: string;
  model: string | null;
  dotCode: string | null;
  installationDate: string;
  installationOdometer: number;
  /** Total price paid for BOTH tires; each tire gets half of it. */
  totalPrice: number | null;
  expectedLifespanKm?: number | null;
  condition?: TireCondition;
  previousKilometers?: number | null;
  /** The two positions of one axle, e.g. front_left + front_right. */
  positions: TirePosition[];
  notes: string;
}

/**
 * Records two identical tires of one axle in ONE atomic event.
 *
 * Both tires are separate rows with their own id, position, status, price and
 * history; the purchase event is shared and appears once in the set history.
 * If a position already holds an active tire, that tire leaves the cycle in
 * the same event (facts and history kept), exactly like a replacement.
 */
export function installTirePair(
  draft: Dataset,
  params: InstallTirePairParams,
): { tires: Tire[]; event: TireEvent; replaced: Tire[] } {
  const errors: string[] = [];
  if (params.brand.trim() === "") errors.push("برند لاستیک الزامی است");
  if (!Number.isFinite(params.installationOdometer) || params.installationOdometer < 0) {
    errors.push("کیلومتر نصب معتبر نیست");
  }
  if (params.dotCode != null && !/^\d{4}$/.test(params.dotCode)) {
    errors.push("کد DOT باید چهار رقم باشد");
  }
  if (
    params.expectedLifespanKm != null &&
    (!Number.isFinite(params.expectedLifespanKm) || params.expectedLifespanKm <= 0)
  ) {
    errors.push("کارکرد تخمینی باید عددی مثبت باشد");
  }
  if (
    params.totalPrice != null &&
    (!Number.isFinite(params.totalPrice) || params.totalPrice < 0)
  ) {
    errors.push("قیمت کل خرید معتبر نیست");
  }
  const condition = normalizeCondition(params.condition);
  errors.push(...conditionErrors(condition, params.previousKilometers));
  if (params.positions.length !== 2) {
    errors.push("ثبت جفتی به دو موقعیت نیاز دارد");
  }
  if (params.positions[0] === params.positions[1]) {
    errors.push("دو لاستیک باید در دو موقعیت جداگانه نصب شوند");
  }
  if (errors.length > 0) throw new Error(errors.join("؛ "));

  const now = new Date().toISOString();
  const perTirePrice =
    params.totalPrice != null ? Math.round(params.totalPrice / 2) : null;
  const previousKilometers = normalizePreviousKilometers(
    condition,
    params.previousKilometers,
  );
  const brand = params.brand.trim();
  const model = params.model?.trim() || null;
  const event: TireEvent = {
    id: createId(),
    vehicleId: params.vehicleId,
    eventType: "purchase_install",
    eventDate: params.installationDate,
    odometerAtEvent: params.installationOdometer,
    notes:
      params.notes.trim() ||
      `نصب جفتی لاستیک ${brand}${model ? ` ${model}` : ""}`,
    totalCost: params.totalPrice,
    createdAt: now,
  };
  draft.tireEvents.push(event);

  const tires: Tire[] = [];
  for (const position of params.positions) {
    const tire: Tire = {
      id: createId(),
      vehicleId: params.vehicleId,
      brand,
      model,
      dotCode: params.dotCode?.trim() || null,
      installationDate: params.installationDate,
      installationOdometer: params.installationOdometer,
      purchasePrice: perTirePrice,
      expectedLifespanKm: normalizeLifespan(params.expectedLifespanKm),
      condition,
      previousKilometers,
      currentPosition: position,
      status: "active",
      notes: params.notes.trim(),
      createdAt: now,
      updatedAt: now,
    };
    draft.tires.push(tire);
    tires.push(tire);
    draft.tireEventItems.push({
      id: createId(),
      tireEventId: event.id,
      tireId: tire.id,
      fromPosition: null,
      toPosition: position,
      newTireId: null,
      newStatus: null,
      individualCost: perTirePrice,
      createdAt: now,
    });
  }

  const replaced: Tire[] = [];

  // Occupied positions: the old tire leaves the cycle in the same event.
  for (const oldTire of draft.tires.filter(
    (candidate) =>
      candidate.vehicleId === params.vehicleId &&
      candidate.status === "active" &&
      !tires.includes(candidate) &&
      params.positions.includes(candidate.currentPosition),
  )) {
    const newTire = tires.find(
      (tire) => tire.currentPosition === oldTire.currentPosition,
    )!;
    const fromPosition = oldTire.currentPosition;
    oldTire.status = "inactive";
    oldTire.updatedAt = now;
    replaced.push(oldTire);
    draft.tireEventItems.push({
      id: createId(),
      tireEventId: event.id,
      tireId: oldTire.id,
      fromPosition,
      toPosition: null,
      newTireId: newTire.id,
      newStatus: "inactive",
      individualCost: null,
      createdAt: now,
    });
  }
  releaseTireReminders(draft, replaced);

  return { tires, event, replaced };
}

/* ------------------------------------------------------------------------- */
/* Edit                                                                      */
/* ------------------------------------------------------------------------- */

/** Fields of a tire a user may correct after installation. */
export interface EditTireParams {
  tireId: string;
  brand: string;
  model: string | null;
  dotCode: string | null;
  installationDate: string;
  installationOdometer: number;
  purchasePrice: number | null;
  /** Expected tread life of this tire in km; null = app default. */
  expectedLifespanKm?: number | null;
  /** New or used; absent = keep the stored value. */
  condition?: TireCondition;
  /** Earlier kilometers of a used tire. */
  previousKilometers?: number | null;
  notes: string;
}

/**
 * Corrects the informational fields of a tire.
 *
 * It never writes an event, never moves the tire and never touches its
 * history items, so position history and the "one event per rotation" rule
 * stay intact.
 */
export function editTire(draft: Dataset, params: EditTireParams): Tire {
  const tire = draft.tires.find((candidate) => candidate.id === params.tireId);
  if (!tire) throw new Error("لاستیک یافت نشد");

  const errors: string[] = [];
  if (params.brand.trim() === "") errors.push("برند لاستیک الزامی است");
  if (!Number.isFinite(params.installationOdometer) || params.installationOdometer < 0) {
    errors.push("کیلومتر نصب معتبر نیست");
  }
  if (params.installationDate.trim() === "") errors.push("تاریخ نصب الزامی است");
  if (params.dotCode != null && !/^\d{4}$/.test(params.dotCode)) {
    errors.push("کد DOT باید چهار رقم باشد");
  }
  if (
    params.expectedLifespanKm != null &&
    (!Number.isFinite(params.expectedLifespanKm) || params.expectedLifespanKm <= 0)
  ) {
    errors.push("کارکرد تخمینی باید عددی مثبت باشد");
  }
  const condition = normalizeCondition(params.condition ?? tire.condition);
  errors.push(...conditionErrors(condition, params.previousKilometers));
  if (errors.length > 0) throw new Error(errors.join("؛ "));

  tire.condition = condition;
  tire.previousKilometers = normalizePreviousKilometers(
    condition,
    params.previousKilometers,
  );
  tire.brand = params.brand.trim();
  tire.model = params.model?.trim() || null;
  tire.dotCode = params.dotCode?.trim() || null;
  tire.installationDate = params.installationDate;
  tire.installationOdometer = params.installationOdometer;
  tire.purchasePrice = params.purchasePrice;
  tire.expectedLifespanKm = normalizeLifespan(params.expectedLifespanKm);
  tire.notes = params.notes.trim();
  tire.updatedAt = new Date().toISOString();
  return tire;
}

/* ------------------------------------------------------------------------- */
/* Rotation / move                                                           */
/* ------------------------------------------------------------------------- */

export interface RotateTiresParams {
  vehicleId: string;
  pattern: RotationPattern;
  /** Required for pattern "manual"; ignored otherwise. */
  assignments?: TirePositionAssignment[];
  eventDate: string;
  odometerAtEvent: number;
  notes: string;
}

/** Resolves and validates the assignments of a rotation. */
export function resolveRotationAssignments(
  dataset: Dataset,
  params: RotateTiresParams,
): TirePositionAssignment[] {
  const positions = getCurrentTirePositions(dataset.tires, params.vehicleId);
  const assignments =
    params.pattern === "manual"
      ? params.assignments ?? []
      : generateRotationAssignments(positions, params.pattern);

  if (assignments.length === 0) throw new Error("هیچ لاستیکی برای جابه‌جایی انتخاب نشده است");

  for (const assignment of assignments) {
    const tire = dataset.tires.find((candidate) => candidate.id === assignment.tireId);
    if (!tire) throw new Error("لاستیک انتخاب‌شده یافت نشد");
    if (tire.vehicleId !== params.vehicleId) throw new Error("لاستیک متعلق به این خودرو نیست");
    if (tire.status !== "active") throw new Error("لاستیک غیرفعال قابل جابه‌جایی نیست");
    if (tire.currentPosition !== assignment.fromPosition) {
      throw new Error(`موقعیت فعلی لاستیک ${tire.brand} تغییر کرده است`);
    }
  }

  const validation = validatePositionAssignments(
    dataset.tires,
    params.vehicleId,
    assignments,
  );
  if (!validation.valid) throw new Error(validation.errors.join("؛ "));

  return assignments;
}

/** Records one shared rotation event and moves every participating tire. */
export function rotateTires(
  draft: Dataset,
  params: RotateTiresParams,
): { event: TireEvent; assignments: TirePositionAssignment[] } {
  const assignments = resolveRotationAssignments(draft, params);
  const event = writeRotationEvent(
    draft,
    params.vehicleId,
    assignments,
    params.eventDate,
    params.odometerAtEvent,
    params.notes || `جابه‌جایی ${assignments.length} لاستیک`,
  );
  return { event, assignments };
}

/** Moves one active tire (recorded as a one-item rotation event). */
export function moveTire(
  draft: Dataset,
  params: {
    tireId: string;
    toPosition: TirePosition;
    eventDate: string;
    odometerAtEvent: number;
    notes: string;
  },
): { event: TireEvent } {
  const tire = draft.tires.find((candidate) => candidate.id === params.tireId);
  if (!tire) throw new Error("لاستیک یافت نشد");
  if (tire.status !== "active") throw new Error("فقط لاستیک فعال قابل جابه‌جایی است");
  if (tire.currentPosition === params.toPosition) {
    throw new Error("لاستیک از قبل در این موقعیت است");
  }

  const assignments: TirePositionAssignment[] = [
    {
      tireId: tire.id,
      fromPosition: tire.currentPosition,
      toPosition: params.toPosition,
    },
  ];
  const validation = validatePositionAssignments(draft.tires, tire.vehicleId, assignments);
  if (!validation.valid) throw new Error(validation.errors.join("؛ "));

  const event = writeRotationEvent(
    draft,
    tire.vehicleId,
    assignments,
    params.eventDate,
    params.odometerAtEvent,
    params.notes ||
      `جابه‌جایی به ${getTirePositionDisplayName(params.toPosition)}`,
  );
  return { event };
}

function writeRotationEvent(
  draft: Dataset,
  vehicleId: string,
  assignments: TirePositionAssignment[],
  eventDate: string,
  odometerAtEvent: number,
  notes: string,
): TireEvent {
  const now = new Date().toISOString();
  const event: TireEvent = {
    id: createId(),
    vehicleId,
    eventType: "rotation",
    eventDate,
    odometerAtEvent,
    notes,
    totalCost: null,
    createdAt: now,
  };

  draft.tireEvents.push(event);
  for (const assignment of assignments) {
    const tire = draft.tires.find((candidate) => candidate.id === assignment.tireId);
    if (!tire) continue;
    tire.currentPosition = assignment.toPosition;
    tire.updatedAt = now;
    draft.tireEventItems.push({
      id: createId(),
      tireEventId: event.id,
      tireId: tire.id,
      fromPosition: assignment.fromPosition,
      toPosition: assignment.toPosition,
      newTireId: null,
      newStatus: null,
      individualCost: null,
      createdAt: now,
    });
  }
  return event;
}

/* ------------------------------------------------------------------------- */
/* Replacement                                                               */
/* ------------------------------------------------------------------------- */

export interface ReplaceTiresParams {
  vehicleId: string;
  replacements: TireReplacement[];
  eventDate: string;
  odometerAtEvent: number;
  totalCost: number | null;
  notes: string;
}

/** Validates the facts of one new tire (install or replacement). */
export function newTireErrors(newTire: NewTireInfo): string[] {
  const errors: string[] = [];
  if (newTire.brand.trim() === "") errors.push("برند لاستیک جدید الزامی است");
  if (newTire.dotCode != null && !/^\d{4}$/.test(newTire.dotCode)) {
    errors.push("کد DOT باید چهار رقم باشد");
  }
  if (
    newTire.expectedLifespanKm != null &&
    (!Number.isFinite(newTire.expectedLifespanKm) || newTire.expectedLifespanKm <= 0)
  ) {
    errors.push("کارکرد تخمینی باید عددی مثبت باشد");
  }
  errors.push(
    ...conditionErrors(normalizeCondition(newTire.condition), newTire.previousKilometers),
  );
  return errors;
}

/** Validates a 1/2/4-tire replacement before anything is written. */
export function validateReplacement(
  dataset: Dataset,
  params: ReplaceTiresParams,
): string[] {
  const errors: string[] = [];
  const selectedIds = params.replacements.map((entry) => entry.oldTireId);

  if (params.replacements.length === 0) {
    errors.push("هیچ لاستیکی برای جایگزینی انتخاب نشده است");
  }

  const targetPositions: TirePosition[] = [];
  for (const entry of params.replacements) {
    const oldTire = dataset.tires.find((tire) => tire.id === entry.oldTireId);
    if (!oldTire) {
      errors.push("لاستیک قدیمی یافت نشد");
      continue;
    }
    if (oldTire.vehicleId !== params.vehicleId) {
      errors.push("لاستیک متعلق به این خودرو نیست");
      continue;
    }
    if (oldTire.status !== "active") {
      errors.push(`لاستیک ${oldTire.brand} غیرفعال است`);
      continue;
    }
    errors.push(...newTireErrors(entry.newTire));
    targetPositions.push(oldTire.currentPosition);
  }

  // Every new tire takes its OLD tire's position; those must be unique and
  // must not be occupied by an active tire that is not being replaced.
  const duplicate = targetPositions.find(
    (position, index) => targetPositions.indexOf(position) !== index,
  );
  if (duplicate) errors.push("دو لاستیک جدید برای یک موقعیت انتخاب شده‌اند");

  for (const position of targetPositions) {
    if (!isPositionAvailable(dataset.tires, params.vehicleId, position, selectedIds)) {
      errors.push(`موقعیت ${getTirePositionDisplayName(position)} اشغال شده است`);
    }
  }

  // At most one spare: only ONE active tire may sit in the spare slot. New
  // tires take the old tire's position, so this is checked by the position
  // availability rule above.

  // A paired entry repeats the same new-tire checks; report each reason once.
  return [...new Set(errors)];
}

/**
 * Replaces 1, 2 or 4 tires in one atomic event. Every old tire leaves the use
 * cycle (status inactive, facts and history kept) and its new tire takes the
 * same position.
 */
export function replaceTires(
  draft: Dataset,
  params: ReplaceTiresParams,
): { event: TireEvent; newTires: Tire[]; oldTires: Tire[] } {
  const errors = validateReplacement(draft, params);
  if (errors.length > 0) throw new Error(errors.join("؛ "));

  const now = new Date().toISOString();
  const event: TireEvent = {
    id: createId(),
    vehicleId: params.vehicleId,
    eventType: "replacement",
    eventDate: params.eventDate,
    odometerAtEvent: params.odometerAtEvent,
    notes: params.notes.trim() || `جایگزینی ${params.replacements.length} لاستیک`,
    totalCost: params.totalCost,
    createdAt: now,
  };
  draft.tireEvents.push(event);

  const newTires: Tire[] = [];
  const oldTires: Tire[] = [];

  for (const entry of params.replacements) {
    const oldTire = draft.tires.find((tire) => tire.id === entry.oldTireId)!;
    const position = oldTire.currentPosition;
    oldTires.push(oldTire);

    const newTire: Tire = {
      id: createId(),
      vehicleId: params.vehicleId,
      brand: entry.newTire.brand.trim(),
      model: entry.newTire.model?.trim() || null,
      dotCode: entry.newTire.dotCode?.trim() || null,
      installationDate: params.eventDate,
      installationOdometer: params.odometerAtEvent,
      purchasePrice: entry.newTire.purchasePrice,
      expectedLifespanKm: normalizeLifespan(entry.newTire.expectedLifespanKm),
      condition: normalizeCondition(entry.newTire.condition),
      previousKilometers: normalizePreviousKilometers(
        normalizeCondition(entry.newTire.condition),
        entry.newTire.previousKilometers,
      ),
      currentPosition: position,
      status: "active",
      notes: entry.newTire.notes.trim(),
      createdAt: now,
      updatedAt: now,
    };
    newTires.push(newTire);
    draft.tires.push(newTire);

    // The old tire leaves the use cycle. Its position and history stay on
    // record, but only active tires occupy positions.
    oldTire.status = "inactive";
    oldTire.updatedAt = now;

    draft.tireEventItems.push({
      id: createId(),
      tireEventId: event.id,
      tireId: oldTire.id,
      fromPosition: position,
      toPosition: null,
      newTireId: newTire.id,
      newStatus: "inactive",
      individualCost: null,
      createdAt: now,
    });

    draft.tireEventItems.push({
      id: createId(),
      tireEventId: event.id,
      tireId: newTire.id,
      fromPosition: null,
      toPosition: position,
      newTireId: null,
      newStatus: null,
      individualCost: entry.newTire.purchasePrice,
      createdAt: now,
    });
  }

  // An inactive tire can no longer receive a reminder. Clear the link so no
  // reminder is left pointing at a tire outside the use cycle.
  releaseTireReminders(draft, oldTires.filter((tire) => tire.status !== "active"));

  return { event, newTires, oldTires };
}

/* ------------------------------------------------------------------------- */
/* Deactivation / reactivation                                               */
/* ------------------------------------------------------------------------- */

/**
 * Takes one tire out of the use cycle. Its position is no longer shown on the
 * car and the tire cannot be rotated or replaced until it comes back.
 */
export function deactivateTire(
  draft: Dataset,
  params: {
    tireId: string;
    eventDate: string;
    odometerAtEvent: number;
    notes: string;
  },
): { event: TireEvent } {
  const tire = draft.tires.find((candidate) => candidate.id === params.tireId);
  if (!tire) throw new Error("لاستیک یافت نشد");
  if (tire.status !== "active") throw new Error("این لاستیک از قبل غیرفعال است");

  const now = new Date().toISOString();
  const event: TireEvent = {
    id: createId(),
    vehicleId: tire.vehicleId,
    eventType: "retire",
    eventDate: params.eventDate,
    odometerAtEvent: params.odometerAtEvent,
    notes: params.notes.trim() || "غیرفعال کردن لاستیک",
    totalCost: null,
    createdAt: now,
  };
  draft.tireEvents.push(event);
  draft.tireEventItems.push({
    id: createId(),
    tireEventId: event.id,
    tireId: tire.id,
    fromPosition: tire.currentPosition,
    toPosition: null,
    newTireId: null,
    newStatus: "inactive",
    individualCost: null,
    createdAt: now,
  });

  tire.status = "inactive";
  tire.updatedAt = now;
  releaseTireReminders(draft, [tire]);

  return { event };
}

/**
 * Puts an inactive tire back into the use cycle at a chosen position.
 *
 * The re-installation is a new event. The FIRST installation date and
 * odometer are kept unchanged, and the tire's history stays as it was.
 *
 * A chosen position may already hold an active tire. That tire then leaves
 * the cycle in the same event (like a replacement): its data and history
 * stay, so one position never holds two active tires.
 */
export function reactivateTire(
  draft: Dataset,
  params: {
    tireId: string;
    position: TirePosition;
    eventDate: string;
    odometerAtEvent: number;
    notes: string;
  },
): { event: TireEvent } {
  const tire = draft.tires.find((candidate) => candidate.id === params.tireId);
  if (!tire) throw new Error("لاستیک یافت نشد");
  if (tire.status !== "inactive") throw new Error("این لاستیک غیرفعال نیست");
  const occupant =
    draft.tires.find(
      (candidate) =>
        candidate.id !== tire.id &&
        candidate.vehicleId === tire.vehicleId &&
        candidate.status === "active" &&
        candidate.currentPosition === params.position,
    ) ?? null;

  const now = new Date().toISOString();
  const event: TireEvent = {
    id: createId(),
    vehicleId: tire.vehicleId,
    eventType: "reactivate",
    eventDate: params.eventDate,
    odometerAtEvent: params.odometerAtEvent,
    notes:
      params.notes.trim() ||
      `نصب مجدد در ${getTirePositionDisplayName(params.position)}`,
    totalCost: null,
    createdAt: now,
  };
  draft.tireEvents.push(event);
  draft.tireEventItems.push({
    id: createId(),
    tireEventId: event.id,
    tireId: tire.id,
    fromPosition: null,
    toPosition: params.position,
    newTireId: null,
    newStatus: "active",
    individualCost: null,
    createdAt: now,
  });

  tire.status = "active";
  tire.currentPosition = params.position;
  tire.updatedAt = now;

  if (occupant) {
    // Same rule as a replacement: the old tire leaves the cycle, keeps its
    // facts and history, and leaves the slot free for the restored tire.
    occupant.status = "inactive";
    occupant.updatedAt = now;
    draft.tireEventItems.push({
      id: createId(),
      tireEventId: event.id,
      tireId: occupant.id,
      fromPosition: params.position,
      toPosition: null,
      newTireId: tire.id,
      newStatus: "inactive",
      individualCost: null,
      createdAt: now,
    });
    releaseTireReminders(draft, [occupant]);
  }

  return { event };
}

/**
 * Permanently removes one tire and everything that belongs only to it.
 *
 * Its tire-event items are dropped, the shared events that become empty are
 * dropped too (events that still carry other tires stay intact), and any
 * reminder linked to the tire is removed. Facts of other tires are untouched.
 */
export function deleteTire(
  draft: Dataset,
  arg: string | { tireId: string },
): void {
  const tireId = typeof arg === "string" ? arg : arg.tireId;
  const tire = draft.tires.find((candidate) => candidate.id === tireId);
  if (!tire) throw new Error("لاستیک یافت نشد");

  // Drop reminders linked to this tire.
  draft.reminders = draft.reminders.filter((reminder) => reminder.tireId !== tireId);

  // Drop this tire's items and remember which events they belonged to.
  const touchedEvents = new Set(
    draft.tireEventItems
      .filter((item) => item.tireId === tireId)
      .map((item) => item.tireEventId),
  );
  draft.tireEventItems = draft.tireEventItems.filter((item) => item.tireId !== tireId);

  // An event with no remaining items is meaningless; drop it. Events that
  // still carry other tires stay on record.
  draft.tireEvents = draft.tireEvents.filter((event) => {
    if (!touchedEvents.has(event.id)) return true;
    return draft.tireEventItems.some((item) => item.tireEventId === event.id);
  });

  draft.tires = draft.tires.filter((candidate) => candidate.id !== tireId);
}

/** Disables and detaches reminders linked to tires that left the cycle. */
function releaseTireReminders(draft: Dataset, tires: Tire[]): void {
  const ids = new Set(tires.map((tire) => tire.id));
  for (const reminder of draft.reminders) {
    if (reminder.tireId != null && ids.has(reminder.tireId)) {
      reminder.tireId = null;
      reminder.enabled = false;
      reminder.updatedAt = new Date().toISOString();
    }
  }
}

/* ------------------------------------------------------------------------- */
/* History helpers                                                           */
/* ------------------------------------------------------------------------- */

/** Events of one tire, newest first, with only that tire's own item. */
export function tireHistory(dataset: Dataset, tireId: string) {
  return dataset.tireEventItems
    .filter((item) => item.tireId === tireId)
    .map((item) => {
      const event = dataset.tireEvents.find((candidate) => candidate.id === item.tireEventId);
      return event ? { event, item } : null;
    })
    .filter((entry): entry is { event: TireEvent; item: TireEventItem } => entry !== null)
    .sort((a, b) =>
      a.event.eventDate === b.event.eventDate
        ? a.event.createdAt < b.event.createdAt
          ? 1
          : -1
        : a.event.eventDate < b.event.eventDate
          ? 1
          : -1,
    );
}

/** Every shared event of the vehicle, newest first — each event ONCE. */
export function vehicleTireHistory(dataset: Dataset, vehicleId: string): TireEvent[] {
  return dataset.tireEvents
    .filter((event) => event.vehicleId === vehicleId)
    .sort((a, b) =>
      a.eventDate === b.eventDate
        ? a.createdAt < b.createdAt
          ? 1
          : -1
        : a.eventDate < b.eventDate
          ? 1
          : -1,
    );
}
