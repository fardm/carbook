import { todayIso } from "../domain/calendar";
import { calculateTire, tireUsageKm } from "../domain/tire-calculations";
import type {
  RotationPattern,
  Tire,
  TireCondition,
  TireEvent,
  TirePosition,
  TireReplacement,
  TireCalculation,
} from "../domain/tire-types";
import {
  ALL_TIRE_POSITIONS,
  AXLE_POSITIONS,
  DEFAULT_TIRE_LIFESPAN_KM,
  getTirePositionDisplayName,
  positionChangeLabel,
  tireDisplayCode,
  tireProductionDate,
  type TireAxle,
} from "../domain/tire-utils";
import { t, type MessageKey } from "../i18n";
import {
  createTire,
  createTirePair,
  deactivateVehicleTire,
  deleteTire as deleteInactiveTireService,
  getEventTires,
  getInactiveTiresForVehicle,
  getTireReminder,
  getVehicleTireHistory,
  moveVehicleTire,
  reactivateVehicleTire,
  replaceVehicleTires,
  rotateVehicleTires,
  updateTire,
} from "../services/tire-service";
import { store } from "../state/store";
import { currencyLabel } from "../ui/currency";
import { bindDateFields, commitDateFields, dateFieldHtml } from "../ui/date-field";
import { escHtml } from "../ui/escape";
import { alignFabBar } from "../ui/fab";
import { bindFloatingFields } from "../ui/floating-field";
import { faNum, formatDate, toLatinDigits } from "../ui/format";
import { applyIcons } from "../ui/icons";
import { remindersHash, tireDetailHash, tireIdFromHash } from "../ui/router";

/**
 * Tires view.
 *
 * The list page shows a top-view car schematic with all five slots (the spare
 * sits centered in the trunk), the set actions and the SET-level history — an
 * accordion, closed by default — where every shared event appears exactly
 * once. Each tire opens its own detail page with its private history.
 */

type TireModal =
  | { kind: "install"; position: TirePosition }
  | { kind: "rotate" }
  | { kind: "replace" }
  | { kind: "move"; tireId: string }
  | { kind: "deactivate"; tireId: string }
  | { kind: "reactivate"; tireId: string }
  | { kind: "edit"; tireId: string }
  | null;

interface TiresViewState {
  vehicleId: string | null;
  modal: TireModal;
  formValues: Record<string, string>;
  rotatePattern: RotationPattern;
  replaceSelection: string[];
  /** Replace form mode for two tires of one axle: separate or paired. */
  replacePairMode: boolean;
  /** Manual rotation: the board's planned position for each tire id. */
  manualTargets: Record<string, TirePosition>;
  /** Install form mode: one tire or two identical tires of one axle. */
  installMode: "single" | "pair";
  /** Axle chosen by hand in paired mode; null follows the clicked wheel. */
  pairAxle: TireAxle | null;
  /** Vehicle picker popover is open (same pattern as the services page). */
  vehicleMenuOpen: boolean;
  /** Detail-page Operations menu is open (same pattern as the services page). */
  detailMenuOpen: boolean;
  /** List-page Operations menu is open (rotate/replace). */
  listMenuOpen: boolean;
  /** Inactive-tire row whose Operations menu is open. */
  inactiveMenuTireId: string | null;
  /** Inactive tire awaiting permanent-delete confirmation. */
  inactiveDeleteConfirmId: string | null;
  /** True while a tire save is in flight; blocks a second submit. */
  saving: boolean;
}

const state: TiresViewState = {
  vehicleId: null,
  modal: null,
  formValues: {},
  rotatePattern: "front_to_rear",
  replaceSelection: [],
  replacePairMode: false,
  manualTargets: {},
  installMode: "single",
  pairAxle: null,
  vehicleMenuOpen: false,
  detailMenuOpen: false,
  listMenuOpen: false,
  inactiveMenuTireId: null,
  inactiveDeleteConfirmId: null,
  saving: false,
};

const EVENT_LABELS: Record<TireEvent["eventType"], MessageKey> = {
  purchase_install: "tires.eventPurchase",
  rotation: "tires.eventRotation",
  replacement: "tires.eventReplacement",
  retire: "tires.eventDeactivate",
  reactivate: "tires.eventReactivate",
};

const HEALTH_LABELS: Record<TireCalculation["healthStatus"], MessageKey> = {
  healthy: "tires.healthy",
  due_soon: "tires.dueSoon",
  due: "tires.due",
  overdue: "tires.overdue",
};

const CONDITION_LABELS: Record<TireCondition, MessageKey> = {
  new: "tires.conditionNew",
  used: "tires.conditionUsed",
};

/** Incremented on every mount; a save that finishes after the user left the
 * page must not reopen its form on the next page. */
let activeViewToken = 0;

export function renderTires(container: HTMLElement): () => void {
  activeViewToken += 1;
  state.modal = null;
  state.vehicleMenuOpen = false;
  state.detailMenuOpen = false;
  state.inactiveMenuTireId = null;
  state.inactiveDeleteConfirmId = null;
  state.saving = false;
  state.installMode = "single";
  state.pairAxle = null;
  state.replacePairMode = false;
  state.manualTargets = {};
  const draw = (): void => {
    container.innerHTML = tiresViewHtml();
    bind(container);
    applyIcons();
    bindDateFields(container);
    bindFloatingFields(container);
    alignFabBar();
  };
  draw();
  return store.subscribe(draw);
}

function redraw(container: HTMLElement): void {
  container.innerHTML = tiresViewHtml();
  bind(container);
  applyIcons();
  bindDateFields(container);
  bindFloatingFields(container);
  alignFabBar();
}

/* ------------------------------------------------------------------------- */
/* Page shell                                                                */
/* ------------------------------------------------------------------------- */

function tiresViewHtml(): string {
  const tireId = tireIdFromHash(window.location.hash);
  return `
    <div class="view-stack view-stack--fab">
      ${tireId ? tireDetailHtml(tireId) : tiresListHtml()}
      ${listFabHtml(tireId)}
      ${modalHtml()}
      ${state.inactiveDeleteConfirmId ? inactiveTireDeleteConfirmModalHtml() : ""}
    </div>
  `;
}

function listFabHtml(tireId: string | null): string {
  if (tireId) {
    const tire = store.get().tires.find((candidate) => candidate.id === tireId);
    if (!tire) return "";
    // Mobile anchor of the Operations menu — the SAME markup as the desktop
    // top-bar anchor (shared with the services page pattern). CSS shows
    // exactly one per breakpoint, so there is never a split state.
    const open = state.detailMenuOpen;
    return `
      <div class="fab-bar fab-bar--detail">
        <div class="fab-menu fab-menu--up${open ? " fab-menu--open" : ""}">
          ${tire.status === "active" ? tireOperationsMenuHtml(tire, open) : inactiveTireOperationsMenuHtml(tire, open)}
        </div>
      </div>`;
  }
  const hasVehicle = store.get().vehicles.length > 0;
  const open = state.listMenuOpen;
  return `
    <div class="fab-bar fab-bar--detail tire-fab">
      <div class="fab-menu fab-menu--up${open ? " fab-menu--open" : ""}">
        ${tiresListOperationsMenuHtml(open, hasVehicle)}
      </div>
    </div>
  `;
}

function resolveVehicleId(): string | null {
  const dataset = store.get();
  if (state.vehicleId && dataset.vehicles.some((v) => v.id === state.vehicleId)) {
    return state.vehicleId;
  }
  const defaultId = dataset.settings.defaultVehicleId;
  if (defaultId && dataset.vehicles.some((v) => v.id === defaultId)) return defaultId;
  return dataset.vehicles[0]?.id ?? null;
}

/* ------------------------------------------------------------------------- */
/* List page                                                                 */
/* ------------------------------------------------------------------------- */

function tiresListHtml(): string {
  const dataset = store.get();
  if (dataset.vehicles.length === 0) {
    // Same empty state as the services page: explain the missing vehicle and
    // link to the vehicle page. Nothing else renders without a vehicle.
    return `
      <div class="page-header"><h1 class="view-title">${t("tires.title")}</h1></div>
      <div class="services-toolbar-row">
        <div class="services-toolbar tire-toolbar">${tireVehicleGroupHtml(dataset, null)}</div>
      </div>
      <section class="card services-empty">
        <span class="services-empty__icon" data-icon="car-front"></span>
        <p class="services-empty__text">${t("services.noVehicles")}</p>
        <a class="btn btn--filled" href="#/vehicle">${t("services.goToVehicles")}</a>
      </section>
    `;
  }
  const vehicleId = resolveVehicleId()!;
  state.vehicleId = vehicleId;

  return `
    <div class="page-header">
      <h1 class="view-title">${t("tires.title")}</h1>
    </div>

    <div class="services-toolbar-row">
      <div class="services-toolbar tire-toolbar">
        ${tireVehicleGroupHtml(dataset, vehicleId)}
        <div class="page-header__actions tire-page-actions">
          <div class="fab-menu fab-menu--topbar${state.listMenuOpen ? " fab-menu--open" : ""}">
            ${tiresListOperationsMenuHtml(state.listMenuOpen, true)}
          </div>
        </div>
      </div>
    </div>

    ${carSchematicHtml(vehicleId)}

    ${inactiveTiresHtml(vehicleId)}

    ${accordionHtml(t("tires.setHistory"), setHistoryHtml(vehicleId))}
  `;
}

/** Closes-by-default accordion using the shared card shell. */
function accordionHtml(title: string, bodyHtml: string): string {
  return `
    <section class="card tire-accordion">
      <details class="tire-accordion__details">
        <summary class="tire-accordion__summary">
          <h2 class="card__title">${title}</h2>
          <span class="tire-accordion__chevron" data-icon="chevron-down" aria-hidden="true"></span>
        </summary>
        <div class="tire-accordion__body">${bodyHtml}</div>
      </details>
    </section>
  `;
}

/**
 * Vehicle picker, copied from the services toolbar: a button that opens a
 * popover list. The tire set always belongs to exactly one vehicle, so every
 * action on the page (install, edit, rotate, replace, history, reminder)
 * works on the selected vehicle only.
 *
 * Rendered in the toolbar row under the page title, as its own group next to
 * the action buttons.
 */
