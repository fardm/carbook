import { todayIso } from "../domain/calendar";
import { calculateTire, tireHistory } from "../domain/tire-calculations";
import type {
  RotationPattern,
  Tire,
  TireCondition,
  TireEvent,
  TireEventItem,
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
  type TireAxle,
} from "../domain/tire-utils";
import { t, type MessageKey } from "../i18n";
import type { Reminder } from "../domain/types";
import {
  createTire,
  createTirePair,
  deactivateVehicleTire,
  getEventTires,
  getInactiveTiresForVehicle,
  getTireReminder,
  getVehicleTireHistory,
  moveVehicleTire,
  reactivateVehicleTire,
  replaceVehicleTires,
  rotateVehicleTires,
  saveTireReminder,
  updateTire,
} from "../services/tire-service";
import { store } from "../state/store";
import { currencyLabel } from "../ui/currency";
import { bindDateFields, dateFieldHtml } from "../ui/date-field";
import { escHtml } from "../ui/escape";
import { alignFabBar } from "../ui/fab";
import { bindFloatingFields } from "../ui/floating-field";
import { faNum, formatDate, toLatinDigits } from "../ui/format";
import { applyIcons } from "../ui/icons";
import { tireDetailHash, tireIdFromHash } from "../ui/router";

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
  | { kind: "reminder"; tireId: string }
  | null;

interface TiresViewState {
  vehicleId: string | null;
  modal: TireModal;
  formValues: Record<string, string>;
  error: string;
  rotatePattern: RotationPattern;
  replaceSelection: string[];
  reminderNotice: string;
  /** Install form mode: one tire or two identical tires of one axle. */
  installMode: "single" | "pair";
  /** Vehicle picker popover is open (same pattern as the services page). */
  vehicleMenuOpen: boolean;
}

