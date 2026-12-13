/**
 * Tire Management System Types for CarBook
 *
 * A tire is an independent entity with its own identity and history. The
 * vehicle position is only its CURRENT location: the same tire keeps its id
 * and installation facts when it moves from one wheel to another or to the
 * spare slot.
 */

/** The five positions. Each position holds at most one ACTIVE tire. */
export type TirePosition =
  | "front_left"
  | "front_right"
  | "rear_left"
  | "rear_right"
  | "spare";

/**
 * Lifecycle status, independent of the position:
 * - active: in the use cycle (on the vehicle or in the spare slot)
 * - inactive: temporarily out of the cycle; facts and history are kept and
 *   the tire can be reactivated into any free position
 */
export type TireStatus = "active" | "inactive";

/** Wear state of the tire when it was recorded, independent of status. */
export type TireCondition = "new" | "used";

/**
 * Shared event types. One event row describes a multi-tire operation once;
 * its per-tire details live in tireEventItems.
 *
 * "retire" is the deactivation event (out of the use cycle);
 * "reactivate" puts an inactive tire back into a position.
 */
export type TireEventType =
  | "purchase_install"
  | "rotation"
  | "replacement"
  | "retire"
  | "reactivate";

/** Supported rotation patterns (manual assignments are sent separately). */
export type RotationPattern = "front_to_rear" | "cross" | "manual";

/** Independent tire entity. */
export interface Tire {
  id: string;
  vehicleId: string;

  brand: string;
  model: string | null;
  /** Four-digit DOT week/year code, e.g. "3224". Optional. */
  dotCode: string | null;

  /** First installation facts — never changed by rotations, deactivation or
   * reactivation. */
  installationDate: string; // "yyyy-mm-dd"
  installationOdometer: number;
  purchasePrice: number | null;
  /** Expected tread life of THIS tire in km (health estimate). Independent
   * of position and rotation. Null/absent = the default lifespan. */
  expectedLifespanKm?: number | null;

  /** New or used when recorded; used tires may carry earlier kilometers. */
  condition: TireCondition;
  /** Kilometers the tire had already covered before it was recorded (used
   * tires only). Counts toward usage and health. */
  previousKilometers: number | null;

  /** Current location and lifecycle state. */
  currentPosition: TirePosition;
  status: TireStatus;

  notes: string;
  createdAt: string; // ISO datetime
  updatedAt: string; // ISO datetime
}

/** One shared event (purchase, rotation, replacement, deactivation…). */
export interface TireEvent {
  id: string;
  vehicleId: string;
  eventType: TireEventType;
  eventDate: string; // "yyyy-mm-dd"
  odometerAtEvent: number;
  notes: string;
  totalCost: number | null;
  createdAt: string;
}

/** Per-tire details of a shared event. */
export interface TireEventItem {
  id: string;
  tireEventId: string;
  tireId: string;

  /** Position before / after this event (null = not applicable). */
  fromPosition: TirePosition | null;
  toPosition: TirePosition | null;

  /** Set on the old tire's item in a replacement. */
  newTireId: string | null;

  /** New lifecycle status (deactivation / replacement). */
  newStatus: TireStatus | null;

  individualCost: number | null;
  createdAt: string;
}

/** Calculated health / usage values (never persisted). */
export interface TireHealth {
  kilometersUsed: number;
  healthPercentage: number;
  estimatedRemainingKm: number | null;
  suggestedReplacementDate: string | null;
  suggestedReplacementOdometer: number | null;
  healthStatus: "healthy" | "due_soon" | "due" | "overdue";
}

/** Current occupant of every position. */
export interface CurrentTirePositions {
  front_left: Tire | null;
  front_right: Tire | null;
  rear_left: Tire | null;
  rear_right: Tire | null;
  spare: Tire | null;
}

/** One tire's target position in a rotation. */
export interface TirePositionAssignment {
  tireId: string;
  fromPosition: TirePosition;
  toPosition: TirePosition;
}

/** New tire facts captured by an installation or replacement. */
export interface NewTireInfo {
  brand: string;
  model: string | null;
  dotCode: string | null;
  purchasePrice: number | null;
  expectedLifespanKm?: number | null;
  /** New or used; absent = new. */
  condition?: TireCondition;
  /** Kilometers already covered before recording (used tires). */
  previousKilometers?: number | null;
  notes: string;
}

/** Input for the replacement operation (one entry per replaced tire). */
export interface TireReplacement {
  oldTireId: string;
  newTire: NewTireInfo;
}

/** Calculated values for one tire, used by the UI. */
export interface TireCalculation extends TireHealth {
  tire: Tire;
  /** Lifespan used for this calculation (the tire's own value or default). */
  expectedLifespanKm: number;
  ageInMonths: number;
  /** True when the age is counted from the DOT production date. */
  ageFromProduction: boolean;
  isSpare: boolean;
  isOnVehicle: boolean;
}

/** Aggregate summary for the vehicle's tire set. */
export interface TireSetSummary {
  activeTires: number;
  vehicleTires: number;
  spareTire: Tire | null;
  averageHealth: number;
  worstHealth: number;
  healthStatus: TireHealth["healthStatus"];
  lastRotationDate: string | null;
  summary: string;
}