function tireVehicleGroupHtml(
  dataset: ReturnType<typeof store.get>,
  selectedId: string | null,
): string {
  const selectedVehicle = dataset.vehicles.find((v) => v.id === selectedId) ?? null;
  const triggerLabel = selectedVehicle
    ? escHtml(selectedVehicle.name)
    : escHtml(t("tires.vehicleLabel"));
  const disabled = dataset.vehicles.length === 0;
  const items = dataset.vehicles
    .map(
      (vehicle) => `
        <button type="button" class="card-menu__item js-tire-vehicle-option"
          data-vehicle-id="${escHtml(vehicle.id)}"
          aria-pressed="${vehicle.id === selectedId}">
          ${escHtml(vehicle.name)}
          ${
            vehicle.id === selectedId
              ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>`
              : ""
          }
        </button>`,
    )
    .join("");
  return `
      <div class="services-toolbar__controls">
        <div class="vehicle-menu${state.vehicleMenuOpen ? " vehicle-menu--open" : ""}">
          ${state.vehicleMenuOpen ? `<div class="card-menu__backdrop js-tire-vehicle-menu-close"></div>` : ""}
          <button type="button" class="btn btn--secondary vehicle-menu__trigger js-tire-vehicle-menu-toggle"
            aria-haspopup="true" aria-expanded="${state.vehicleMenuOpen}"
            aria-label="${escHtml(t("tires.vehicleLabel"))}"
            ${disabled ? "disabled" : ""}>
            <span data-icon="car" aria-hidden="true"></span>
            ${triggerLabel}
            <span class="vehicle-menu__chevron" data-icon="chevron-right" aria-hidden="true"></span>
          </button>
          ${
            state.vehicleMenuOpen
              ? `<div class="card-menu__popover vehicle-menu__popover" role="menu">${items}</div>`
              : ""
          }
        </div>
      </div>
  `;
}

function carSchematicHtml(vehicleId: string): string {
  const dataset = store.get();
  const vehicle = dataset.vehicles.find((v) => v.id === vehicleId)!;
  const positions = positionMap(vehicleId);

  const slot = (position: TirePosition) =>
    tireSlotHtml(position, positions[position], vehicle);

  return `
    <section class="card tire-car-card">
      <h2 class="card__title">${t("tires.carView")}</h2>
      <div class="tire-car">
        <div class="tire-car__body">
          <div class="tire-car__slot tire-car__slot--fl">${slot("front_left")}</div>
          <div class="tire-car__slot tire-car__slot--fr">${slot("front_right")}</div>
          <div class="tire-car__slot tire-car__slot--rl">${slot("rear_left")}</div>
          <div class="tire-car__slot tire-car__slot--rr">${slot("rear_right")}</div>
          <div class="tire-car__trunk">
            <div class="tire-car__spare">${slot("spare")}</div>
          </div>
        </div>
      </div>
    </section>
  `;
}

/**
 * Tires that are out of the use cycle. They keep their facts and history and
 * come back into any free position through فعال‌سازی مجدد.
 */
function inactiveTiresHtml(vehicleId: string): string {
  const inactive = getInactiveTiresForVehicle(vehicleId);
  if (inactive.length === 0) return "";
  // Closed by default; the summary carries the count so the section stays
  // visible without expanding.
  return `
    <details class="card tire-accordion">
      <summary class="tire-accordion__summary">
        <span class="tire-accordion__title">${t("tires.inactiveList")}</span>
        <span class="tire-accordion__count">${faNum(inactive.length)}</span>
        <span class="tire-accordion__chevron" data-icon="chevron-down" aria-hidden="true"></span>
      </summary>
      <div class="tire-accordion__body">
        <p class="tire-muted">${t("tires.inactiveHint")}</p>
        <ul class="item-list">
          ${inactive.map(inactiveTireRowHtml).join("")}
        </ul>
      </div>
    </details>
  `;
}

function inactiveTireRowHtml(tire: Tire): string {
  const name = `${escHtml(tire.brand)}${tire.model ? ` ${escHtml(tire.model)}` : ""}`;
  const condition = t(CONDITION_LABELS[tire.condition ?? "new"]);
  const menuOpen = state.inactiveMenuTireId === tire.id;
  return `
    <li class="item-list__row">
      <a class="item-list__main" href="${tireDetailHash(tire.id)}">
        <span class="item-list__icon" data-icon="tire"></span>
        <div class="item-list__info">
          <div class="item-list__name">${name}</div>
          <div class="item-list__meta">${escHtml(tireDisplayCode(store.get(), tire))} — ${condition}</div>
        </div>
      </a>
      <div class="item-list__actions">
        <div class="card-menu">
          <button type="button" class="btn btn--text js-inactive-operations-toggle js-inactive-menu-toggle js-tire-operations"
            data-id="${escHtml(tire.id)}" aria-haspopup="menu" aria-expanded="${menuOpen}">
            ${t("tires.operations")}
            <span data-icon="chevron-down" aria-hidden="true"></span>
          </button>
          ${menuOpen
            ? `<div class="card-menu__backdrop js-inactive-menu-close"></div>
               <div class="card-menu__popover" role="menu" aria-label="${t("tires.operations")}">
                 <button type="button" class="card-menu__item js-reactivate-tire" role="menuitem" data-id="${escHtml(tire.id)}">
                   <span data-icon="refresh-cw" aria-hidden="true"></span>
                   ${t("tires.reactivate")}
                 </button>
                 <div class="card-menu__divider" role="separator"></div>
                 <button type="button" class="card-menu__item card-menu__item--danger js-delete-inactive-tire js-delete-tire" role="menuitem" data-id="${escHtml(tire.id)}">
                   <span data-icon="trash-2" aria-hidden="true"></span>
                   حذف
                 </button>
               </div>`
            : ""}
        </div>
      </div>
    </li>
  `;
}

function inactiveTireDeleteConfirmModalHtml(): string {
  const tire = store.get().tires.find((candidate) => candidate.id === state.inactiveDeleteConfirmId);
  const name = tire ? `${escHtml(tire.brand)}${tire.model ? ` ${escHtml(tire.model)}` : ""}` : "";
  return `
    <div class="modal-overlay">
      <div class="modal" role="alertdialog" aria-modal="true" aria-label="حذف لاستیک">
        <div class="form">
          <div class="form__title">حذف لاستیک</div>
          <p>آیا از حذف کامل این لاستیک مطمئن هستید؟ ${name}</p>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-inactive-delete-cancel js-cancel-delete-tire js-cancel-delete">انصراف</button>
            <button type="button" class="btn btn--filled btn--danger js-inactive-delete-confirm js-confirm-delete-tire js-confirm-delete" data-tire-id="${escHtml(state.inactiveDeleteConfirmId ?? "")}">حذف</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function positionMap(vehicleId: string): Record<TirePosition, Tire | null> {
  const result: Record<TirePosition, Tire | null> = {
    front_left: null,
    front_right: null,
    rear_left: null,
    rear_right: null,
    spare: null,
  };
  for (const tire of store.get().tires) {
    if (tire.vehicleId === vehicleId && tire.status === "active") {
      result[tire.currentPosition] = tire;
    }
  }
  return result;
}

function tireSlotHtml(
  position: TirePosition,
  tire: Tire | null,
  vehicle: { currentOdometer: number | null },
): string {
  const label = getTirePositionDisplayName(position);
  if (!tire) {
    return `
      <button type="button" class="tire-slot tire-slot--empty js-install-slot"
        data-position="${position}" aria-label="${label} — ${t("tires.addHere")}">
        <span class="tire-slot__position">${label}</span>
        <span class="tire-slot__empty">${t("tires.emptyPosition")}</span>
        <span class="tire-slot__plus" data-icon="plus"></span>
      </button>
    `;
  }
  const calc = calculateTire(
    tire,
    vehicle,
    undefined,
    undefined,
    tireUsageKm(store.get(), tire, vehicle.currentOdometer),
  );
  const name = `${tire.brand}${tire.model ? ` ${tire.model}` : ""}`;
  const ageText = tireAgeText(calc.ageInMonths);
  // The card border shows the health as a ring: 100% turns the whole border.
  const healthPercent = Math.max(0, Math.min(100, Math.round(calc.healthPercentage)));
  return `
    <button type="button" class="tire-slot tire-slot--${calc.healthStatus} js-open-tire"
      style="--tire-health:${healthPercent}"
      data-id="${escHtml(tire.id)}" aria-label="${label} — ${escHtml(name)}">
      <span class="tire-slot__position">${label}</span>
      <span class="tire-slot__brand">${escHtml(name)}</span>
      <span class="tire-slot__age">${ageText}</span>
      <span class="tire-slot__mileage">${faNum(calc.kilometersUsed)} ${t(
        "tires.kmUnit",
      )}</span>
    </button>
  `;
}

/* ------------------------------------------------------------------------- */
/* Set history (each event once)                                             */
/* ------------------------------------------------------------------------- */

function setHistoryHtml(vehicleId: string): string {
  const events = getVehicleTireHistory(vehicleId);
  if (events.length === 0) {
    return `<p class="tire-muted">${t("tires.noHistory")}</p>`;
  }
  return `<ul class="tire-history">${events.map(eventCardHtml).join("")}</ul>`;
}

/** "T-0001 میشلن" — display code plus brand, never the internal UUID. */
function tireHistoryLabel(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire) return escHtml(tireId);
  return `${escHtml(tireDisplayCode(dataset, tire))} ${escHtml(tire.brand)}`;
}

/** Short, one-line description of what happened in one event. */
function tireHistorySummary(event: TireEvent): string {
  const items = getEventTires(event);

  if (event.eventType === "purchase_install") {
    return items.map(({ item }) => tireHistoryLabel(item.tireId)).join("، ");
  }

  if (event.eventType === "replacement") {
    return items
      .flatMap(({ item }) =>
        item.newTireId
          ? [
              `${tireHistoryLabel(item.tireId)} ${t("tires.historyReplacedWith")} ${tireHistoryLabel(
                item.newTireId,
              )} ${t("tires.historyReplaced")}`,
            ]
          : [],
      )
      .join("، ");
  }

  if (event.eventType === "rotation") {
    return items
      .flatMap(({ item }) =>
        item.fromPosition && item.toPosition
          ? [
              `${tireHistoryLabel(item.tireId)}: ${positionChangeLabel(
                item.fromPosition,
                item.toPosition,
              )}`,
            ]
          : [],
      )
      .join("، ");
  }

  // Deactivation / reactivation: the tire and where it sat.
  return items
    .map(({ item }) => {
      const position = item.toPosition ?? item.fromPosition;
      return `${tireHistoryLabel(item.tireId)}${
        position ? ` — ${getTirePositionDisplayName(position)}` : ""
      }`;
    })
    .join("، ");
}

/**
 * One compact history row: date and odometer first, then the operation title,
 * then a short description. Rows are split by a divider, never by a card.
 */
function eventCardHtml(event: TireEvent): string {
  const summary = tireHistorySummary(event);
  return `
    <li class="tire-history__event">
      <div class="tire-muted tire-history__meta">
        ${formatDate(event.eventDate)} · ${faNum(event.odometerAtEvent)} ${t("tires.kmUnit")}
      </div>
      <div class="tire-history__title">
        <span class="tire-event-chip tire-event-chip--${event.eventType}">
          ${t(EVENT_LABELS[event.eventType])}
        </span>
      </div>
      ${summary ? `<p class="tire-history__summary">${summary}</p>` : ""}
    </li>
  `;
}

/* ------------------------------------------------------------------------- */
/* Tire detail                                                               */
/* ------------------------------------------------------------------------- */