const state: TiresViewState = {
  vehicleId: null,
  modal: null,
  formValues: {},
  error: "",
  rotatePattern: "front_to_rear",
  replaceSelection: [],
  reminderNotice: "",
  installMode: "single",
  vehicleMenuOpen: false,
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

const STATUS_LABELS: Record<Tire["status"], MessageKey> = {
  active: "tires.statusActive",
  inactive: "tires.statusInactive",
};

const CONDITION_LABELS: Record<TireCondition, MessageKey> = {
  new: "tires.conditionNew",
  used: "tires.conditionUsed",
};

export function renderTires(container: HTMLElement): () => void {
  state.modal = null;
  state.error = "";
  state.reminderNotice = "";
  state.vehicleMenuOpen = false;
  state.installMode = "single";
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
    </div>
  `;
}

function listFabHtml(tireId: string | null): string {
  if (tireId) {
    const tire = store.get().tires.find((candidate) => candidate.id === tireId);
    if (!tire || tire.status !== "active") return "";
    // Mobile-only twin of the detail header actions (the inline header
    // actions are hidden below 900px by the shared page-header rules).
    return `
      <div class="fab-bar fab-bar--page tire-fab">
        <button type="button" class="btn btn--secondary js-tire-reminder" data-id="${escHtml(tire.id)}"
          aria-label="${t("tires.createReminder")}">
          <span data-icon="bell"></span><span class="tire-fab__label">${t("tires.createReminder")}</span>
        </button>
        <button type="button" class="btn btn--secondary js-edit-tire" data-id="${escHtml(tire.id)}"
          aria-label="${t("tires.edit")}">
          <span data-icon="pencil"></span><span class="tire-fab__label">${t("tires.edit")}</span>
        </button>
        <button type="button" class="btn btn--secondary js-move-tire" data-id="${escHtml(tire.id)}"
          aria-label="${t("tires.move")}">
          <span data-icon="refresh-cw"></span><span class="tire-fab__label">${t("tires.move")}</span>
        </button>
        <button type="button" class="btn btn--secondary js-deactivate-tire" data-id="${escHtml(tire.id)}"
          aria-label="${t("tires.deactivate")}">
          <span data-icon="trash-2"></span><span class="tire-fab__label">${t("tires.deactivate")}</span>
        </button>
      </div>
    `;
  }
  const hasVehicle = store.get().vehicles.length > 0;
  return `
    <div class="fab-bar fab-bar--page tire-fab">
      <button type="button" class="btn btn--secondary js-rotate" ${hasVehicle ? "" : "disabled"}
        aria-label="${t("tires.rotate")}">
        <span data-icon="refresh-cw"></span><span class="tire-fab__label">${t("tires.rotate")}</span>
      </button>
      <button type="button" class="btn btn--secondary js-replace" ${hasVehicle ? "" : "disabled"}
        aria-label="${t("tires.replace")}">
        <span data-icon="repeat"></span><span class="tire-fab__label">${t("tires.replace")}</span>
      </button>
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

    ${
      state.reminderNotice
        ? `<div class="box box--success" role="status">${escHtml(state.reminderNotice)}</div>`
        : ""
    }

    <div class="services-toolbar-row">
      <div class="services-toolbar tire-toolbar">
        ${tireVehicleGroupHtml(dataset, vehicleId)}
        <div class="page-header__actions tire-page-actions">
          <button type="button" class="btn btn--secondary js-rotate">
            <span data-icon="refresh-cw"></span>${t("tires.rotate")}
          </button>
          <button type="button" class="btn btn--secondary js-replace">
            <span data-icon="repeat"></span>${t("tires.replace")}
          </button>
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
          <span class="tire-car__front-label">${t("tires.frontDirection")}</span>
          <div class="tire-car__slot tire-car__slot--fl">${slot("front_left")}</div>
          <div class="tire-car__slot tire-car__slot--fr">${slot("front_right")}</div>
          <div class="tire-car__slot tire-car__slot--rl">${slot("rear_left")}</div>
          <div class="tire-car__slot tire-car__slot--rr">${slot("rear_right")}</div>
          <div class="tire-car__trunk">
            <span class="tire-car__trunk-label">${t("tires.trunk")}</span>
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
  return `
    <section class="card">
      <h2 class="card__title">${t("tires.inactiveList")}</h2>
      <p class="tire-muted">${t("tires.inactiveHint")}</p>
      <ul class="item-list">
        ${inactive.map(inactiveTireRowHtml).join("")}
      </ul>
    </section>
  `;
}

function inactiveTireRowHtml(tire: Tire): string {
  const name = `${escHtml(tire.brand)}${tire.model ? ` ${escHtml(tire.model)}` : ""}`;
  const condition = t(CONDITION_LABELS[tire.condition ?? "new"]);
  return `
    <li class="item-list__row">
      <a class="item-list__main" href="${tireDetailHash(tire.id)}">
        <span class="item-list__icon" data-icon="tire"></span>
        <div class="item-list__info">
          <div class="item-list__name">${name}</div>
          <div class="item-list__meta">${escHtml(tire.id)} — ${condition}</div>
        </div>
      </a>
      <div class="item-list__actions">
        <button type="button" class="btn btn--text js-reactivate-tire" data-id="${escHtml(tire.id)}">
          ${t("tires.reactivate")}
        </button>
      </div>
    </li>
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
  const calc = calculateTire(tire, vehicle);
  const name = `${tire.brand}${tire.model ? ` ${tire.model}` : ""}`;
  return `
    <button type="button" class="tire-slot tire-slot--${calc.healthStatus} js-open-tire"
      data-id="${escHtml(tire.id)}" aria-label="${label} — ${escHtml(name)}">
      <span class="tire-slot__position">${label}</span>
      <span class="tire-slot__brand">${escHtml(name)}</span>
      ${tire.dotCode ? `<span class="tire-slot__id">${escHtml(tire.dotCode)}</span>` : ""}
      <span class="tire-slot__meta">
        <span>${faNum(calc.healthPercentage)}٪</span>
        <span>${faNum(calc.kilometersUsed)} ${t("tires.kmUnit")}</span>
      </span>
      <span class="tire-health-bar" aria-hidden="true">
        <span class="tire-health-bar__fill tire-health-bar__fill--${calc.healthStatus}"
          style="width:${calc.healthPercentage}%"></span>
      </span>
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

function eventCardHtml(event: TireEvent): string {
  const dataset = store.get();
  const items = getEventTires(event);
  const rows = items
    .map(({ item, tire }) => {
      const name = tire
        ? `${escHtml(tire.brand)}${tire.model ? ` ${escHtml(tire.model)}` : ""}`
        : "—";
      const id = escHtml(item.tireId);
      const change =
        item.fromPosition || item.toPosition
          ? positionChangeLabel(item.fromPosition, item.toPosition)
          : "";
      const status = item.newStatus
        ? ` — ${t(STATUS_LABELS[item.newStatus])}`
        : "";
      const newTire = item.newTireId
        ? ` — ${t("tires.eventReplacement")} ${escHtml(item.newTireId)}`
        : "";
      return `<li class="tire-history__tire">${name} <span class="tire-muted">${id}</span>${
        change ? ` — ${change}` : ""
      }${status}${newTire}</li>`;
    })
    .join("");
  return `
    <li class="tire-history__event card">
      <div class="tire-history__head">
        <span class="tire-event-chip tire-event-chip--${event.eventType}">
          ${t(EVENT_LABELS[event.eventType])}
        </span>
        <span class="tire-muted">${formatDate(event.eventDate)}</span>
        <span class="tire-muted">${faNum(event.odometerAtEvent)} ${t("tires.kmUnit")}</span>
      </div>
      ${event.notes ? `<p class="tire-history__notes">${escHtml(event.notes)}</p>` : ""}
      <ul class="tire-history__tires">${rows}</ul>
      ${
        event.totalCost != null
          ? `<p class="tire-muted">${t("tires.price")}: ${faNum(event.totalCost)} ${currencyLabel(
              dataset.settings.currency,
            )}</p>`
          : ""
      }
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
  const calc = calculateTire(tire, vehicle ?? { currentOdometer: null });
  const history = tireHistory(dataset, tire.id);

  return `
    <div class="page-header">
      <div>
        <a class="btn btn--text tire-back-link" href="#/tires">
          <span data-icon="arrow-right"></span>${t("tires.back")}
        </a>
        <h1 class="view-title">${escHtml(tire.brand)}${
          tire.model ? ` ${escHtml(tire.model)}` : ""
        }</h1>
      </div>
      <div class="page-header__actions tire-page-actions">
        ${
          tire.status === "active"
            ? `<button type="button" class="btn btn--secondary js-tire-reminder" data-id="${escHtml(tire.id)}">
                <span data-icon="bell"></span>${t("tires.createReminder")}
              </button>`
            : ""
        }
        <button type="button" class="btn btn--secondary js-edit-tire" data-id="${escHtml(tire.id)}">
          <span data-icon="pencil"></span>${t("tires.edit")}
        </button>
        ${
          tire.status === "active"
            ? `<button type="button" class="btn btn--secondary js-move-tire" data-id="${escHtml(tire.id)}">${t("tires.move")}</button>
                <button type="button" class="btn btn--secondary js-deactivate-tire" data-id="${escHtml(tire.id)}">${t("tires.deactivate")}</button>`
            : `<button type="button" class="btn btn--filled js-reactivate-tire" data-id="${escHtml(tire.id)}">${t("tires.reactivate")}</button>`
        }
      </div>
    </div>

    ${
      state.reminderNotice
        ? `<div class="box box--success" role="status">${escHtml(state.reminderNotice)}</div>`
        : ""
    }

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
          <div class="status-card__secondary">${faNum(calc.kilometersUsed)} ${t(
            "tires.kmUnit",
          )} ${t("tires.usage")}</div>
        </article>
        <article class="status-card">
          <span class="status-card__icon" data-icon="calendar" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("tires.suggestedDate")}</h3>
          <div class="status-card__value">${
            calc.suggestedReplacementDate
              ? formatDate(calc.suggestedReplacementDate)
              : t("maintenance.detail.notRecorded")
          }</div>
          <div class="status-card__secondary">${t("tires.installedAt")}: ${formatDate(
            tire.installationDate,
          )}</div>
        </article>
        <article class="status-card">
          <span class="status-card__icon" data-icon="gauge" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("tires.suggestedOdometer")}</h3>
          <div class="status-card__value">${
            calc.suggestedReplacementOdometer != null
              ? `${faNum(calc.suggestedReplacementOdometer)}<small class="status-card__unit">${t(
                  "tires.kmUnit",
                )}</small>`
              : t("maintenance.detail.notRecorded")
          }</div>
          <div class="status-card__secondary">${
            calc.estimatedRemainingKm != null
              ? `${faNum(calc.estimatedRemainingKm)} ${t("tires.kmUnit")} ${t("tires.remainingLife")}`
              : "—"
          }</div>
        </article>
      </div>
    </section>

    <section class="card">
      <h2 class="card__title">${t("tires.details")}</h2>
      <dl class="info-list">
        ${infoRow("tires.tireId", escHtml(tire.id))}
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

    ${accordionHtml(
      t("tires.history"),
      history.length === 0
        ? `<p class="tire-muted">${t("tires.noHistory")}</p>`
        : `<ul class="tire-history">${history
            .map(({ event, item }) => tireHistoryRowHtml(event, item))
            .join("")}</ul>`,
    )}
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

function tireHistoryRowHtml(event: TireEvent, item: TireEventItem): string {
  return `
    <li class="tire-history__event card">
      <div class="tire-history__head">
        <span class="tire-event-chip tire-event-chip--${event.eventType}">${t(
          EVENT_LABELS[event.eventType],
        )}</span>
        <span class="tire-muted">${formatDate(event.eventDate)}</span>
        <span class="tire-muted">${faNum(event.odometerAtEvent)} ${t("tires.kmUnit")}</span>
      </div>
      ${event.notes ? `<p class="tire-history__notes">${escHtml(event.notes)}</p>` : ""}
      <p class="tire-muted">${
        item.fromPosition || item.toPosition
          ? positionChangeLabel(item.fromPosition, item.toPosition)
          : ""
      }${item.newStatus ? ` — ${t(STATUS_LABELS[item.newStatus])}` : ""}</p>
    </li>
  `;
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
            : state.modal.kind === "reminder"
              ? tireReminderModalHtml(state.modal.tireId)
              : state.modal.kind === "move"
                ? moveModalHtml(state.modal.tireId)
                : state.modal.kind === "reactivate"
                  ? reactivateModalHtml(state.modal.tireId)
                  : deactivateModalHtml(state.modal.tireId);
  return `<div class="modal-overlay">${content}</div>`;
}

function errorHtml(): string {
  return state.error
    ? `<div class="box box--danger" role="alert"><span data-icon="triangle-alert"></span><span>${escHtml(
        state.error,
      )}</span></div>`
    : "";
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

/**
 * Paired mode: pick the axle, then show the two target positions with the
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
      <div class="tire-pair-box__row">
        <span class="tire-pair-box__key">${t("tires.pairAxle")}</span>
        <strong class="tire-pair-box__value">${
          axle === "front" ? t("tires.axleFront") : t("tires.axleRear")
        }</strong>
      </div>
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
  const axle = axleOf(position);
  // Paired install needs an axle; the spare has none, so only single mode there.
  const pairMode = state.installMode === "pair" && axle != null;
  const freePositions = ALL_TIRE_POSITIONS.filter(
    (pos) => activeTireAt(dataset, vehicleId, pos) == null,
  );
  const selected = freePositions.includes(position) ? position : freePositions[0];
  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${t("tires.installTitle")}">
      <form id="tire-install-form" class="form" novalidate>
        <div class="form__title">${t("tires.installTitle")}</div>
        ${errorHtml()}
        ${installModeHtml(pairMode, axle != null)}
        <div class="form__grid">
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
                             pos === selected ? "selected" : ""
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
                : ""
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
        ${errorHtml()}
        <div class="field">
          <span class="field__label">${t("tires.rotate")}</span>
          <div class="tire-patterns">
            ${patternOption("front_to_rear", "tires.patternFrontRear", pattern)}
            ${patternOption("cross", "tires.patternCross", pattern)}
            ${patternOption("manual", "tires.patternManual", pattern)}
          </div>
        </div>
        ${
          pattern === "manual"
            ? `<div class="form__grid">${active
                .map((tire) => manualPositionField(tire))
                .join("")}</div>
               <p class="field__hint">${t("tires.manualHint")}</p>`
            : preview
        }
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

function manualPositionField(tire: Tire): string {
  const key = `target-${tire.id}`;
  const selected = formValue(key, tire.currentPosition);
  return `
    <div class="field">
      <label class="field__label" for="${escHtml(key)}">${escHtml(tire.brand)} (${escHtml(
        tire.id,
      )})</label>
      <select class="field__input js-manual-target" id="${escHtml(key)}" name="${escHtml(key)}"
        data-tire-id="${escHtml(tire.id)}">
        ${ALL_TIRE_POSITIONS.map(
          (pos) =>
            `<option value="${pos}" ${pos === selected ? "selected" : ""}>${getTirePositionDisplayName(
              pos,
            )}</option>`,
        ).join("")}
      </select>
    </div>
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

  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${t("tires.replaceTitle")}">
      <form id="tire-replace-form" class="form" novalidate>
        <div class="form__title">${t("tires.replaceTitle")}</div>
        <p class="tire-muted">${t("tires.replaceHint")}</p>
        ${errorHtml()}
        <div class="field">
          <span class="field__label">${t("tires.selectTires")}</span>
          <div class="tire-replace-list">
            ${active
              .map(
                (tire) => `
              <label class="tire-replace-row">
                <input type="checkbox" class="js-replace-select" value="${escHtml(tire.id)}"
                  ${state.replaceSelection.includes(tire.id) ? "checked" : ""} />
                <span class="tire-replace-row__main">
                  <strong>${escHtml(tire.brand)}${tire.model ? ` ${escHtml(tire.model)}` : ""}</strong>
                  <span class="tire-muted">${escHtml(tire.id)} — ${getTirePositionDisplayName(
                    tire.currentPosition,
                  )}</span>
                </span>
              </label>
            `,
              )
              .join("")}
          </div>
        </div>

        ${selected
          .map((tire) => replacementBlockHtml(tire))
          .join("")}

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

function replacementBlockHtml(tire: Tire): string {
  const prefix = `new-${tire.id}`;
  const condition = formValue(`${prefix}-condition`, "new");
  return `
    <section class="tire-replace-block card">
      <h3 class="card__title">${escHtml(tire.brand)} — ${getTirePositionDisplayName(
        tire.currentPosition,
      )}</h3>
      <p class="tire-muted">${t("tires.replaceInactiveHint")}</p>
      <p class="field__label">${t("tires.newTireInfo")}</p>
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
          <label class="field__label" for="${prefix}-price">${t("tires.price")}</label>
          <input class="field__input" id="${prefix}-price" name="${prefix}-price" type="number"
            inputmode="numeric" min="0" step="1" value="${escHtml(formValue(`${prefix}-price`))}" />
        </div>
        <div class="field">
          <label class="field__label" for="${prefix}-lifespan">${t("tires.lifespan")}</label>
          <input class="field__input" id="${prefix}-lifespan" name="${prefix}-lifespan" type="number"
            inputmode="numeric" min="1" step="1"
            value="${escHtml(formValue(`${prefix}-lifespan`, String(DEFAULT_TIRE_LIFESPAN_KM)))}" />
        </div>
      </div>
    </section>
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
        ${errorHtml()}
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
            <span class="field__label">${t("tires.position")}</span>
            <p class="field__static">${
              tire.status === "active"
                ? getTirePositionDisplayName(tire.currentPosition)
                : t("tires.statusInactive")
            }</p>
            <p class="field__hint">${t("tires.positionLocked")}</p>
          </div>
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

/**
 * Tire replacement reminder form — the same create/edit flow as service
 * reminders: nothing is saved until the user confirms, and every value stays
 * editable. An existing tire reminder opens prefilled.
 */
function tireReminderModalHtml(tireId: string): string {
  const dataset = store.get();
  const tire = dataset.tires.find((candidate) => candidate.id === tireId);
  if (!tire) return "";
  const existing: Reminder | null = getTireReminder(tireId);
  const vehicle = dataset.vehicles.find((v) => v.id === tire.vehicleId);
  const calc = calculateTire(tire, vehicle ?? { currentOdometer: null });
  const defaultTitle = `جایگزینی لاستیک ${tire.brand}${tire.model ? ` ${tire.model}` : ""}`;
  const defaultDate = existing?.dueDate ?? calc.suggestedReplacementDate ?? "";
  const defaultKm =
    existing?.dueMileage ?? calc.suggestedReplacementOdometer;
  const existingDays = existing?.notificationOffsets.find(
    (offset) => offset.days != null,
  )?.days;

  return `
    <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true" aria-label="${
      existing ? t("tires.reminderEditTitle") : t("tires.reminderTitle")
    }">
      <form id="tire-reminder-form" class="form" novalidate>
        <div class="form__title">${
          existing ? t("tires.reminderEditTitle") : t("tires.reminderTitle")
        }</div>
        <p class="tire-muted">${t("tires.reminderHint")}</p>
        ${errorHtml()}
        <div class="form__grid">
          <div class="field">
            <label class="field__label" for="tire-reminder-title">${t("reminders.titleLabel")}</label>
            <input class="field__input" id="tire-reminder-title" name="title" type="text"
              value="${escHtml(formValue("title", existing?.title ?? defaultTitle))}" />
          </div>
          <div class="field">
            <label class="field__label" for="tire-reminder-date">${t("tires.reminderDate")}</label>
            ${dateFieldHtml({
              fieldId: "tire-reminder-date",
              name: "dueDate",
              value: formValue("dueDate", defaultDate),
              label: t("tires.reminderDate"),
            })}
          </div>
          <div class="field">
            <label class="field__label" for="tire-reminder-km">${t("tires.reminderMileage")}</label>
            <input class="field__input" id="tire-reminder-km" name="dueMileage" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(
                formValue("dueMileage", defaultKm != null ? String(defaultKm) : ""),
              )}" />
          </div>
          <div class="field">
            <label class="field__label" for="tire-reminder-days">${t("tires.reminderAdvanceDays")}</label>
            <input class="field__input" id="tire-reminder-days" name="advanceDays" type="number"
              inputmode="numeric" min="0" step="1"
              value="${escHtml(
                formValue("advanceDays", existingDays != null ? String(existingDays) : "30"),
              )}" />
          </div>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("tires.saveReminder")}</button>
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
  return `
    <div class="modal modal--wide" role="dialog" aria-modal="true" aria-label="${t("tires.moveTitle")}">
      <form id="tire-move-form" class="form" novalidate>
        <div class="form__title">${t("tires.moveTitle")}</div>
        ${errorHtml()}
        <div class="field">
          <label class="field__label" for="tire-move-target">${t("tires.newPosition")}</label>
          <select class="field__input" id="tire-move-target" name="toPosition">
            ${ALL_TIRE_POSITIONS.filter((pos) => pos !== tire.currentPosition)
              .map(
                (pos) =>
                  `<option value="${pos}" ${occupied.has(pos) ? "disabled" : ""}>${getTirePositionDisplayName(
                    pos,
                  )}${occupied.has(pos) ? ` (${t("tires.emptyPosition")})` : ""}</option>`,
              )
              .join("")}
          </select>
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
          <button type="submit" class="btn btn--filled">${t("tires.doMove")}</button>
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
        ${errorHtml()}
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
  const freePositions = ALL_TIRE_POSITIONS.filter((position) =>
    isFreePosition(dataset, tire.vehicleId, position),
  );
  return `
    <div class="modal modal--wide" role="dialog" aria-modal="true" aria-label="${t("tires.reactivateTitle")}">
      <form id="tire-reactivate-form" class="form" novalidate>
        <div class="form__title">${t("tires.reactivateTitle")}</div>
        <p class="tire-muted">${t("tires.reactivateHint")}</p>
        ${errorHtml()}
        <div class="field">
          <label class="field__label" for="tire-reactivate-position">${t("tires.newPosition")}</label>
          <select class="field__input" id="tire-reactivate-position" name="position">
            ${freePositions
              .map(
                (position) =>
                  `<option value="${position}" ${
                    formValue("position", "spare") === position ? "selected" : ""
                  }>${getTirePositionDisplayName(position)}</option>`,
              )
              .join("")}
          </select>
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
  // A tire can only be added by clicking an empty slot in the schematic.
  container.querySelectorAll<HTMLButtonElement>(".js-install-slot").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.installMode = "single";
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
      state.modal = { kind: "rotate" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-replace").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.replaceSelection = [];
      state.modal = { kind: "replace" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-cancel-modal").forEach((button) => {
    button.addEventListener("click", () => {
      state.modal = null;
      state.error = "";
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
      closeForm();
      state.modal = { kind: "reactivate", tireId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-edit-tire").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.modal = { kind: "edit", tireId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-tire-reminder").forEach((button) => {
    button.addEventListener("click", () => {
      closeForm();
      state.modal = { kind: "reminder", tireId: button.dataset.id ?? "" };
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
      state.error = "";
      redraw(container);
    });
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

  // Rotation pattern + manual-target conflict prevention.
  container.querySelectorAll<HTMLInputElement>('input[name="pattern"]').forEach((input) => {
    input.addEventListener("change", () => {
      state.rotatePattern = (input.value as RotationPattern) ?? "front_to_rear";
      state.error = "";
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLSelectElement>(".js-manual-target").forEach((select) => {
    select.addEventListener("change", () => syncManualTargets(container));
  });
  syncManualTargets(container);

  // Replacement selection drives which new-tire blocks appear.
  container.querySelectorAll<HTMLInputElement>(".js-replace-select").forEach((input) => {
    input.addEventListener("change", () => {
      const id = input.value;
      state.replaceSelection = input.checked
        ? [...new Set([...state.replaceSelection, id])]
        : state.replaceSelection.filter((candidate) => candidate !== id);
      state.error = "";
      redraw(container);
    });
  });

  container.querySelector<HTMLFormElement>("#tire-install-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitInstall(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-rotate-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitRotate(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-replace-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitReplace(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-edit-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitEdit(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-reminder-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitTireReminder(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-move-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitMove(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-deactivate-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitDeactivate(container, event.currentTarget as HTMLFormElement);
  });
  container.querySelector<HTMLFormElement>("#tire-reactivate-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitReactivate(container, event.currentTarget as HTMLFormElement);
  });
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

/** Disables a target position that another tire's select already uses. */
function syncManualTargets(container: HTMLElement): void {
  const selects = Array.from(
    container.querySelectorAll<HTMLSelectElement>(".js-manual-target"),
  );
  for (const select of selects) {
    for (const option of Array.from(select.options)) {
      const taken = selects.some(
        (other) => other !== select && other.value === option.value,
      );
      option.disabled = taken;
    }
  }
}

function closeForm(): void {
  state.formValues = {};
  state.error = "";
  state.reminderNotice = "";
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

function fail(container: HTMLElement, message: string): void {
  state.error = message;
  redraw(container);
}

function submitInstall(container: HTMLElement, form: HTMLFormElement): void {
  if (state.installMode === "pair") return submitPairInstall(container, form);
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  const brand = String(data.get("brand") ?? "").trim();
  if (brand === "") return fail(container, t("tires.errorGeneric"));
  try {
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
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  redraw(container);
}

/** Paired install: two identical tires on one axle, one shared event. */
function submitPairInstall(container: HTMLElement, form: HTMLFormElement): void {
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  const brand = String(data.get("brand") ?? "").trim();
  if (brand === "") return fail(container, t("tires.errorGeneric"));

  const axle =
    state.modal?.kind === "install" ? axleOf(state.modal.position) : null;
  if (axle == null) return fail(container, t("tires.errorGeneric"));
  const positions = [...AXLE_POSITIONS[axle]];
  const dataset = store.get();
  const occupied = positions.some(
    (position) => activeTireAt(dataset, vehicleId, position) != null,
  );
  if (occupied && data.get("confirmReplace") == null) {
    return fail(container, t("tires.errorPairConfirm"));
  }

  try {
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
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  state.reminderNotice = t("tires.pairSaved");
  redraw(container);
}

function submitRotate(container: HTMLElement, form: HTMLFormElement): void {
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
    assignments = active
      .map((tire) => ({
        tireId: tire.id,
        fromPosition: tire.currentPosition,
        toPosition: String(
          data.get(`target-${tire.id}`) ?? tire.currentPosition,
        ) as TirePosition,
      }))
      .filter((assignment) => assignment.toPosition !== assignment.fromPosition);
    if (assignments.length === 0) return fail(container, t("tires.manualHint"));
  }

  try {
    rotateVehicleTires({
      vehicleId,
      pattern,
      assignments,
      eventDate: String(data.get("eventDate") ?? todayIso()),
      odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
      notes: String(data.get("notes") ?? ""),
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  redraw(container);
}

function submitReplace(container: HTMLElement, form: HTMLFormElement): void {
  const data = new FormData(form);
  const vehicleId = resolveVehicleId();
  if (!vehicleId) return fail(container, t("tires.noVehicle"));
  if (state.replaceSelection.length === 0) {
    return fail(container, t("tires.selectTires"));
  }

  const replacements: TireReplacement[] = state.replaceSelection.map((oldTireId) => ({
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

  try {
    replaceVehicleTires({
      vehicleId,
      replacements,
      eventDate: String(data.get("eventDate") ?? todayIso()),
      odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
      totalCost: replacements.reduce(
        (sum, replacement) => sum + (replacement.newTire.purchasePrice ?? 0),
        0,
      ),
      notes: String(data.get("notes") ?? ""),
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.replaceSelection = [];
  state.modal = null;
  closeForm();
  redraw(container);
}

function submitEdit(container: HTMLElement, form: HTMLFormElement): void {
  if (state.modal?.kind !== "edit") return;
  const tireId = state.modal.tireId;
  const data = new FormData(form);
  const brand = String(data.get("brand") ?? "").trim();
  if (brand === "") return fail(container, t("tires.errorGeneric"));
  try {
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
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  state.reminderNotice = t("tires.editSaved");
  redraw(container);
}

function submitTireReminder(container: HTMLElement, form: HTMLFormElement): void {
  if (state.modal?.kind !== "reminder") return;
  const data = new FormData(form);
  const title = String(data.get("title") ?? "").trim();
  if (title === "") return fail(container, t("tires.errorReminderTitle"));
  const dueDate = String(data.get("dueDate") ?? "").trim() || null;
  const dueMileage = numberOrNull(data.get("dueMileage"));
  if (dueDate == null && dueMileage == null) {
    return fail(container, t("tires.errorReminderCondition"));
  }
  try {
    saveTireReminder({
      tireId: state.modal.tireId,
      title,
      dueDate,
      dueMileage,
      leadDays: numberOrNull(data.get("advanceDays")),
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  state.reminderNotice = t("tires.reminderSaved");
  redraw(container);
}

function submitMove(container: HTMLElement, form: HTMLFormElement): void {
  if (state.modal?.kind !== "move") return;
  const data = new FormData(form);
  try {
    moveVehicleTire({
      tireId: state.modal.tireId,
      toPosition: String(data.get("toPosition") ?? "") as TirePosition,
      eventDate: String(data.get("eventDate") ?? todayIso()),
      odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
      notes: "",
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  redraw(container);
}

function submitDeactivate(container: HTMLElement, form: HTMLFormElement): void {
  if (state.modal?.kind !== "deactivate") return;
  const data = new FormData(form);
  try {
    deactivateVehicleTire({
      tireId: state.modal.tireId,
      eventDate: String(data.get("eventDate") ?? todayIso()),
      odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
      notes: "",
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  state.reminderNotice = t("tires.deactivateSaved");
  redraw(container);
}

function submitReactivate(container: HTMLElement, form: HTMLFormElement): void {
  if (state.modal?.kind !== "reactivate") return;
  const data = new FormData(form);
  try {
    reactivateVehicleTire({
      tireId: state.modal.tireId,
      position: String(data.get("position") ?? "spare") as TirePosition,
      eventDate: String(data.get("eventDate") ?? todayIso()),
      odometerAtEvent: numberOrNull(data.get("odometerAtEvent")) ?? 0,
      notes: "",
    });
  } catch (error) {
    return fail(container, error instanceof Error ? error.message : t("tires.errorGeneric"));
  }
  state.modal = null;
  closeForm();
  state.reminderNotice = t("tires.reactivateSaved");
  redraw(container);
}