function tireDetailHtml(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire) {
    return `
      <div class="page-header"><h1 class="view-title">${t("tires.details")}</h1></div>
      <section class="card services-empty">
        <p class="services-empty__text">${t("tires.noTires")}</p>
        <a class="btn btn--filled" href="#/tires">${t("tires.back")}</a>
      </section>
    `;
  }
  const vehicle = dataset.vehicles.find((v) => v.id === tire.vehicleId);
  // Keep the list page on this tire's vehicle when the user goes back.
  state.vehicleId = tire.vehicleId;
  const calc = calculateTire(
    tire,
    vehicle ?? { currentOdometer: null },
    undefined,
    undefined,
    tireUsageKm(dataset, tire, vehicle?.currentOdometer ?? null),
  );
  const open = state.detailMenuOpen;
  const ageText = tireAgeText(calc.ageInMonths);

  return `
    <div class="detail-topbar">
      <a class="btn btn--text detail-back tire-back-link" href="#/tires">
        <span data-icon="arrow-right" aria-hidden="true"></span>
        <span>${t("tires.back")}</span>
      </a>
      ${
        tire.status === "active"
          ? `<div class="fab-menu fab-menu--topbar${open ? " fab-menu--open" : ""}">
              ${tireOperationsMenuHtml(tire, open)}
            </div>`
          : `<div class="fab-menu fab-menu--topbar${state.detailMenuOpen ? " fab-menu--open" : ""}">
              ${inactiveTireOperationsMenuHtml(tire, state.detailMenuOpen)}
            </div>`
      }
    </div>
    <div class="page-header">
      <h1 class="view-title">${escHtml(tire.brand)}${tire.model ? ` ${escHtml(tire.model)}` : ""}</h1>
    </div>

    <section class="card">
      <div class="tire-health-card__head">
        <h2 class="card__title">${t("tires.healthSection")}</h2>
        <span class="tire-event-chip tire-event-chip--${calc.healthStatus}">${t(
          HEALTH_LABELS[calc.healthStatus],
        )}</span>
      </div>
      <div class="status-grid tire-status-grid">
        <article class="status-card">
          <span class="status-card__icon" data-icon="heart" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("tires.health")}</h3>
          <div class="status-card__value status-card__value--${healthBand(
            calc.healthStatus,
          )}">${faNum(calc.healthPercentage)}<small class="status-card__unit">٪</small></div>
          <div class="health-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"
            aria-valuenow="${calc.healthPercentage}" aria-label="${t("tires.health")}">
            <div class="health-bar__fill health-bar__fill--${healthBand(
              calc.healthStatus,
            )}" style="width: ${calc.healthPercentage}%"></div>
          </div>
        </article>
        <article class="status-card">
          <span class="status-card__icon" data-icon="gauge" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("tires.mileage")}</h3>
          <div class="status-card__value">${faNum(calc.kilometersUsed)}<small class="status-card__unit">${t(
            "tires.kmUnit",
          )}</small></div>
          <div class="status-card__secondary">${
            tire.condition === "used" && tire.previousKilometers != null
              ? `${t("tires.includesPrevious")} ${faNum(tire.previousKilometers)} ${t(
                  "tires.kmUnit",
                )}`
              : t("tires.realMileageHint")
          }</div>
        </article>
        <article class="status-card">
          <span class="status-card__icon" data-icon="calendar" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("tires.age")}</h3>
          <div class="status-card__value">${ageText}</div>
          <div class="status-card__secondary">${
            calc.ageFromProduction
              ? `${t("tires.ageFromProduction")} (${formatDate(
                  tireProductionDate(tire) ?? tire.installationDate,
                )})`
              : `${t("tires.ageFromInstallation")} (${formatDate(tire.installationDate)})`
          }</div>
        </article>
      </div>
      <p class="tire-muted tire-health-note">${t("tires.healthEstimateNote")}</p>
    </section>

    <section class="card">
      <h2 class="card__title">${t("tires.details")}</h2>
      <dl class="info-list">
        ${infoRow("tires.tireId", escHtml(tireDisplayCode(dataset, tire)))}
        ${infoRow("tires.brand", escHtml(tire.brand))}
        ${infoRow("tires.dot", tire.dotCode ? escHtml(tire.dotCode) : "—")}
        ${infoRow(
          "tires.position",
          tire.status === "active"
            ? getTirePositionDisplayName(tire.currentPosition)
            : t("tires.statusInactive"),
        )}
        ${infoRow("tires.condition", t(CONDITION_LABELS[tire.condition ?? "new"]))}
        ${
          tire.condition === "used" && tire.previousKilometers != null
            ? infoRow(
                "tires.previousKm",
                `${faNum(tire.previousKilometers)} ${t("tires.kmUnit")}`,
              )
            : ""
        }
        ${infoRow("tires.installedAt", formatDate(tire.installationDate))}
        ${infoRow(
          "tires.installOdometer",
          `${faNum(tire.installationOdometer)} ${t("tires.kmUnit")}`,
        )}
        ${infoRow(
          "tires.lifespan",
          `${faNum(calc.expectedLifespanKm)} ${t("tires.kmUnit")}`,
        )}
        ${infoRow(
          "tires.price",
          tire.purchasePrice != null
            ? `${faNum(tire.purchasePrice)} ${currencyLabel(dataset.settings.currency)}`
            : "—",
        )}
      </dl>
      ${tire.notes ? `<p class="tire-muted">${escHtml(tire.notes)}</p>` : ""}
    </section>
  `;
}

/** Maps a tire health status to the shared four-band card colors. */
function healthBand(
  status: TireCalculation["healthStatus"],
): "high" | "good" | "mid" | "low" {
  return status === "healthy"
    ? "high"
    : status === "due_soon"
      ? "good"
      : status === "due"
        ? "mid"
        : "low";
}

function infoRow(labelKey: MessageKey, value: string): string {
  return `<div class="info-list__row"><dt>${t(labelKey)}</dt><dd>${value}</dd></div>`;
}

/* ------------------------------------------------------------------------- */
/* Modals                                                                    */
/* ------------------------------------------------------------------------- */

function modalHtml(): string {
  if (!state.modal) return "";
  const content =
    state.modal.kind === "install"
      ? installModalHtml()
      : state.modal.kind === "rotate"
        ? rotateModalHtml()
        : state.modal.kind === "replace"
          ? replaceModalHtml()
          : state.modal.kind === "edit"
            ? editModalHtml(state.modal.tireId)
            : state.modal.kind === "move"
                ? moveModalHtml(state.modal.tireId)
                : state.modal.kind === "reactivate"
                  ? reactivateModalHtml(state.modal.tireId)
                  : deactivateModalHtml(state.modal.tireId);
  return `<div class="modal-overlay">${content}</div>`;
}

function formValue(name: string, fallback = ""): string {
  return state.formValues[name] ?? fallback;
}

/** The active tire in one position of the vehicle, or null. */
function activeTireAt(
  dataset: ReturnType<typeof store.get>,
  vehicleId: string | null,
  position: TirePosition,
): Tire | null {
  if (!vehicleId) return null;
  return (
    dataset.tires.find(
      (tire) =>
        tire.vehicleId === vehicleId &&
        tire.status === "active" &&
        tire.currentPosition === position,
    ) ?? null
  );
}

/** "۲ سال و ۶ ماه" style age text from whole months. */
function tireAgeText(months: number): string {
  const safe = Math.max(0, Math.round(months));
  const years = Math.floor(safe / 12);
  const rest = safe % 12;
  const yearsText = `${faNum(years)} ${t("maintenance.yearsUnit")}`;
  const monthsText = `${faNum(rest)} ${t("maintenance.monthsUnit")}`;
  if (years === 0) return monthsText;
  if (rest === 0) return yearsText;
  return `${yearsText} ${t("tires.ageAnd")} ${monthsText}`;
}

/** The axle that owns a wheel position; the spare has none. */
function axleOf(position: TirePosition | null | undefined): TireAxle | null {
  if (position === "front_left" || position === "front_right") return "front";
  if (position === "rear_left" || position === "rear_right") return "rear";
  return null;
}

/** Segmented choice between ثبت تکی and ثبت جفتی inside one form. */
function installModeHtml(pairMode: boolean, allowPair: boolean): string {
  const option = (value: "single" | "pair", labelKey: MessageKey): string => `
    <label class="tire-pattern">
      <input type="radio" name="installMode" value="${value}" ${
        (value === "pair") === pairMode ? "checked" : ""
      } />
      <span>${t(labelKey)}</span>
    </label>`;
  return `
    <div class="field">
      <span class="field__label">${t("tires.installMode")}</span>
      <div class="tire-patterns">
        ${option("single", "tires.installModeSingle")}
        ${allowPair ? option("pair", "tires.installModePair") : ""}
      </div>
    </div>
  `;
}

/** First field of the paired form: the axle the two tires go on. */
function pairAxleFieldHtml(axle: TireAxle): string {
  return `
    <div class="field tire-install-axle">
      <label class="field__label" for="tire-pair-axle">${t("tires.pairAxle")}</label>
      <select class="field__input js-pair-axle" id="tire-pair-axle" name="pairAxle">
        <option value="front" ${axle === "front" ? "selected" : ""}>${t(
          "tires.axleFront",
        )}</option>
        <option value="rear" ${axle === "rear" ? "selected" : ""}>${t(
          "tires.axleRear",
        )}</option>
      </select>
      <p class="field__hint">${t("tires.pairAxleHint")}</p>
    </div>
  `;
}

/**
 * Paired mode: show the two target positions of the chosen axle with the
 * tire that is already there. Occupied positions need an explicit confirm;
 * the old tires then leave the cycle like a replacement.
 */
function pairAxleHtml(
  dataset: ReturnType<typeof store.get>,
  vehicleId: string | null,
  axle: TireAxle,
): string {
  const occupants = AXLE_POSITIONS[axle].map((position) => ({
    position,
    tire: activeTireAt(dataset, vehicleId, position),
  }));
  const occupied = occupants.filter((entry) => entry.tire != null);
  return `
    <div class="tire-pair-box" role="group" aria-label="${t("tires.pairPositions")}">
      ${occupants
        .map((entry) => {
          const current = entry.tire
            ? `${escHtml(entry.tire.brand)}${
                entry.tire.model ? ` ${escHtml(entry.tire.model)}` : ""
              } — ${t("tires.pairReplaceCurrent")}`
            : t("tires.emptyPosition");
          return `<div class="tire-pair-box__row">
                    <span class="tire-pair-box__key">${getTirePositionDisplayName(
                      entry.position,
                    )}</span>
                    <span class="tire-pair-box__value">${current}</span>
                  </div>`;
        })
        .join("")}
      ${
        occupied.length > 0
          ? `<p class="tire-pair-box__warn">${t("tires.pairReplaceWarning")}</p>
             <label class="tire-replace-row">
               <input type="checkbox" class="js-pair-confirm" name="confirmReplace" />
               <span class="tire-replace-row__main">${t("tires.pairConfirmReplace")}</span>
             </label>`
          : ""
      }
    </div>
  `;
}

function installModalHtml(): string {
  const dataset = store.get();
  const vehicleId = resolveVehicleId();
  const vehicle = dataset.vehicles.find((v) => v.id === vehicleId);
  const position =
    state.modal?.kind === "install" ? state.modal.position : "front_left";
  // The clicked wheel gives the default axle; the user can change it in the form.
  const axle = state.pairAxle ?? axleOf(position);
  // Paired install needs an axle; the spare has none, so only single mode there.
  const pairMode = state.installMode === "pair" && axle != null;
  const freePositions = ALL_TIRE_POSITIONS.filter(
    (pos) => activeTireAt(dataset, vehicleId, pos) == null,
  );
  const selected = freePositions.includes(position) ? position : freePositions[0];
  // A value typed before a failed save wins, so the form comes back as left.
  const remembered = formValue("position") as TirePosition;
  const chosenPosition = freePositions.includes(remembered) ? remembered : selected;
  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${t("tires.installTitle")}">
      <form id="tire-install-form" class="form" novalidate>
        <div class="form__title">${t("tires.installTitle")}</div>
        ${installModeHtml(pairMode, axle != null)}
        <div class="form__grid">
          ${pairMode && axle != null ? pairAxleFieldHtml(axle) : ""}
          <div class="field">
            <label class="field__label" for="tire-brand">${t("tires.brand")}</label>
            <input class="field__input" id="tire-brand" name="brand" type="text"
              value="${escHtml(formValue("brand"))}" placeholder="${t("tires.brandPlaceholder")}" />
          </div>
          <div class="field">
            <label class="field__label" for="tire-dot">${t("tires.dot")}</label>
            <input class="field__input" id="tire-dot" name="dotCode" type="text" inputmode="numeric"
              maxlength="4" value="${escHtml(formValue("dotCode"))}"
              placeholder="${t("tires.dotHint")}" />
          </div>
          <div class="field">
            <label class="field__label" for="tire-condition">${t("tires.condition")}</label>
            <select class="field__input js-tire-condition" id="tire-condition" name="condition">
              <option value="new" ${
                formValue("condition", "new") === "new" ? "selected" : ""
              }>${t("tires.conditionNew")}</option>
              <option value="used" ${
                formValue("condition", "new") === "used" ? "selected" : ""
              }>${t("tires.conditionUsed")}</option>
            </select>
          </div>
          ${
            // Previous kilometers only make sense for a used tire.
            formValue("condition", "new") === "used"
              ? `<div class="field">
                   <label class="field__label" for="tire-previous-km">${t("tires.previousKm")}</label>
                   <input class="field__input" id="tire-previous-km" name="previousKilometers" type="number"
                     inputmode="numeric" min="0" step="1" value="${escHtml(formValue("previousKilometers"))}" />
                   <p class="field__hint">${t("tires.previousKmHint")}</p>
                 </div>`
              : ""
          }
          ${
            // Paired mode installs on both wheels of one axle, so no single
            // position picker is shown; the summary sits at the form end.
            pairMode
              ? ""
              : `<div class="field">
                   <label class="field__label" for="tire-position">${t("tires.position")}</label>
                   <select class="field__input" id="tire-position" name="position">
                     ${freePositions
                       .map(
                         (pos) =>
                           `<option value="${pos}" ${
                             pos === chosenPosition ? "selected" : ""
                           }>${getTirePositionDisplayName(pos)}</option>`,
                       )
                       .join("")}
                   </select>
                 </div>`
          }
          <div class="field">
            <label class="field__label" for="tire-install-date">${t("tires.installedAt")}</label>
            ${dateFieldHtml({
              fieldId: "tire-install-date",
              name: "installationDate",
              value: formValue("installationDate", todayIso()),
              label: t("tires.installedAt"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-odometer">${t("tires.installOdometer")}</label>
            <div class="affix-field">
              <input class="field__input affix-field__input" id="tire-odometer" name="installationOdometer" type="number"
                inputmode="numeric" min="0" step="1"
                value="${escHtml(formValue("installationOdometer", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
              <button type="button" class="affix-field__btn js-use-current-km"
                ${vehicle?.currentOdometer == null ? "disabled" : ""}
                title="${escHtml(t("services.useCurrentKm"))}"
                aria-label="${escHtml(t("services.useCurrentKm"))}">
                <span data-icon="file-input" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="tire-price">${
              pairMode ? t("tires.pairTotalPrice") : t("tires.price")
            }</label>
            <input class="field__input${pairMode ? " js-pair-total" : ""}" id="tire-price"
              name="${pairMode ? "totalPrice" : "purchasePrice"}" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue(pairMode ? "totalPrice" : "purchasePrice"))}" />
            ${
              pairMode
                ? `<p class="field__hint">${t("tires.pairPerTire")}: <span id="tire-pair-per-tire">—</span></p>`
                : `<p class="field__hint">${t("tires.priceHint")}</p>`
            }
          </div>
          <div class="field">
            <label class="field__label" for="tire-lifespan">${t("tires.lifespan")}</label>
            <input class="field__input" id="tire-lifespan" name="expectedLifespanKm" type="number"
              inputmode="numeric" min="1" step="1"
              value="${escHtml(formValue("expectedLifespanKm", String(DEFAULT_TIRE_LIFESPAN_KM)))}" />
            <p class="field__hint">${t("tires.lifespanHint")}</p>
          </div>
          <div class="field">
            <label class="field__label" for="tire-notes">${t("tires.notes")}</label>
            <input class="field__input" id="tire-notes" name="notes" type="text"
              value="${escHtml(formValue("notes"))}" />
          </div>
                </div>
        ${pairMode && axle != null ? pairAxleHtml(dataset, vehicleId, axle) : ""}
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${
            pairMode ? t("tires.submitPair") : t("tires.addTire")
          }</button>
        </div>
      </form>
    </div>
  `;
}

function rotateModalHtml(): string {
  const dataset = store.get();
  const vehicleId = resolveVehicleId()!;
  const vehicle = dataset.vehicles.find((v) => v.id === vehicleId);
  const active = dataset.tires.filter(
    (tire) => tire.vehicleId === vehicleId && tire.status === "active",
  );
  if (active.length === 0) {
    return `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="form">
          <div class="form__title">${t("tires.rotateTitle")}</div>
          <p class="tire-muted">${t("tires.noTires")}</p>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          </div>
        </div>
      </div>
    `;
  }
  const pattern = state.rotatePattern;
  const preview =
    pattern !== "manual" ? previewRotationRows(vehicleId, pattern) : "";

  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${t("tires.rotateTitle")}">
      <form id="tire-rotate-form" class="form" novalidate>
        <div class="form__title">${t("tires.rotateTitle")}</div>
        <div class="field">
          <span class="field__label">${t("tires.rotate")}</span>
          <div class="tire-patterns">
            ${patternOption("front_to_rear", "tires.patternFrontRear", pattern)}
            ${patternOption("cross", "tires.patternCross", pattern)}
            ${patternOption("manual", "tires.patternManual", pattern)}
          </div>
        </div>
        ${pattern === "manual" ? manualBoardHtml(vehicleId) : preview}
        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-rotate-date">${t("tires.eventDate")}</label>
            ${dateFieldHtml({
              fieldId: "tire-rotate-date",
              name: "eventDate",
              value: formValue("eventDate", todayIso()),
              label: t("tires.eventDate"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-rotate-odometer">${t("tires.eventOdometer")}</label>
            <input class="field__input" id="tire-rotate-odometer" name="odometerAtEvent" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue("odometerAtEvent", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
          </div>
        </div>
        <div class="field">
          <label class="field__label" for="tire-rotate-notes">${t("tires.notes")}</label>
          <input class="field__input" id="tire-rotate-notes" name="notes" type="text"
            value="${escHtml(formValue("notes"))}" />
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("tires.doRotate")}</button>
        </div>
      </form>
    </div>
  `;
}

function patternOption(
  value: RotationPattern,
  labelKey: MessageKey,
  current: RotationPattern,
): string {
  return `
    <label class="tire-pattern">
      <input type="radio" name="pattern" value="${value}" ${current === value ? "checked" : ""} />
      <span>${t(labelKey)}</span>
    </label>
  `;
}

function previewRotationRows(vehicleId: string, pattern: RotationPattern): string {
  const positions = positionMap(vehicleId);
  const mapping: Record<string, TirePosition> =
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
  const rows: string[] = [];
  for (const [from, to] of Object.entries(mapping)) {
    const tire = positions[from as TirePosition];
    if (!tire) continue;
    rows.push(
      `<li>${escHtml(tire.brand)}: ${getTirePositionDisplayName(
        from as TirePosition,
      )} ← ${getTirePositionDisplayName(to)}</li>`,
    );
  }
  return rows.length > 0
    ? `<div><p class="field__label">${t("tires.preview")}</p><ul class="tire-preview">${rows.join("")}</ul></div>`
    : `<div class="box box--danger"><span data-icon="triangle-alert"></span><span>${t("tires.noTiresToRotate")}</span></div>`;
}

/**
 * Manual rotation board: the same top-view car as the tires page, but each
 * tire is a small draggable card. Dragging onto a free position moves it;
 * dragging onto a taken one swaps the two tires. The plan lives in
 * `state.manualTargets` until the form is submitted.
 */
function manualBoardHtml(vehicleId: string): string {
  const slots = manualSlots(vehicleId);
  const dataset = store.get();
  const slot = (position: TirePosition) => {
    const tire = slots[position];
    return `
      <div class="tire-drop${tire ? " tire-drop--filled" : " tire-drop--empty"}"
        data-drop-position="${position}"
        aria-label="${getTirePositionDisplayName(position)}">
        <span class="tire-drop__position">${getTirePositionDisplayName(position)}</span>
        ${
          tire
            ? `<div class="tire-drag-card js-tire-drag" data-tire-id="${escHtml(
                tire.id,
              )}" role="listitem" tabindex="0">
                 <span class="tire-drag-card__brand">${escHtml(tire.brand)}</span>
                 <span class="tire-drag-card__code">${escHtml(tireDisplayCode(dataset, tire))}</span>
               </div>`
            : `<span class="tire-drop__empty">${t("tires.emptyPosition")}</span>`
        }
      </div>`;
  };
  return `
    <div class="tire-board">
      <div class="tire-car">
        <div class="tire-car__body">
          <div class="tire-car__slot tire-car__slot--fl">${slot("front_left")}</div>
          <div class="tire-car__slot tire-car__slot--fr">${slot("front_right")}</div>
          <div class="tire-car__slot tire-car__slot--rl">${slot("rear_left")}</div>
          <div class="tire-car__slot tire-car__slot--rr">${slot("rear_right")}</div>
          <div class="tire-car__trunk">
            <div class="tire-car__spare">${slot("spare")}</div>
          </div>
        </div>
      </div>
      <p class="field__hint">${t("tires.manualDragHint")}</p>
    </div>
  `;
}

/** Planned position per active tire of the vehicle (defaults to the real one). */
function manualPlan(vehicleId: string): Record<string, TirePosition> {
  const plan: Record<string, TirePosition> = {};
  for (const tire of store.get().tires) {
    if (tire.vehicleId !== vehicleId || tire.status !== "active") continue;
    plan[tire.id] = state.manualTargets[tire.id] ?? tire.currentPosition;
  }
  return plan;
}

/** Which planned tire sits on each position of the board. */
function manualSlots(vehicleId: string): Record<TirePosition, Tire | null> {
  const slots: Record<TirePosition, Tire | null> = {
    front_left: null,
    front_right: null,
    rear_left: null,
    rear_right: null,
    spare: null,
  };
  const plan = manualPlan(vehicleId);
  for (const tire of store.get().tires) {
    if (tire.vehicleId !== vehicleId || tire.status !== "active") continue;
    const planned = plan[tire.id];
    if (planned) slots[planned] = tire;
  }
  return slots;
}

/** Drops one tire on a position: a swap when the position is taken. */
function planManualDrop(tireId: string, toPosition: TirePosition): boolean {
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return false;
  const plan = manualPlan(vehicleId);
  const from = plan[tireId];
  if (!from || from === toPosition) return false;
  const occupantId = Object.keys(plan).find(
    (candidate) => candidate !== tireId && plan[candidate] === toPosition,
  );
  if (occupantId) plan[occupantId] = from;
  plan[tireId] = toPosition;
  state.manualTargets = plan;
  return true;
}

/** The drop slot under a pointer, with a fallback for environments without
 * hit testing (tests). */
function dropSlotAt(x: number, y: number, fallback: EventTarget | null): HTMLElement | null {
  const hit =
    typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
  const candidate = hit ?? (fallback instanceof Element ? fallback : null);
  return candidate?.closest<HTMLElement>("[data-drop-position]") ?? null;
}

/** Pointer-based drag so one code path serves mouse and touch. */
function bindManualDrag(container: HTMLElement): void {
  container.querySelectorAll<HTMLElement>(".js-tire-drag").forEach((card) => {
    card.addEventListener("pointerdown", (event) => {
      const tireId = card.dataset.tireId;
      if (!tireId || event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startY = event.clientY;
      card.classList.add("tire-drag-card--dragging");
      const origin = card.closest<HTMLElement>("[data-drop-position]");
      origin?.classList.add("tire-drop--origin");

      const clearOver = () => {
        container
          .querySelectorAll(".tire-drop--over")
          .forEach((node) => node.classList.remove("tire-drop--over"));
      };
      const onMove = (move: PointerEvent) => {
        card.style.transform = `translate(${move.clientX - startX}px, ${move.clientY - startY}px)`;
        clearOver();
        dropSlotAt(move.clientX, move.clientY, move.target)?.classList.add(
          "tire-drop--over",
        );
      };
      const finish = (up: PointerEvent, drop: boolean) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        const slot = drop ? dropSlotAt(up.clientX, up.clientY, up.target) : null;
        const position = slot?.dataset.dropPosition;
        if (position) planManualDrop(tireId, position as TirePosition);
        redraw(container);
      };
      const onUp = (up: PointerEvent) => finish(up, true);
      const onCancel = (up: PointerEvent) => finish(up, false);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
  });
}

/**
 * Two tires form a replaceable pair only when they are exactly the two
 * wheels of one axle; crossed, three or four tires are replaced one by one.
 */
function pairReplaceTarget(selected: Tire[]): { axle: TireAxle; tires: Tire[] } | null {
  if (selected.length !== 2) return null;
  const axle = axleOf(selected[0].currentPosition);
  if (axle == null || axleOf(selected[1].currentPosition) !== axle) return null;
  return { axle, tires: selected };
}

/** Whether the current selection is exactly the two wheels of one axle. */
function replacePairIsAvailable(): boolean {
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return false;
  const selected = store
    .get()
    .tires.filter(
      (tire) =>
        tire.vehicleId === vehicleId &&
        tire.status === "active" &&
        state.replaceSelection.includes(tire.id),
    );
  return pairReplaceTarget(selected) != null;
}

/** ثبت جفتی / ثبت تکتی choice; same pattern-row markup as the install form. */
function replaceModeHtml(pairMode: boolean): string {
  const option = (value: "pair" | "single", labelKey: MessageKey): string => `
    <label class="tire-pattern">
      <input type="radio" name="replaceMode" value="${value}" class="js-replace-mode" ${
        (value === "pair") === pairMode ? "checked" : ""
      } />
      <span>${t(labelKey)}</span>
    </label>`;
  return `
    <div class="field">
      <span class="field__label">${t("tires.installMode")}</span>
      <div class="tire-patterns">
        ${option("pair", "tires.installModePair")}
        ${option("single", "tires.installModeSingle")}
      </div>
    </div>
  `;
}

/** One form for both new tires: same fields and price rule as the pair install. */
function pairReplacementBlockHtml(pair: { axle: TireAxle; tires: Tire[] }): string {
  const axleName = pair.axle === "front" ? t("tires.axleFront") : t("tires.axleRear");
  return `
    <section class="tire-replace-block card">
      <h3 class="card__title">${t("tires.newTireInfo")} — ${axleName}</h3>
      <div class="tire-pair-box" role="group" aria-label="${t("tires.pairPositions")}">
        ${pair.tires
          .map(
            (tire) => `<div class="tire-pair-box__row">
              <span class="tire-pair-box__key">${getTirePositionDisplayName(
                tire.currentPosition,
              )}</span>
              <span class="tire-pair-box__value">${escHtml(tire.brand)}${
                tire.model ? ` ${escHtml(tire.model)}` : ""
              }</span>
            </div>`,
          )
          .join("")}
      </div>
      ${newTireFieldsHtml("new-pair", "pair")}
    </section>
  `;
}

function replaceModalHtml(): string {
  const dataset = store.get();
  const vehicleId = resolveVehicleId()!;
  const vehicle = dataset.vehicles.find((v) => v.id === vehicleId);
  const active = dataset.tires.filter(
    (tire) => tire.vehicleId === vehicleId && tire.status === "active",
  );
  if (active.length === 0) {
    return `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="form">
          <div class="form__title">${t("tires.replaceTitle")}</div>
          <p class="tire-muted">${t("tires.noTires")}</p>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          </div>
        </div>
      </div>
    `;
  }
  const selected = active.filter((tire) => state.replaceSelection.includes(tire.id));
  const pair = pairReplaceTarget(selected);
  const pairMode = pair != null && state.replacePairMode;
  // Only a tire of the same axle can join a lone selection, and only after a click.
  const mate =
    selected.length === 1
      ? active.find(
          (tire) =>
            tire.id !== selected[0].id &&
            axleOf(tire.currentPosition) !== null &&
            axleOf(tire.currentPosition) === axleOf(selected[0].currentPosition),
        )
      : undefined;

  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${t("tires.replaceTitle")}">
      <form id="tire-replace-form" class="form" novalidate>
        <div class="form__title">${t("tires.replaceTitle")}</div>
        <div class="field">
          <span class="field__label">${t("tires.selectTires")}</span>
          ${replacePickerHtml(vehicleId)}
        </div>

        ${pair != null ? replaceModeHtml(pairMode) : ""}
        ${
          // A brief reason when the pair option cannot be offered.
          selected.length > 1 && pair == null
            ? `<p class="tire-muted tire-replace-note">${t("tires.replacePairUnavailable")}</p>`
            : ""
        }
        ${
          mate
            ? `<div class="tire-replace-suggest">
                 <span class="tire-muted">${t("tires.replaceAddMateHint")}</span>
                 <button type="button" class="btn btn--text js-replace-add-mate"
                   data-id="${escHtml(mate.id)}">${t("tires.replaceAddMate")} — ${getTirePositionDisplayName(
                     mate.currentPosition,
                   )}</button>
               </div>`
            : ""
        }

        ${
          pairMode && pair != null
            ? pairReplacementBlockHtml(pair)
            : selected.map((tire) => replacementBlockHtml(tire)).join("")
        }

        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-replace-date">${t("tires.eventDate")}</label>
            ${dateFieldHtml({
              fieldId: "tire-replace-date",
              name: "eventDate",
              value: formValue("eventDate", todayIso()),
              label: t("tires.eventDate"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-replace-odometer">${t("tires.eventOdometer")}</label>
            <input class="field__input" id="tire-replace-odometer" name="odometerAtEvent" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue("odometerAtEvent", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
          </div>
        </div>
        <div class="field">
          <label class="field__label" for="tire-replace-notes">${t("tires.notes")}</label>
          <input class="field__input" id="tire-replace-notes" name="notes" type="text"
            value="${escHtml(formValue("notes"))}" />
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("tires.doReplace")}</button>
        </div>
      </form>
    </div>
  `;
}

/**
 * Tire picker of the replace form: the same car schematic as the tires page,
 * with one selectable card per tire (position, brand, display code). The
 * checkbox stays the source of the selection, so validation and saving are
 * exactly as before.
 */
function replacePickerHtml(vehicleId: string): string {
  const dataset = store.get();
  const positions = positionMap(vehicleId);
  const slot = (position: TirePosition) => {
    const tire = positions[position];
    const label = getTirePositionDisplayName(position);
    if (!tire) {
      return `<div class="tire-drop tire-drop--empty">
                <span class="tire-drop__position">${label}</span>
                <span class="tire-drop__empty">${t("tires.emptyPosition")}</span>
              </div>`;
    }
    const selected = state.replaceSelection.includes(tire.id);
    return `<label class="tire-drop tire-drop--filled tire-pick${
      selected ? " tire-pick--selected" : ""
    }">
              <input type="checkbox" class="js-replace-select tire-pick__input"
                value="${escHtml(tire.id)}" ${selected ? "checked" : ""} />
              <span class="tire-drop__position">${label}</span>
              <span class="tire-pick__brand">${escHtml(tire.brand)}</span>
              <span class="tire-pick__code">${escHtml(tireDisplayCode(dataset, tire))}</span>
              <span class="tire-pick__check" data-icon="circle-check" aria-hidden="true"></span>
            </label>`;
  };
  return `
    <div class="tire-board">
      <div class="tire-car">
        <div class="tire-car__body">
          <div class="tire-car__slot tire-car__slot--fl">${slot("front_left")}</div>
          <div class="tire-car__slot tire-car__slot--fr">${slot("front_right")}</div>
          <div class="tire-car__slot tire-car__slot--rl">${slot("rear_left")}</div>
          <div class="tire-car__slot tire-car__slot--rr">${slot("rear_right")}</div>
          <div class="tire-car__trunk">
            <div class="tire-car__spare">${slot("spare")}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function replacementBlockHtml(tire: Tire): string {
  const prefix = `new-${tire.id}`;
  return `
    <section class="tire-replace-block card">
      <h3 class="card__title">${escHtml(tire.brand)} — ${getTirePositionDisplayName(
        tire.currentPosition,
      )}</h3>
      <p class="tire-muted">${t("tires.replaceInactiveHint")}</p>
      <p class="field__label">${t("tires.newTireInfo")}</p>
      ${newTireFieldsHtml(prefix, "single")}
    </section>
  `;
}

/**
 * The new-tire fields shared by the single and the paired replacement block:
 * same fields, names and price rule as the install forms.
 */
function newTireFieldsHtml(prefix: string, mode: "single" | "pair"): string {
  const condition = formValue(`${prefix}-condition`, "new");
  const priceName = mode === "pair" ? `${prefix}-total` : `${prefix}-price`;
  return `
      <div class="form__grid">
        <div class="field">
          <label class="field__label" for="${prefix}-brand">${t("tires.brand")}</label>
          <input class="field__input" id="${prefix}-brand" name="${prefix}-brand" type="text"
            value="${escHtml(formValue(`${prefix}-brand`))}" />
        </div>
        <div class="field">
          <label class="field__label" for="${prefix}-dot">${t("tires.dot")}</label>
          <input class="field__input" id="${prefix}-dot" name="${prefix}-dot" type="text"
            inputmode="numeric" maxlength="4" value="${escHtml(formValue(`${prefix}-dot`))}"
            placeholder="${t("tires.dotHint")}" />
        </div>
        <div class="field">
          <label class="field__label" for="${prefix}-condition">${t("tires.condition")}</label>
          <select class="field__input js-tire-condition" id="${prefix}-condition" name="${prefix}-condition">
            <option value="new" ${condition === "new" ? "selected" : ""}>${t("tires.conditionNew")}</option>
            <option value="used" ${condition === "used" ? "selected" : ""}>${t("tires.conditionUsed")}</option>
          </select>
        </div>
        ${
          // Previous kilometers only make sense for a used tire.
          condition === "used"
            ? `<div class="field">
                 <label class="field__label" for="${prefix}-previous-km">${t("tires.previousKm")}</label>
                 <input class="field__input" id="${prefix}-previous-km" name="${prefix}-previous-km" type="number"
                   inputmode="numeric" min="0" step="1"
                   value="${escHtml(formValue(`${prefix}-previous-km`))}" />
               </div>`
            : ""
        }
        <div class="field">
          <label class="field__label" for="${priceName}">${
            mode === "pair" ? t("tires.pairTotalPrice") : t("tires.price")
          }</label>
          <input class="field__input${mode === "pair" ? " js-pair-total" : ""}" id="${priceName}"
            name="${priceName}" type="number" inputmode="numeric" min="0" step="1"
            value="${escHtml(formValue(priceName))}" />
          ${
            mode === "pair"
              ? `<p class="field__hint">${t("tires.pairPerTire")}: <span id="tire-pair-per-tire">—</span></p>`
              : ""
          }
        </div>
        <div class="field">
          <label class="field__label" for="${prefix}-lifespan">${t("tires.lifespan")}</label>
          <input class="field__input" id="${prefix}-lifespan" name="${prefix}-lifespan" type="number"
            inputmode="numeric" min="1" step="1"
            value="${escHtml(formValue(`${prefix}-lifespan`, String(DEFAULT_TIRE_LIFESPAN_KM)))}" />
        </div>
      </div>
  `;
}

/**
 * Edits the informational fields only: the shared install-form pattern, with
 * the position shown read-only because moves go through rotation events.
 */
function editModalHtml(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire) return "";
  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${t("tires.editTitle")}">
      <form id="tire-edit-form" class="form" novalidate>
        <div class="form__title">${t("tires.editTitle")}</div>
        <p class="tire-muted">${t("tires.editHint")}</p>
        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-edit-brand">${t("tires.brand")}</label>
            <input class="field__input" id="tire-edit-brand" name="brand" type="text"
              value="${escHtml(formValue("brand", tire.brand))}" placeholder="${t("tires.brandPlaceholder")}" />
          </div>
          <div class="field">
            <label class="field__label" for="tire-edit-dot">${t("tires.dot")}</label>
            <input class="field__input" id="tire-edit-dot" name="dotCode" type="text" inputmode="numeric"
              maxlength="4" value="${escHtml(formValue("dotCode", tire.dotCode ?? ""))}"
              placeholder="${t("tires.dotHint")}" />
          </div>
          <div class="field">
            <label class="field__label" for="tire-edit-condition">${t("tires.condition")}</label>
            <select class="field__input js-tire-condition" id="tire-edit-condition" name="condition">
              <option value="new" ${
                formValue("condition", tire.condition ?? "new") === "new" ? "selected" : ""
              }>${t("tires.conditionNew")}</option>
              <option value="used" ${
                formValue("condition", tire.condition ?? "new") === "used" ? "selected" : ""
              }>${t("tires.conditionUsed")}</option>
            </select>
          </div>
          ${
            // Previous kilometers only make sense for a used tire.
            formValue("condition", tire.condition ?? "new") === "used"
              ? `<div class="field">
                   <label class="field__label" for="tire-edit-previous-km">${t("tires.previousKm")}</label>
                   <input class="field__input" id="tire-edit-previous-km" name="previousKilometers" type="number"
                     inputmode="numeric" min="0" step="1"
                     value="${escHtml(
                       formValue(
                         "previousKilometers",
                         tire.previousKilometers != null ? String(tire.previousKilometers) : "",
                       ),
                     )}" />
                   <p class="field__hint">${t("tires.previousKmHint")}</p>
                 </div>`
              : ""
          }
          <div class="field">
            <label class="field__label" for="tire-edit-date">${t("tires.installedAt")}</label>
            ${dateFieldHtml({
              fieldId: "tire-edit-date",
              name: "installationDate",
              value: formValue("installationDate", tire.installationDate),
              label: t("tires.installedAt"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-edit-odometer">${t("tires.installOdometer")}</label>
            <div class="affix-field">
              <input class="field__input affix-field__input" id="tire-edit-odometer" name="installationOdometer" type="number"
                inputmode="numeric" min="0" step="1"
                value="${escHtml(formValue("installationOdometer", String(tire.installationOdometer)))}" />
              <button type="button" class="affix-field__btn js-use-current-km"
                ${dataset.vehicles.find((v) => v.id === tire.vehicleId)?.currentOdometer == null ? "disabled" : ""}
                title="${escHtml(t("services.useCurrentKm"))}"
                aria-label="${escHtml(t("services.useCurrentKm"))}">
                <span data-icon="file-input" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="tire-edit-price">${t("tires.price")}</label>
            <input class="field__input" id="tire-edit-price" name="purchasePrice" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue("purchasePrice", tire.purchasePrice != null ? String(tire.purchasePrice) : ""))}" />
            <p class="field__hint">${t("tires.priceHint")}</p>
          </div>
          <div class="field">
            <label class="field__label" for="tire-edit-lifespan">${t("tires.lifespan")}</label>
            <input class="field__input" id="tire-edit-lifespan" name="expectedLifespanKm" type="number"
              inputmode="numeric" min="1" step="1"
              value="${escHtml(
                formValue(
                  "expectedLifespanKm",
                  String(tire.expectedLifespanKm ?? DEFAULT_TIRE_LIFESPAN_KM),
                ),
              )}" />
            <p class="field__hint">${t("tires.lifespanHint")}</p>
          </div>
          <div class="field">
            <label class="field__label" for="tire-edit-notes">${t("tires.notes")}</label>
            <input class="field__input" id="tire-edit-notes" name="notes" type="text"
              value="${escHtml(formValue("notes", tire.notes))}" />
          </div>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("tires.doEdit")}</button>
        </div>
      </form>
    </div>
  `;
}

function moveModalHtml(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  const vehicle = dataset.vehicles.find((v) => v.id === tire?.vehicleId);
  if (!tire) return "";
  const occupied = new Set(
    dataset.tires
      .filter(
        (candidate) =>
          candidate.status === "active" &&
          candidate.vehicleId === tire.vehicleId &&
          candidate.id !== tire.id,
      )
      .map((candidate) => candidate.currentPosition),
  );
  // Every position except the tire's own current one is offered; occupied
  // slots stay visible but cannot be picked, so the field is never empty.
  const targets = ALL_TIRE_POSITIONS.filter((pos) => pos !== tire.currentPosition);
  const freeTargets = targets.filter((pos) => !occupied.has(pos));
  const noFreeTarget = freeTargets.length === 0;
  // Keep the user's choice when a failed save reopens this form.
  const savedTarget = formValue("toPosition", freeTargets[0] ?? "");
  const selectedTarget = freeTargets.includes(savedTarget as TirePosition)
    ? savedTarget
    : (freeTargets[0] ?? "");
  return `
    <div class="modal modal--wide" role="dialog" aria-modal="true" aria-label="${t("tires.moveTitle")}">
      <form id="tire-move-form" class="form" novalidate>
        <div class="form__title">${t("tires.moveTitle")}</div>
        <div class="field">
          <label class="field__label" for="tire-move-target">${t("tires.newPosition")}</label>
          <select class="field__input" id="tire-move-target" name="toPosition">
            ${targets
              .map(
                (pos) =>
                  `<option value="${pos}" ${
                    occupied.has(pos) ? "disabled" : ""
                  }${pos === selectedTarget ? " selected" : ""}>${getTirePositionDisplayName(
                    pos,
                  )}${occupied.has(pos) ? ` — ${t("tires.positionOccupied")}` : ""}</option>`,
              )
              .join("")}
          </select>
          ${noFreeTarget ? `<p class="field__hint">${t("tires.noFreePosition")}</p>` : ""}
        </div>
        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-move-date">${t("tires.eventDate")}</label>
            ${dateFieldHtml({
              fieldId: "tire-move-date",
              name: "eventDate",
              value: formValue("eventDate", todayIso()),
              label: t("tires.eventDate"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-move-odometer">${t("tires.eventOdometer")}</label>
            <input class="field__input" id="tire-move-odometer" name="odometerAtEvent" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue("odometerAtEvent", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
          </div>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled" ${
            noFreeTarget ? "disabled" : ""
          }>${t("tires.doMove")}</button>
        </div>
      </form>
    </div>
  `;
}

/** Takes one tire out of the use cycle; facts and history stay. */
function deactivateModalHtml(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  const vehicle = dataset.vehicles.find((v) => v.id === tire?.vehicleId);
  if (!tire) return "";
  return `
    <div class="modal modal--wide" role="dialog" aria-modal="true" aria-label="${t("tires.deactivateTitle")}">
      <form id="tire-deactivate-form" class="form" novalidate>
        <div class="form__title">${t("tires.deactivateTitle")}</div>
        <p class="tire-muted">${t("tires.deactivateHint")}</p>
        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-deactivate-date">${t("tires.eventDate")}</label>
            ${dateFieldHtml({
              fieldId: "tire-deactivate-date",
              name: "eventDate",
              value: formValue("eventDate", todayIso()),
              label: t("tires.eventDate"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-deactivate-odometer">${t("tires.eventOdometer")}</label>
            <input class="field__input" id="tire-deactivate-odometer" name="odometerAtEvent" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue("odometerAtEvent", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
          </div>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled btn--danger">${t("tires.doDeactivate")}</button>
        </div>
      </form>
    </div>
  `;
}

/**
 * Puts an inactive tire back into the use cycle: new position, re-install
 * date and current odometer. The first installation facts never change.
 */
function reactivateModalHtml(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  const vehicle = dataset.vehicles.find((v) => v.id === tire?.vehicleId);
  if (!tire) return "";
  // Every position is offered, even when an active tire sits there: the
  // restore then takes that tire out of the cycle (replacement logic), so
  // one position never holds two active tires.
  const freePositions = ALL_TIRE_POSITIONS.filter((position) =>
    isFreePosition(dataset, tire.vehicleId, position),
  );
  const saved = formValue("position");
  const chosenPosition = ALL_TIRE_POSITIONS.includes(saved as TirePosition)
    ? saved
    : freePositions.includes("spare")
      ? "spare"
      : (freePositions[0] ?? "spare");
  return `
    <div class="modal modal--wide" role="dialog" aria-modal="true" aria-label="${t("tires.reactivateTitle")}">
      <form id="tire-reactivate-form" class="form" novalidate>
        <div class="form__title">${t("tires.reactivateTitle")}</div>
        <p class="tire-muted">${t("tires.reactivateHint")}</p>
        <div class="field">
          <label class="field__label" for="tire-reactivate-position">${t("tires.newPosition")}</label>
          <select class="field__input" id="tire-reactivate-position" name="position">
            ${ALL_TIRE_POSITIONS.map(
              (position) =>
                `<option value="${position}" ${
                  chosenPosition === position ? "selected" : ""
                }>${getTirePositionDisplayName(position)}</option>`,
            ).join("")}
          </select>
          <p class="field__hint">${t("tires.reactivateOccupiedHint")}</p>
        </div>
        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-reactivate-date">${t("tires.reinstallDate")}</label>
            ${dateFieldHtml({
              fieldId: "tire-reactivate-date",
              name: "eventDate",
              value: formValue("eventDate", todayIso()),
              label: t("tires.reinstallDate"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-reactivate-odometer">${t("tires.eventOdometer")}</label>
            <input class="field__input" id="tire-reactivate-odometer" name="odometerAtEvent" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(formValue("odometerAtEvent", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
          </div>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("tires.doReactivate")}</button>
        </div>
      </form>
    </div>
  `;
}

/** True when no other active tire of the vehicle holds `position`. */
function isFreePosition(
  dataset: ReturnType<typeof store.get>,
  vehicleId: string,
  position: TirePosition,
): boolean {
  return !dataset.tires.some(
    (tire) =>
      tire.vehicleId === vehicleId &&
      tire.status === "active" &&
      tire.currentPosition === position,
  );
}

/* ------------------------------------------------------------------------- */
/* Events                                                                    */
/* ------------------------------------------------------------------------- */

function bind(container: HTMLElement): void {
  bindConditionSelects(container);
  bindManualDrag(container);
  // Operations menu: toggle + click-away backdrop (services page pattern).
  container.querySelectorAll<HTMLButtonElement>(".js-detail-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => setTireMenuOpen(container, !state.detailMenuOpen));
  });
  container.querySelectorAll<HTMLElement>(".js-detail-menu-close").forEach((element) => {
    element.addEventListener("click", () => setTireMenuOpen(container, false));
  });
  // List-page Operations menu (rotate/replace) — same pattern as the detail menu.
  container.querySelectorAll<HTMLButtonElement>(".js-list-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => setTireListMenuOpen(container, !state.listMenuOpen));
  });
  container.querySelectorAll<HTMLElement>(".js-list-menu-close").forEach((element) => {
    element.addEventListener("click", () => setTireListMenuOpen(container, false));
  });
  // A tire can only be added by clicking an empty slot in the schematic.
  container.querySelectorAll<HTMLButtonElement>(".js-install-slot").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.installMode = "single";
      state.pairAxle = null;
      state.modal = {
        kind: "install",
        position: (button.dataset.position as TirePosition) ?? "front_left",
      };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-rotate").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.listMenuOpen = false;
      state.modal = { kind: "rotate" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-replace").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.listMenuOpen = false;
      state.replaceSelection = [];
      state.replacePairMode = false;
      state.modal = { kind: "replace" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-cancel-modal").forEach((button) => {
    button.addEventListener("click", () => {
      state.modal = null;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-open-tire").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.id;
      if (id) window.location.hash = tireDetailHash(id);
    });
  });
  // Vehicle picker: open/close the popover and switch the whole page's
  // vehicle. Every list/modal below reads the same selected vehicle.
  container.querySelectorAll<HTMLButtonElement>(".js-tire-vehicle-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      state.vehicleMenuOpen = !state.vehicleMenuOpen;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLElement>(".js-tire-vehicle-menu-close").forEach((element) => {
    element.addEventListener("click", () => {
      state.vehicleMenuOpen = false;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-tire-vehicle-option").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.vehicleId;
      if (id) {
        state.vehicleId = id;
        closeForm();
        state.replaceSelection = [];
      }
      state.vehicleMenuOpen = false;
      redraw(container);
    });
  });

  container.querySelectorAll<HTMLButtonElement>(".js-move-tire").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.modal = { kind: "move", tireId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-deactivate-tire").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.modal = { kind: "deactivate", tireId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-reactivate-tire").forEach((button) => {
    button.addEventListener("click", () => {
      state.inactiveMenuTireId = null;
      closeForm();
      state.modal = { kind: "reactivate", tireId: button.dataset.id ?? "" };
      redraw(container);
    });
  });

  container.querySelectorAll<HTMLButtonElement>(".js-inactive-operations-toggle, .js-inactive-menu-toggle, .js-tire-operations").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const id = button.dataset.id ?? null;
      state.inactiveMenuTireId = state.inactiveMenuTireId === id ? null : id;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-inactive-menu-close").forEach((button) => {
    button.addEventListener("click", () => {
      state.inactiveMenuTireId = null;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-delete-inactive-tire, .js-delete-tire").forEach((button) => {
    button.addEventListener("click", () => {
      state.inactiveMenuTireId = null;
      state.inactiveDeleteConfirmId = button.dataset.id ?? null;
      redraw(container);
    });
  });
  (container.querySelector<HTMLButtonElement>(".js-inactive-delete-cancel") ||
    container.querySelector<HTMLButtonElement>(".js-cancel-delete-tire") ||
    container.querySelector<HTMLButtonElement>(".js-cancel-delete"))?.addEventListener("click", () => {
    state.inactiveDeleteConfirmId = null;
    redraw(container);
  });
  (container.querySelector<HTMLButtonElement>(".js-inactive-delete-confirm") ||
    container.querySelector<HTMLButtonElement>(".js-confirm-delete-tire") ||
    container.querySelector<HTMLButtonElement>(".js-confirm-delete"))?.addEventListener("click", async (event) => {
    const id = (event.currentTarget as HTMLElement).dataset.tireId;
    if (!id) return;
    state.saving = true;
    try {
      await deleteInactiveTireService(id);
    } catch {
      // ignore; keep confirm open? For simplicity close anyway.
    }
    state.saving = false;
    state.inactiveDeleteConfirmId = null;
    redraw(container);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-edit-tire").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.modal = { kind: "edit", tireId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  // یادآوری uses the general reminder form of the reminders page; the tire
  // travels through the hash so the new reminder stays linked to it.
  container.querySelectorAll<HTMLButtonElement>(".js-tire-reminder").forEach((button) => {
    button.addEventListener("click", () => {
      const tireId = button.dataset.id ?? "";
      const tire = store.get().tires.find((candidate) => candidate.id === tireId);
      if (!tire) return;
      const existing = getTireReminder(tireId);
      window.location.hash = remindersHash({
        vehicle: tire.vehicleId,
        tire: existing ? null : tireId,
        edit: existing?.id ?? null,
      });
    });
  });
  // «تعویض با لاستیک جدید» on the tire page: the same replace flow with
  // this tire already selected.
  container.querySelectorAll<HTMLButtonElement>(".js-replace-tire").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.replaceSelection = [button.dataset.id ?? ""];
      state.replacePairMode = false;
      state.modal = { kind: "replace" };
      redraw(container);
    });
  });

  // Keep typed values across full re-renders (decision 31 pattern).
  container.addEventListener("input", captureValue);
  container.addEventListener("change", captureValue);

  // Install form: single or paired mode, axle choice, live per-tire price.
  container.querySelectorAll<HTMLInputElement>('input[name="installMode"]').forEach((input) => {
    input.addEventListener("change", () => {
      state.installMode = input.value === "pair" ? "pair" : "single";
      // Leaving paired mode drops a hand-picked axle, so a later pair choice
      // follows the clicked wheel again instead of a stale axle.
      if (state.installMode === "single") state.pairAxle = null;
      redraw(container);
    });
  });
  // Changing the axle moves the two target positions to that axle's wheels.
  const pairAxleSelect = container.querySelector<HTMLSelectElement>(".js-pair-axle");
  pairAxleSelect?.addEventListener("change", () => {
    state.pairAxle = pairAxleSelect.value === "rear" ? "rear" : "front";
    redraw(container);
  });
  const pairTotalInput = container.querySelector<HTMLInputElement>(".js-pair-total");
  if (pairTotalInput) {
    const perTireOut = container.querySelector<HTMLElement>("#tire-pair-per-tire");
    const update = (): void => {
      const total = numberOrNull(pairTotalInput.value);
      if (perTireOut) {
        perTireOut.textContent =
          total != null
            ? `${faNum(Math.round(total / 2))} ${currencyLabel(store.get().settings.currency)}`
            : "—";
      }
    };
    pairTotalInput.addEventListener("input", update);
    update();
  }

  // Rotation pattern: choosing one resets the manual drag plan.
  container.querySelectorAll<HTMLInputElement>('input[name="pattern"]').forEach((input) => {
    input.addEventListener("change", () => {
      state.rotatePattern = (input.value as RotationPattern) ?? "front_to_rear";
      // A fresh manual board starts from the real positions.
      state.manualTargets = {};
      redraw(container);
    });
  });

  // Replacement selection drives which new-tire blocks appear.
  container.querySelectorAll<HTMLInputElement>(".js-replace-select").forEach((input) => {
    input.addEventListener("change", () => {
      const id = input.value;
      state.replaceSelection = input.checked
        ? [...new Set([...state.replaceSelection, id])]
        : state.replaceSelection.filter((candidate) => candidate !== id);
      // Paired mode only survives while the two tires stay on one axle.
      state.replacePairMode = state.replacePairMode && replacePairIsAvailable();
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLInputElement>(".js-replace-mode").forEach((input) => {
    input.addEventListener("change", () => {
      state.replacePairMode = input.value === "pair" && replacePairIsAvailable();
      redraw(container);
    });
  });
  // The suggested tire joins only after this click; nothing is added alone.
  container.querySelectorAll<HTMLButtonElement>(".js-replace-add-mate").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.id;
      if (!id) return;
      state.replaceSelection = [...new Set([...state.replaceSelection, id])];
      state.replacePairMode = replacePairIsAvailable();
      redraw(container);
    });
  });

  container.querySelector<HTMLFormElement>("#tire-install-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitInstall(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-rotate-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitRotate(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-replace-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitReplace(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-edit-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitEdit(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-move-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitMove(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-deactivate-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitDeactivate(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-reactivate-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitReactivate(container, event.currentTarget as HTMLFormElement);
  });
}

/** Copies every field of the form into state.formValues, so a failed save can
 * reopen the very same form with the values the user typed. */
function rememberFormValues(form: HTMLFormElement): void {
  new FormData(form).forEach((value, name) => {
    if (typeof value === "string") state.formValues[name] = value;
  });
}

/**
 * Saves after closing the form at once.
 *
 * The old handlers awaited the backend while the modal stayed mounted, so the
 * optimistic store write re-rendered the form against its own new tires (a
 * paired install then showed the "active tire on this axle" warning) and a
 * second click started a duplicate write. Here the modal closes first, one
 * save runs, and the result decides what the user sees: a success notice, or
 * the same form with its values and the real error for another try.
 */
async function saveWithForm(
  container: HTMLElement,
  form: HTMLFormElement,
  run: () => Promise<unknown>,
  onSuccess?: () => void,
): Promise<void> {
  if (state.saving) return;
  const modal = state.modal;
  const token = activeViewToken;
  rememberFormValues(form);
  state.saving = true;
  state.modal = null;
  redraw(container);
  try {
    await run();
  } catch (error) {
    state.saving = false;
    // The user moved to another page meanwhile: keep the closed form closed.
    if (token !== activeViewToken) return;
    state.modal = modal;
    redraw(container);
    return;
  }
  state.saving = false;
  if (token !== activeViewToken) return;
  onSuccess?.();
  closeForm();
  redraw(container);
}

/** True when an active tire of the vehicle sits on one of the axle's wheels. */
function axleHasActiveTire(
  dataset: ReturnType<typeof store.get>,
  vehicleId: string | null,
  axle: TireAxle,
): boolean {
  return AXLE_POSITIONS[axle].some(
    (position) => activeTireAt(dataset, vehicleId, position) != null,
  );
}

function captureValue(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLSelectElement | null;
  if (!target || !target.name) return;
  if (target.type === "checkbox" || target.type === "radio") return;
  state.formValues[target.name] = target.value;
}

/** Condition selects redraw the form so the previous-km field can follow. */
function bindConditionSelects(container: HTMLElement): void {
  container.querySelectorAll<HTMLSelectElement>(".js-tire-condition").forEach((select) => {
    select.addEventListener("change", () => {
      state.formValues[select.name] = select.value;
      redraw(container);
    });
  });
  // «استفاده از کیلومتر فعلی» — same quick-fill as the services form.
  container.querySelectorAll<HTMLButtonElement>(".js-use-current-km").forEach((button) => {
    button.addEventListener("click", () => {
      const dataset = store.get();
      const vehicleId = resolveVehicleId();
      const km = vehicleId
        ? (dataset.vehicles.find((v) => v.id === vehicleId)?.currentOdometer ?? null)
        : null;
      if (km == null) return;
      const input = container.querySelector<HTMLInputElement>(
        "#tire-odometer, #tire-edit-odometer",
      );
      if (!input) return;
      input.value = String(km);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });
}

function closeForm(): void {
  state.formValues = {};
  state.manualTargets = {};
  state.detailMenuOpen = false;
}

/**
 * Operations speed dial of the tire detail page — the same pattern as the
 * services page: the SAME menu markup is rendered into the mobile FAB anchor
 * (.fab-bar--detail, expands upward) and the desktop top-bar anchor
 * (.fab-menu--topbar, expands downward). One state (detailMenuOpen) and one
 * set of handlers keep both anchors in sync.
 * --fab-stagger orders the animation: 0 = nearest the trigger.
 */
function tireOperationsMenuHtml(tire: Tire, open: boolean): string {
  const item = (cls: string, icon: string, label: string, stagger: number, extra = ""): string => `
      <button type="button" class="card-menu__item${extra} fab-menu__action ${cls}"
        role="menuitem" data-id="${escHtml(tire.id)}" style="--fab-stagger: ${stagger}">
        <span data-icon="${icon}" aria-hidden="true"></span>
        ${label}
      </button>`;
  return `
    <div class="card-menu__backdrop js-detail-menu-close"></div>
    <div class="fab-menu__actions" role="menu" aria-label="${t("tires.operations")}">
      ${item("js-deactivate-tire", "trash-2", t("tires.deactivate"), 4, " card-menu__item--danger")}
      ${item("js-move-tire", "refresh-cw", t("tires.move"), 3)}
      ${item("js-replace-tire", "replace", t("tires.replace"), 2)}
      ${item("js-edit-tire", "pencil", t("tires.edit"), 1)}
      ${item("js-tire-reminder", "bell", t("tires.reminder"), 0)}
    </div>
    <button type="button" class="btn btn--filled fab-menu__toggle js-detail-menu-toggle"
      aria-haspopup="menu" aria-expanded="${open}"
      aria-label="${t("tires.operations")}">
      <span class="fab-menu__toggle-icon" aria-hidden="true">
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--open" data-icon="x"></span>
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--closed" data-icon="settings-2"></span>
      </span>
      ${t("tires.operations")}
    </button>`;
}

/** Opens/closes the Operations menu by toggling the mounted panel's class
 * (CSS animates both directions); state and aria-expanded stay in sync. */
function inactiveTireOperationsMenuHtml(tire: Tire, open: boolean): string {
  const item = (cls: string, icon: string, label: string, stagger: number, extra = ""): string => `
      <button type="button" class="card-menu__item${extra} fab-menu__action ${cls}"
        role="menuitem" data-id="${escHtml(tire.id)}" style="--fab-stagger: ${stagger}">
        <span data-icon="${icon}" aria-hidden="true"></span>
        ${label}
      </button>`;
  return `
    <div class="card-menu__backdrop js-detail-menu-close"></div>
    <div class="fab-menu__actions" role="menu" aria-label="${t("tires.operations")}">
      ${item("js-reactivate-tire", "refresh-cw", t("tires.reactivate"), 1)}
      ${item("js-delete-inactive-tire", "trash-2", "حذف", 0, " card-menu__item--danger")}
    </div>
    <button type="button" class="btn btn--filled fab-menu__toggle js-detail-menu-toggle"
      aria-haspopup="menu" aria-expanded="${open}"
      aria-label="${t("tires.operations")}">
      <span class="fab-menu__toggle-icon" aria-hidden="true">
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--open" data-icon="x"></span>
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--closed" data-icon="settings-2"></span>
      </span>
      ${t("tires.operations")}
    </button>`;
}

function tiresListOperationsMenuHtml(open: boolean, hasVehicle: boolean): string {
  const disabled = hasVehicle ? "" : "disabled";
  return `
    <div class="card-menu__backdrop js-list-menu-close"></div>
    <div class="fab-menu__actions" role="menu" aria-label="${t("tires.operations")}">
      <button type="button" class="card-menu__item fab-menu__action js-rotate" role="menuitem" ${disabled} style="--fab-stagger: 1">
        <span data-icon="refresh-cw" aria-hidden="true"></span>
        ${t("tires.rotate")}
      </button>
      <button type="button" class="card-menu__item fab-menu__action js-replace" role="menuitem" ${disabled} style="--fab-stagger: 0">
        <span data-icon="replace" aria-hidden="true"></span>
        ${t("tires.replace")}
      </button>
    </div>
    <button type="button" class="btn btn--filled fab-menu__toggle js-list-menu-toggle"
      aria-haspopup="menu" aria-expanded="${open}"
      aria-label="${t("tires.operations")}">
      <span class="fab-menu__toggle-icon" aria-hidden="true">
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--open" data-icon="x"></span>
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--closed" data-icon="settings-2"></span>
      </span>
      ${t("tires.operations")}
    </button>
  `;
}

function setTireMenuOpen(container: HTMLElement, open: boolean): void {
  state.detailMenuOpen = open;
  container.querySelectorAll<HTMLElement>(".fab-menu").forEach((menu) => {
    menu.classList.toggle("fab-menu--open", open);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-detail-menu-toggle").forEach((button) => {
    button.setAttribute("aria-expanded", String(open));
  });
}

function setTireListMenuOpen(container: HTMLElement, open: boolean): void {
  state.listMenuOpen = open;
  container.querySelectorAll<HTMLElement>(".fab-menu").forEach((menu) => {
    menu.classList.toggle("fab-menu--open", open);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-list-menu-toggle").forEach((button) => {
    button.setAttribute("aria-expanded", String(open));
  });
}

/** Tire type from a form field; anything but "used" counts as new. */
function readCondition(raw: FormDataEntryValue | null): TireCondition {
  return raw === "used" ? "used" : "new";
}

function numberOrNull(raw: FormDataEntryValue | null): number | null {
  const text = String(raw ?? "").trim();
  if (text === "") return null;
  const value = Number(toLatinDigits(text).replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

function fail(container: HTMLElement, _message: string): void {
  // The form stays open with its values; tire pages show no result notice.
  redraw(container);
}

async function submitInstall(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving) return;
  if (state.installMode === "pair") return submitPairInstall(container, form);
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  const brand = String(data.get("brand") ?? "").trim();
  if (brand === "") return fail(container, t("tires.errorGeneric"));
  await saveWithForm(
    container,
    form,
    () =>
      createTire({
        vehicleId,
        brand,
        // The install form no longer asks for a model; the field stays null.
        model: null,
        dotCode: String(data.get("dotCode") ?? "").trim() || null,
        installationDate: String(data.get("installationDate") ?? todayIso()),
        installationOdometer: numberOrNull(data.get("installationOdometer")) ?? 0,
        purchasePrice: numberOrNull(data.get("purchasePrice")),
        expectedLifespanKm:
          numberOrNull(data.get("expectedLifespanKm")) ?? DEFAULT_TIRE_LIFESPAN_KM,
        condition: readCondition(data.get("condition")),
        previousKilometers: numberOrNull(data.get("previousKilometers")),
        position: String(data.get("position") ?? "front_left") as TirePosition,
        notes: String(data.get("notes") ?? ""),
      }),
  );
}

/** Paired install: two identical tires on one axle, one shared event. */
async function submitPairInstall(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving) return;
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  const brand = String(data.get("brand") ?? "").trim();
  if (brand === "") return fail(container, t("tires.errorGeneric"));

  // The form field wins; it defaults to the axle of the clicked wheel.
  const submittedAxle = String(data.get("pairAxle") ?? "");
  const axle: TireAxle | null =
    submittedAxle === "front" || submittedAxle === "rear"
      ? submittedAxle
      : (state.pairAxle ??
        (state.modal?.kind === "install"
          ? axleOf(state.modal.position)
          : null));
  if (axle == null) return fail(container, t("tires.errorGeneric"));
  const positions = [...AXLE_POSITIONS[axle]];
  // Only a real active tire on THIS axle needs the replacement confirmation.
  if (axleHasActiveTire(store.get(), vehicleId, axle) && data.get("confirmReplace") == null) {
    return fail(container, t("tires.errorPairConfirm"));
  }

  await saveWithForm(
    container,
    form,
    () =>
      createTirePair({
        vehicleId,
        brand,
        model: null,
        dotCode: String(data.get("dotCode") ?? "").trim() || null,
        installationDate: String(data.get("installationDate") ?? todayIso()),
        installationOdometer: numberOrNull(data.get("installationOdometer")) ?? 0,
        totalPrice: numberOrNull(data.get("totalPrice")),
        expectedLifespanKm:
          numberOrNull(data.get("expectedLifespanKm")) ?? DEFAULT_TIRE_LIFESPAN_KM,
        condition: readCondition(data.get("condition")),
        previousKilometers: numberOrNull(data.get("previousKilometers")),
        positions,
        notes: String(data.get("notes") ?? ""),
      }),
  );
}

async function submitRotate(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving) return;
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  const pattern = (data.get("pattern") as RotationPattern) ?? state.rotatePattern;
  const dataset = store.get();
  const active = dataset.tires.filter(
    (tire) => tire.vehicleId === vehicleId && tire.status === "active",
  );

  let assignments = undefined;
  if (pattern === "manual") {
    // The drag board holds the plan; only real changes become assignments.
    const plan = manualPlan(vehicleId);
    assignments = active
      .map((tire) => ({
        tireId: tire.id,
        fromPosition: tire.currentPosition,
        toPosition: plan[tire.id] ?? tire.currentPosition,
      }))
      .filter((assignment) => assignment.toPosition !== assignment.fromPosition);
    if (assignments.length === 0) return fail(container, t("tires.manualHint"));
  }

  await saveWithForm(
    container,
    form,
    () =>
      rotateVehicleTires({
        vehicleId,
        pattern,
        assignments,
        eventDate: String(data.get("eventDate") ?? todayIso()),
        odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
        notes: String(data.get("notes") ?? ""),
      }),
  );
}

async function submitReplace(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving) return;
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  if (state.replaceSelection.length === 0) {
    return fail(container, t("tires.selectTires"));
  }

  // Paired mode writes one shared new-tire spec for both wheels; the total
  // price is split per tire, like ثبت جفتی in the install form.
  const selected = store
    .get()
    .tires.filter(
      (tire) =>
        tire.vehicleId === vehicleId &&
        tire.status === "active" &&
        state.replaceSelection.includes(tire.id),
    );
  const pair = state.replacePairMode ? pairReplaceTarget(selected) : null;
  let replacements: TireReplacement[];
  let totalCost: number | null;
  if (pair != null) {
    const totalPrice = numberOrNull(data.get("new-pair-total"));
    const perTirePrice = totalPrice != null ? Math.round(totalPrice / 2) : null;
    const newTire = {
      brand: String(data.get("new-pair-brand") ?? "").trim(),
      model: null,
      dotCode: String(data.get("new-pair-dot") ?? "").trim() || null,
      purchasePrice: perTirePrice,
      expectedLifespanKm:
        numberOrNull(data.get("new-pair-lifespan")) ?? DEFAULT_TIRE_LIFESPAN_KM,
      condition: readCondition(data.get("new-pair-condition")),
      previousKilometers: numberOrNull(data.get("new-pair-previous-km")),
      notes: "",
    };
    replacements = pair.tires.map((tire) => ({ oldTireId: tire.id, newTire }));
    totalCost = totalPrice;
  } else {
    replacements = state.replaceSelection.map((oldTireId) => ({
      oldTireId,
      newTire: {
        brand: String(data.get(`new-${oldTireId}-brand`) ?? "").trim(),
        model: null,
        dotCode: String(data.get(`new-${oldTireId}-dot`) ?? "").trim() || null,
        purchasePrice: numberOrNull(data.get(`new-${oldTireId}-price`)),
        expectedLifespanKm:
          numberOrNull(data.get(`new-${oldTireId}-lifespan`)) ?? DEFAULT_TIRE_LIFESPAN_KM,
        condition: readCondition(data.get(`new-${oldTireId}-condition`)),
        previousKilometers: numberOrNull(data.get(`new-${oldTireId}-previous-km`)),
        notes: "",
      },
    }));
    totalCost = replacements.reduce(
      (sum, replacement) => sum + (replacement.newTire.purchasePrice ?? 0),
      0,
    );
  }

  await saveWithForm(
    container,
    form,
    () =>
      replaceVehicleTires({
        vehicleId,
        replacements,
        eventDate: String(data.get("eventDate") ?? todayIso()),
        odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
        totalCost,
        notes: String(data.get("notes") ?? ""),
      }),
    () => {
      state.replaceSelection = [];
      state.replacePairMode = false;
    },
  );
}

async function submitEdit(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving || state.modal?.kind !== "edit") return;
  const tireId = state.modal.tireId;
  commitDateFields(form);
  const data = new FormData(form);
  const brand = String(data.get("brand") ?? "").trim();
  if (brand === "") return fail(container, t("tires.errorGeneric"));
  await saveWithForm(
    container,
    form,
    () =>
      updateTire({
        tireId,
        brand,
        // Model is not editable; keep whatever the tire already has.
        model: store.get().tires.find((t) => t.id === tireId)?.model ?? null,
        dotCode: String(data.get("dotCode") ?? "").trim() || null,
        installationDate: String(data.get("installationDate") ?? todayIso()),
        installationOdometer: numberOrNull(data.get("installationOdometer")) ?? 0,
        purchasePrice: numberOrNull(data.get("purchasePrice")),
        expectedLifespanKm:
          numberOrNull(data.get("expectedLifespanKm")) ?? DEFAULT_TIRE_LIFESPAN_KM,
        condition: readCondition(data.get("condition")),
        previousKilometers: numberOrNull(data.get("previousKilometers")),
        notes: String(data.get("notes") ?? ""),
      }),
  );
}

async function submitMove(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.modal?.kind !== "move") return;
  const tireId = state.modal.tireId;
  const data = new FormData(form);
  await saveWithForm(
    container,
    form,
    () =>
      moveVehicleTire({
        tireId,
        toPosition: String(data.get("toPosition") ?? "") as TirePosition,
        eventDate: String(data.get("eventDate") ?? todayIso()),
        odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
        notes: "",
      }),
  );
}

async function submitDeactivate(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving || state.modal?.kind !== "deactivate") return;
  const tireId = state.modal.tireId;
  const data = new FormData(form);
  await saveWithForm(
    container,
    form,
    () =>
      deactivateVehicleTire({
        tireId,
        eventDate: String(data.get("eventDate") ?? todayIso()),
        odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
        notes: "",
      }),
  );
}

async function submitReactivate(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  if (state.saving || state.modal?.kind !== "reactivate") return;
  const tireId = state.modal.tireId;
  const data = new FormData(form);
  await saveWithForm(
    container,
    form,
    () =>
      reactivateVehicleTire({
        tireId,
        position: String(data.get("position") ?? "spare") as TirePosition,
        eventDate: String(data.get("eventDate") ?? todayIso()),
        odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
        notes: "",
      }),
  );
}
