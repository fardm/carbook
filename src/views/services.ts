import { CATALOG, REPAIR_CATALOG, catalogEntry, categoryName, serviceName } from "../catalog";
import { diffDays } from "../domain/calendar/dates";
import { createId } from "../domain/ids";
import { canonicalIconForCatalogId, resolveServiceIcon } from "../domain/service-icon";
import {
  buildItem,
  validateInitialService,
  validateItemDraft,
  type InitialDataError,
  type ItemDraft,
  type ItemDraftError,
} from "../domain/item-factory";
import { calculateMaintenance, contextForVehicle, todayIso } from "../domain/maintenance";
import {
  sortHistoryNewestFirst,
  validateServiceRecordEntry,
  type ServiceRecordError,
} from "../domain/records";
import type {
  DisplayMode,
  MaintenanceItem,
  Reminder,
  ServiceRecord,
} from "../domain/types";
import { t, type MessageKey } from "../i18n";
import { store } from "../state/store";
import { bindDateFields, dateFieldHtml } from "../ui/date-field";
import { currencyLabel } from "../ui/currency";
import { escHtml } from "../ui/escape";
import { alignFabBar } from "../ui/fab";
import { faNum, formatDate, toLatinDigits } from "../ui/format";
import { bindFloatingFields } from "../ui/floating-field";
import { applyIcons, CUSTOM_ICON_CHOICES, ICON_ASSETS, STATUS_ICONS } from "../ui/icons";
import { readSortPreference, writeSortPreference } from "../ui/sort-preference";
import { matchesTitle } from "../ui/text-search";
import {
  dueDateText,
  formatLifespanDuration,
  formatRemainingCountdown,
  healthBand,
  primaryMetricText,
  resolvePrimaryMetric,
  secondaryMetricText,
  statusLabel,
  type PrimaryMetricKind,
} from "../ui/maintenance-display";
import {
  maintenanceDetailHash,
  maintenanceItemIdFromHash,
  remindersHash,
  servicesVehicleIdFromHash,
} from "../ui/router";

/**
 * Services view — the vehicle-scoped service list ("سرویس ها").
 *
 * Flow:
 * - The page shows the vehicle selector + one primary action (ثبت سرویس).
 * - ثبت سرویس opens a modal of service-type cards (catalog icons/titles,
 *   plus a دلخواه card). Picking a type opens the service form.
 * - The form saves a service bound to the selected vehicle: title (auto from
 *   the type, editable), icon, replacement (تاریخ تعویض / کیلومتر تعویض),
 *   the kilometer-based part lifetime (عمر قطعه) and the calculation mode
 *   (خودکار / کیلومتر / زمان / هردو → DisplayMode).
 * - Active services render as cards with a donut of the remaining part life;
 *   clicking a card opens the per-service detail page (status overview,
 *   explanation, service history, record/edit events, lifecycle).
 */

/* --- View state --- */

interface RecordFormState {
  recordId: string | null;
  itemId: string;
}

/** Sort order for the active-services list. */
export type SortMode =
  | "healthBest"
  | "healthWorst"
  | "dueDateNearest"
  | "dueDateFarthest"
  | "remainingKmLeast"
  | "remainingKmMost"
  | "serviceDateNewest"
  | "serviceDateOldest";

const SERVICE_SORT_MODES = [
  "healthBest",
  "healthWorst",
  "dueDateNearest",
  "dueDateFarthest",
  "remainingKmLeast",
  "remainingKmMost",
  "serviceDateNewest",
  "serviceDateOldest",
] as const;
const SERVICE_SORT_KEY = "carbook:sort:services";

interface ServicesViewState {
  /** Vehicle selected on the list page (default/param fallbacks apply). */
  selectedVehicleId: string | null;
  /** Service-type picker modal is open. */
  pickerOpen: boolean;
  /** Live query filtering service-type cards inside the picker. */
  typeQuery: string;
  /** The add/edit service form modal. */
  form: { mode: "add"; catalogId: string | null } | { mode: "edit"; itemId: string } | null;
  /** Icon grid inside the form modal. */
  iconPickerOpen: boolean;
  /** Current icon + display-mode choices (survive re-renders). */
  icon: string;
  iconMode: "icon" | "emoji";
  emoji: string;
  displayMode: DisplayMode;
  /** Typed form values keyed by input name — survives re-renders. */
  formValues: Record<string, string>;
  /** Open record form (add/edit service) on the detail page. */
  recordForm: RecordFormState | null;
  /** Open record-details (cost/notes…) popover on the detail page. */
  recordDetails: { recordId: string } | null;
  /** Open three-dot menu on a history row (dropdown popover). */
  recordMenu: { recordId: string } | null;
  /** History record pending deletion (dedicated confirm modal). */
  recordDeleteConfirm: { recordId: string } | null;
  /** Item pending deletion (dedicated confirm modal). */
  deleteConfirmId: string | null;
  /** Service whose existing reminder is shown in the یادآوری-exists
   * message modal (reminder id); null = closed. */
  reminderExistsReminderId: string | null;
  /** Item armed for permanent deletion (legacy inline confirm, list page). */
  deleteArmedId: string | null;
  /** Service History section on the detail page is expanded. */
  historyOpen: boolean;
  /** Current sort order for the active-services list. */
  sortMode: SortMode;
  /** Minimal title search query for the services list. */
  searchQuery: string;
  /** Whether the mobile search field is expanded. */
  searchOpen: boolean;
  /** Sort dropdown popover is open on the list page. */
  sortMenuOpen: boolean;
  /** Vehicle picker popover is open on the list page. */
  vehicleMenuOpen: boolean;
  /** Operations dropdown on the detail page FAB is open. */
  detailMenuOpen: boolean;
}

const state: ServicesViewState = {
  selectedVehicleId: null,
  pickerOpen: false,
  typeQuery: "",
  form: null,
  iconPickerOpen: false,
  icon: "wrench",
  iconMode: "icon",
  emoji: "",
  displayMode: "km",
  formValues: {},
  recordForm: null,
  recordDetails: null,
  recordMenu: null,
  recordDeleteConfirm: null,
  deleteConfirmId: null,
  reminderExistsReminderId: null,
  deleteArmedId: null,
  historyOpen: false,
  sortMode: readSortPreference(SERVICE_SORT_KEY, SERVICE_SORT_MODES, "healthBest") as SortMode,
  searchQuery: "",
  searchOpen: false,
  sortMenuOpen: false,
  vehicleMenuOpen: false,
  detailMenuOpen: false,
};

/** Typed form-field value that survives re-renders (decision 31). */
function fieldValue(field: string, fallback: string = ""): string {
  return state.formValues[field] ?? fallback;
}

/** Keeps typed form fields in state so redraws never wipe them. */
function captureFormValue(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLSelectElement | null;
  if (!target || !target.name || target.type === "checkbox") return;
  state.formValues[target.name] = target.value;
}

/** Health-calculation choices in the service form: only کیلومتر / زمان are
 * offered now (خودکار/هردو were removed). Each carries its own explanation. */
const DISPLAY_OPTIONS: readonly { value: DisplayMode; key: MessageKey; hintKey: MessageKey }[] = [
  { value: "km", key: "maintenance.display.km", hintKey: "services.healthModeKmHint" },
  { value: "time", key: "maintenance.display.time", hintKey: "services.healthModeTimeHint" },
];

/** Maps a stored/legacy display mode onto the two remaining health modes
 * (legacy auto/both behave like کیلومتر for mileage-only parts). */
function healthMode(value: DisplayMode): DisplayMode {
  return value === "km" || value === "time" ? value : "km";
}

const DRAFT_ERROR_IDS: Record<ItemDraftError, string> = {
  nameRequired: "service-error-name",
  kmInvalid: "service-error-km",
  monthsInvalid: "service-error-months",
  ruleRequired: "service-error-rule",
};

const DRAFT_ERROR_KEYS: Record<ItemDraftError, MessageKey> = {
  nameRequired: "maintenance.custom.errorNameRequired",
  kmInvalid: "maintenance.custom.errorKmInvalid",
  monthsInvalid: "maintenance.custom.errorMonthsInvalid",
  ruleRequired: "maintenance.custom.errorRuleRequired",
};

const INITIAL_ERROR_KEYS: Record<InitialDataError, MessageKey> = {
  missingDate: "maintenance.form.errorMissingDate",
  invalidDate: "maintenance.form.errorInvalidDate",
  futureDate: "maintenance.form.errorFutureDate",
  invalidOdometer: "maintenance.form.errorInvalidOdometer",
};

const SERVICE_ERROR_KEYS: Record<ServiceRecordError, MessageKey> = {
  missingDate: "maintenance.record.errorMissingDate",
  invalidDate: "maintenance.record.errorInvalidDate",
  futureDate: "maintenance.record.errorFutureDate",
  invalidOdometer: "maintenance.record.errorInvalidOdometer",
  invalidCost: "maintenance.record.errorInvalidCost",
};

/** Icon choices shown in the form's picker: custom choices + catalog icons. */
const SERVICE_ICON_CHOICES: readonly string[] = [
  ...new Set([
    ...CUSTOM_ICON_CHOICES,
    ...CATALOG.map((entry) => entry.icon),
    ...REPAIR_CATALOG.map((entry) => entry.icon),
  ]),
];

function iconSpan(icon: string, className: string): string {
  const value = icon || "wrench";
  if (ICON_ASSETS[value]) {
    return `<span class="${className}" data-icon="${escHtml(value)}"></span>`;
  }
  return `<span class="${className}" aria-hidden="true" style="font-size:20px;line-height:1">${escHtml(value)}</span>`;
}

function isSingleEmoji(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return true;
  let segments: string[] = [];
  try {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    segments = [...segmenter.segment(trimmed)].map((part) => part.segment);
  } catch {
    segments = Array.from(trimmed);
  }
  if (segments.length !== 1) return false;
  const grapheme = segments[0];
  return /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\p{Emoji_Modifier})?(?:\uFE0F|\uFE0E)?(?:\u200D(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\p{Emoji_Modifier})?(?:\uFE0F|\uFE0E)?)*$/u.test(
    grapheme,
  );
}

export function renderServices(container: HTMLElement): () => void {
  // Fresh navigation into this view: the module state survives across
  // routes, so a modal or menu left open during a previous visit would
  // otherwise re-render stale on return. Close every transient overlay
  // and popover so the Services page always comes back clean.
  closeModals();
  state.sortMenuOpen = false;
  state.vehicleMenuOpen = false;
  const draw = (): void => {
    activeContainer = container;
    container.innerHTML = servicesViewHtml();
    bind(container);
    applyIcons();
    bindFloatingFields(container);
    applyTypeFilter(container);
    alignFabBar();
  };
  registerGlobalKeys();
  draw();
  return store.subscribe(draw);
}

/* --- Top-level branch: list page → detail page (+ modals) --- */

function servicesViewHtml(): string {
  const itemId = maintenanceItemIdFromHash(window.location.hash);
  const detail = itemId ? itemDetailPageHtml(itemId) : servicesListHtml();
  const fab = fabBarHtml(itemId);
  const overlay = state.pickerOpen
    ? typePickerModalHtml()
    : state.form
      ? serviceFormModalHtml() + (state.iconPickerOpen ? iconPickerModalHtml() : "")
      : state.recordForm
        ? recordFormModalHtml()
        : state.recordDetails
          ? recordDetailsModalHtml()
          : state.recordDeleteConfirm
            ? recordDeleteConfirmModalHtml()
            : state.reminderExistsReminderId
              ? reminderExistsModalHtml()
              : state.deleteConfirmId
                ? deleteConfirmModalHtml()
                : "";
  return `
    <div class="view-stack view-stack--fab">
      ${detail}
      ${fab}
      ${overlay}
    </div>
  `;
}

/**
 * Floating bottom action bar. On the list page it is the single ثبت سرویس
 * action (hidden when no vehicles exist — that state has its own CTA). On a
 * service's detail page it shows the primary record action; legacy inactive
 * items keep only the reactivate flow.
 */
function fabBarHtml(itemId: string | null): string {
  const dataset = store.get();
  if (itemId) {
    const item = dataset.maintenanceItems.find((c) => c.id === itemId);
    if (!item || !item.active) return "";
    const open = state.detailMenuOpen;
    // Mobile anchor for the Operations speed dial. The desktop anchor lives
    // in the detail page's top bar (itemDetailPageHtml); the menu markup is
    // built once by detailOperationsMenuHtml() and rendered into BOTH
    // anchors. CSS shows exactly one per breakpoint, and on desktop the
    // panel flips to expanding DOWNWARD from the trigger. The menu stays
    // mounted and `.fab-menu--open` toggles visibility, so both directions
    // animate (staggered scale + rise). State keeps the class in sync on
    // full redraws.
    return `
      <div class="fab-bar fab-bar--detail">
        <div class="fab-menu fab-menu--up${open ? " fab-menu--open" : ""}">
          ${detailOperationsMenuHtml(item.id, open)}
        </div>
      </div>`;
  }
  if (dataset.vehicles.length === 0) {
    return `
      <div class="fab-bar fab-bar--page">
        <button type="button" class="btn btn--filled js-add-service" disabled>
          <span data-icon="plus"></span>
          ${t("services.addServiceNew")}
        </button>
      </div>
    `;
  }
  return `
    <div class="fab-bar fab-bar--page">
      <button type="button" class="btn btn--filled js-add-service">
        <span data-icon="plus"></span>
        ${t("services.addServiceNew")}
      </button>
    </div>
  `;
}

/* --- Vehicle resolution --- */

/** Selected vehicle: view selection → URL param → default → first vehicle. */
function resolveSelectedVehicleId(dataset: ReturnType<typeof store.get>): string | null {
  if (state.selectedVehicleId && dataset.vehicles.some((v) => v.id === state.selectedVehicleId)) {
    return state.selectedVehicleId;
  }
  const param = servicesVehicleIdFromHash(window.location.hash);
  if (param && dataset.vehicles.some((v) => v.id === param)) return param;
  const defaultId = dataset.settings.defaultVehicleId;
  if (defaultId && dataset.vehicles.some((v) => v.id === defaultId)) return defaultId;
  return dataset.vehicles[0]?.id ?? null;
}


/* --- Services list page --- */

function servicesListHtml(): string {
  const dataset = store.get();
  const vehicleId = resolveSelectedVehicleId(dataset);
  const items = dataset.maintenanceItems.filter((item) => item.vehicleId === vehicleId);
  const active = items.filter((item) => item.active);
  const inactive = items.filter((item) => !item.active);
  const query = state.searchQuery ?? "";
  const filteredActive = query ? active.filter((item) => matchesTitle(item.name, query)) : active;
  const filteredInactive = query ? inactive.filter((item) => matchesTitle(item.name, query)) : inactive;

  const toolbar = servicesToolbarHtml(dataset, vehicleId);
  const body =
    dataset.vehicles.length === 0
      ? servicesNoVehicleHtml()
      : active.length === 0 && inactive.length === 0
        ? servicesEmptyHtml()
        : query && filteredActive.length === 0 && filteredInactive.length === 0
          ? `<p class="empty-note">موردی یافت نشد.</p>`
          : `
        <div class="services-grid">
          ${sortedActive(filteredActive, dataset).map((item) => serviceCardHtml(item, dataset)).join("")}
        </div>
        ${filteredInactive.length > 0 ? inactiveItemsSectionHtml(filteredInactive) : ""}
      `;

  return `
    <div class="page-header">
      <h1 class="view-title">${t("view.maintenance.title")}</h1>
    </div>
    <div class="services-toolbar-row">
      ${toolbar}
    </div>
    ${body}
  `;
}

function servicesToolbarHtml(dataset: ReturnType<typeof store.get>, selectedId: string | null): string {
  const noVehicles = dataset.vehicles.length === 0;
  const addButton = `
    <button type="button" class="btn btn--filled js-add-service services-toolbar__add"
      ${noVehicles ? "disabled" : ""}>
      <span data-icon="plus"></span>
      ${t("services.addServiceNew")}
    </button>`;
  const searchField = `
    <div class="list-search list-search--compact">
      <span class="list-search__icon" data-icon="search" aria-hidden="true"></span>
      <input class="list-search__input js-search-input" type="search"
        placeholder="جستجو..." value="${escHtml(state.searchQuery)}" />
    </div>`;
  const searchToggle = `
    <button type="button" class="btn btn--secondary search-toggle js-search-toggle ${state.searchOpen ? "is-active" : ""}"
      aria-pressed="${state.searchOpen}" aria-label="جستجو">
      <span data-icon="search"></span>
    </button>`;
  return `<div class="services-toolbar ${state.searchOpen ? "is-search-open" : ""}"><div class="services-toolbar__controls">${vehicleMenuHtml(dataset, selectedId)}${sortMenuHtml(noVehicles)}${searchToggle}${searchField}</div>${addButton}</div>`;
}

/** Vehicle picker button + popover for the toolbar — mirrors sortMenuHtml(). */
function vehicleMenuHtml(dataset: ReturnType<typeof store.get>, selectedId: string | null): string {
  const selectedVehicle = dataset.vehicles.find((v) => v.id === selectedId) ?? null;
  const triggerLabel = selectedVehicle
    ? escHtml(selectedVehicle.name)
    : escHtml(t("services.vehicleLabel"));
  const disabled = dataset.vehicles.length === 0;

  const items = dataset.vehicles
    .map(
      (vehicle) => `
        <button type="button" class="card-menu__item js-vehicle-option"
          data-vehicle-id="${escHtml(vehicle.id)}"
          aria-pressed="${vehicle.id === selectedId}">
          ${escHtml(vehicle.name)}
          ${vehicle.id === selectedId
            ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>`
            : ""}
        </button>`,
    )
    .join("");

  return `
    <div class="vehicle-menu${state.vehicleMenuOpen ? " vehicle-menu--open" : ""}">
      ${state.vehicleMenuOpen ? `<div class="card-menu__backdrop js-vehicle-menu-close"></div>` : ""}
      <button type="button" class="btn btn--secondary vehicle-menu__trigger js-vehicle-menu-toggle"
        aria-haspopup="true" aria-expanded="${state.vehicleMenuOpen}"
        aria-label="${escHtml(t("services.vehicleLabel"))}"
        ${disabled ? "disabled" : ""}>
        <span data-icon="car" aria-hidden="true"></span>
        ${triggerLabel}
        <span class="vehicle-menu__chevron" data-icon="chevron-right" aria-hidden="true"></span>
      </button>
      ${state.vehicleMenuOpen
        ? `<div class="card-menu__popover vehicle-menu__popover" role="menu">
            ${items}
           </div>`
        : ""}
    </div>
  `;
}

/** Sort button + dropdown popover for the active-services list. */
function sortMenuHtml(disabled = false): string {
  type Group = {
    labelKey: MessageKey;
    options: Array<{ mode: SortMode; labelKey: MessageKey }>;
  };
  const groups: Group[] = [
    {
      labelKey: "maintenance.list.sortGroupHealth",
      options: [
        { mode: "healthBest",  labelKey: "maintenance.list.sortHealthBest" },
        { mode: "healthWorst", labelKey: "maintenance.list.sortHealthWorst" },
      ],
    },
    {
      labelKey: "maintenance.list.sortGroupDueDate",
      options: [
        { mode: "dueDateNearest",  labelKey: "maintenance.list.sortDueDateNearest" },
        { mode: "dueDateFarthest", labelKey: "maintenance.list.sortDueDateFarthest" },
      ],
    },
    {
      labelKey: "maintenance.list.sortGroupRemainingKm",
      options: [
        { mode: "remainingKmLeast", labelKey: "maintenance.list.sortRemainingKmLeast" },
        { mode: "remainingKmMost",  labelKey: "maintenance.list.sortRemainingKmMost" },
      ],
    },
    {
      labelKey: "maintenance.list.sortGroupServiceDate",
      options: [
        { mode: "serviceDateNewest", labelKey: "maintenance.list.sortServiceDateNewest" },
        { mode: "serviceDateOldest", labelKey: "maintenance.list.sortServiceDateOldest" },
      ],
    },
  ];

  const groupItems = groups
    .map(
      (group, gi) => `
        <div class="sort-menu__group-label">${t(group.labelKey)}</div>
        ${group.options
          .map(
            (opt) => `
          <button type="button" class="card-menu__item js-sort-option" data-sort="${opt.mode}"
            aria-pressed="${state.sortMode === opt.mode}">
            ${escHtml(t(opt.labelKey))}
            ${state.sortMode === opt.mode ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>` : ""}
          </button>`,
          )
          .join("")}
        ${gi < groups.length - 1 ? `<div class="card-menu__divider"></div>` : ""}`,
    )
    .join("");

  return `
    <div class="sort-menu${state.sortMenuOpen ? " sort-menu--open" : ""}">
      ${state.sortMenuOpen ? `<div class="card-menu__backdrop js-sort-menu-close"></div>` : ""}
      <button type="button" class="btn btn--secondary sort-menu__trigger js-sort-menu-toggle"
        aria-haspopup="true" aria-expanded="${state.sortMenuOpen}"
        aria-label="${t("maintenance.list.sortLabel")}"
        ${disabled ? "disabled" : ""}>
        <span data-icon="arrow-up-down" aria-hidden="true"></span>
        ${t("maintenance.list.sortLabel")}
      </button>
      ${state.sortMenuOpen
        ? `<div class="card-menu__popover sort-menu__popover" role="menu">
            ${groupItems}
           </div>`
        : ""}
    </div>
  `;
}


function servicesNoVehicleHtml(): string {
  return `
    <section class="card services-empty">
      <span class="services-empty__icon" data-icon="car-front"></span>
      <p class="services-empty__text">${t("services.noVehicles")}</p>
      <a class="btn btn--filled" href="#/vehicle">${t("services.goToVehicles")}</a>
    </section>
  `;
}

function servicesEmptyHtml(): string {
  return `
    <section class="card services-empty">
      <span class="services-empty__icon" data-icon="shield-check"></span>
      <p class="services-empty__text">${t("services.noServices")}</p>
    </section>
  `;
}

/** Active services sorted by the current sort mode. Null values for the
 * sorted field always sort last so items with incomplete data don't crowd
 * the top of the list. */
function sortedActive(items: MaintenanceItem[], dataset: ReturnType<typeof store.get>): MaintenanceItem[] {
  type Calc = ReturnType<typeof calculateMaintenance>;
  const pairs: Array<{ item: MaintenanceItem; calc: Calc }> = items.map((item) => ({
    item,
    calc: calculateMaintenance(item, contextForVehicle(dataset, item.vehicleId)),
  }));

  const nameAsc = (a: MaintenanceItem, b: MaintenanceItem) =>
    a.name.localeCompare(b.name, "fa");

  switch (state.sortMode) {
    case "healthBest":
      // Highest remainingPercent first (سالم‌ترین); null last.
      return pairs
        .sort((a, b) => {
          const pA = a.calc.remainingPercent ?? -Infinity;
          const pB = b.calc.remainingPercent ?? -Infinity;
          return pB !== pA ? pB - pA : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);

    case "healthWorst":
      // Lowest remainingPercent first (ناسالم‌ترین); null last.
      return pairs
        .sort((a, b) => {
          const pA = a.calc.remainingPercent ?? Infinity;
          const pB = b.calc.remainingPercent ?? Infinity;
          return pA !== pB ? pA - pB : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);

    case "dueDateNearest": {
      // Earliest estimatedDueDate/nextDueDate first (نزدیک‌ترین); null last.
      const dateOf = (c: Calc) => c.estimatedDueDate ?? c.nextDueDate ?? null;
      return pairs
        .sort((a, b) => {
          const dA = dateOf(a.calc);
          const dB = dateOf(b.calc);
          if (dA === null && dB === null) return nameAsc(a.item, b.item);
          if (dA === null) return 1;
          if (dB === null) return -1;
          return dA < dB ? -1 : dA > dB ? 1 : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);
    }

    case "dueDateFarthest": {
      // Latest estimatedDueDate/nextDueDate first (دورترین); null last.
      const dateOf = (c: Calc) => c.estimatedDueDate ?? c.nextDueDate ?? null;
      return pairs
        .sort((a, b) => {
          const dA = dateOf(a.calc);
          const dB = dateOf(b.calc);
          if (dA === null && dB === null) return nameAsc(a.item, b.item);
          if (dA === null) return 1;
          if (dB === null) return -1;
          return dA > dB ? -1 : dA < dB ? 1 : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);
    }

    case "remainingKmLeast":
      // Smallest remainingKm first, including negatives (کمترین); null last.
      return pairs
        .sort((a, b) => {
          const kA = a.calc.remainingKm ?? Infinity;
          const kB = b.calc.remainingKm ?? Infinity;
          return kA !== kB ? kA - kB : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);

    case "remainingKmMost":
      // Largest remainingKm first (بیشترین); null last.
      return pairs
        .sort((a, b) => {
          const kA = a.calc.remainingKm ?? -Infinity;
          const kB = b.calc.remainingKm ?? -Infinity;
          return kA !== kB ? kB - kA : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);

    case "serviceDateNewest": {
      // Most-recent lastService.date first (جدیدترین); null last.
      return pairs
        .sort((a, b) => {
          const dA = a.calc.lastService?.date ?? null;
          const dB = b.calc.lastService?.date ?? null;
          if (dA === null && dB === null) return nameAsc(a.item, b.item);
          if (dA === null) return 1;
          if (dB === null) return -1;
          return dA > dB ? -1 : dA < dB ? 1 : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);
    }

    case "serviceDateOldest": {
      // Oldest lastService.date first (قدیمی‌ترین); null last.
      return pairs
        .sort((a, b) => {
          const dA = a.calc.lastService?.date ?? null;
          const dB = b.calc.lastService?.date ?? null;
          if (dA === null && dB === null) return nameAsc(a.item, b.item);
          if (dA === null) return 1;
          if (dB === null) return -1;
          return dA < dB ? -1 : dA > dB ? 1 : nameAsc(a.item, b.item);
        })
        .map((p) => p.item);
    }
  }
}

/* --- Service card (list page) --- */

/** Display lines for a service (no duplicated math — from the engine). */
function itemMetricLines(item: MaintenanceItem, dataset: ReturnType<typeof store.get>): {
  primaryLine: string | null;
  secondaryLine: string | null;
  dateLine: string | null;
  percent: number | null;
  calc: ReturnType<typeof calculateMaintenance>;
  kind: PrimaryMetricKind;
} {
  const calc = calculateMaintenance(item, contextForVehicle(dataset, item.vehicleId));
  const kind = resolvePrimaryMetric(calc, item.rule.displayMode);
  return {
    primaryLine: primaryMetricText(calc, kind),
    secondaryLine: secondaryMetricText(calc, kind),
    dateLine: dueDateText(calc, kind),
    percent: calc.remainingPercent,
    calc,
    kind,
  };
}

function serviceCardHtml(item: MaintenanceItem, dataset: ReturnType<typeof store.get>): string {
  const lines = itemMetricLines(item, dataset);
  const notRecorded = t("maintenance.detail.notRecorded");

  // days until the estimated due date and remaining km until the due
  // odometer — the same numbers the detail page's status cards show.
  const recommendedDate = lines.calc.estimatedDueDate ?? lines.calc.nextDueDate;
  let daysValue: string = notRecorded;
  if (recommendedDate) {
    daysValue = formatRemainingCountdown(diffDays(recommendedDate, todayIso()));
  }
  let kmValue: string = notRecorded;
  if (lines.calc.remainingKm != null) {
    kmValue =
      lines.calc.remainingKm >= 0
        ? `${faNum(lines.calc.remainingKm)} ${t("common.kmUnit")} ${t("maintenance.detail.remainingKm")}`
        : `${faNum(-lines.calc.remainingKm)} ${t("common.kmUnit")} ${t("maintenance.detail.pastKm")}`;
  }

  return `
    <article class="card service-card">
      <a class="service-card__link" href="${maintenanceDetailHash(item.id)}">
        <div class="service-card__head">
          ${iconSpan(resolveServiceIcon(item), "service-card__icon")}
          <div class="service-card__info">
            <div class="service-card__name">${escHtml(item.name)}</div>
          </div>
          <span class="status-chip status-chip--${lines.calc.status}">
            <span data-icon="${STATUS_ICONS[lines.calc.status]}"></span>
            ${statusLabel(lines.calc.status)}
          </span>
        </div>
        <div class="service-card__body">
          ${
            lines.percent != null
              ? donutHtml(lines.percent, dataset.settings.statusThresholds, item.name)
              : `<div class="service-card__state" data-icon="${STATUS_ICONS[lines.calc.status]}"></div>`
          }
          <div class="service-card__detail">
            <div class="service-card__next-label">${t("maintenance.list.nextReplacement")}:</div>
            <div class="metric service-card__last">
              <span data-icon="calendar"></span>
              ${escHtml(daysValue)}
            </div>
            <div class="metric service-card__last">
              <span data-icon="gauge"></span>
              ${escHtml(kmValue)}
            </div>
          </div>
        </div>
      </a>
    </article>
  `;
}

/** Inline SVG donut of the remaining life. The ring and the percentage in
 * its center are colored by the SAME four-band health classification
 * (green / yellow / orange / red) derived from the rounded percentage via the
 * configured status thresholds. */
function donutHtml(
  percent: number,
  thresholds: { duePercent: number; dueSoonPercent: number },
  label: string,
): string {
  const rounded = Math.max(0, Math.min(100, Math.round(percent)));
  const band = healthBand(rounded, thresholds);
  return `
    <div class="donut donut--${band}" role="img" aria-label="${escHtml(label)}">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="donut__track" cx="50" cy="50" r="42" pathLength="100"></circle>
        <circle class="donut__value" cx="50" cy="50" r="42" pathLength="100"
          stroke-dasharray="${rounded} ${100 - rounded}"></circle>
      </svg>
      <span class="donut__center">${faNum(rounded)}<small>٪</small></span>
    </div>
  `;
}

/* --- Inactive services (lifecycle) --- */

function inactiveItemsSectionHtml(items: MaintenanceItem[]): string {
  return `
    <section class="card">
      <h2 class="card__title">${t("maintenance.inactiveTitle")}</h2>
      <ul class="item-list">
        ${items.map(inactiveItemRowHtml).join("")}
      </ul>
    </section>
  `;
}

function inactiveItemRowHtml(item: MaintenanceItem): string {
  const armed = state.deleteArmedId === item.id;
  const actions = armed
    ? deleteConfirmInline(item.id)
    : `
      <button type="button" class="btn btn--text js-reactivate-item" data-id="${escHtml(item.id)}">
        ${t("maintenance.detail.reactivate")}
      </button>
      <button type="button" class="btn btn--text js-arm-delete" data-id="${escHtml(item.id)}">
        ${t("maintenance.detail.delete")}
      </button>
    `;
  return `
    <li class="item-list__row">
      <a class="item-list__main" href="${maintenanceDetailHash(item.id)}">
        ${iconSpan(resolveServiceIcon(item), "item-list__icon")}
        <div class="item-list__info">
          <div class="item-list__name">${escHtml(item.name)}</div>
          <div class="item-list__meta">${categoryName(item.category)}</div>
        </div>
      </a>
      <div class="item-list__actions">${actions}</div>
    </li>
  `;
}

function deleteConfirmInline(itemId: string): string {
  return `
    <span class="delete-confirm">
      <button type="button" class="btn btn--filled btn--danger js-confirm-delete" data-id="${escHtml(itemId)}">
        ${t("maintenance.detail.confirm")}
      </button>
      <button type="button" class="btn btn--text js-cancel-delete">${t("maintenance.detail.cancel")}</button>
    </span>
  `;
}

/* --- Service-type picker modal --- */

/** Search text folded for matching: unifies Persian/Arabic letter variants,
 * drops ZWNJ/RTL marks and whitespace, so «روغن موتور», «روغن‌موتور» and
 * «Brake» queries all hit the catalog names they belong to. */
function normalizeTypeSearch(text: string): string {
  return text
    .replace(/[\u200c-\u200f]/g, "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .toLowerCase()
    .replace(/\s+/g, "");
}

function typePickerModalHtml(): string {
  const query = state.typeQuery;
  const typeCards = CATALOG.map(
    (entry) => {
      const nameFa = serviceName(entry.id);
      const nameEn = t(`catalog.${entry.id}` as const);
      return `
      <button type="button" class="type-card js-pick-type js-type-card" data-catalog-id="${escHtml(entry.id)}"
        data-search="${escHtml(normalizeTypeSearch(`${nameFa} ${nameEn}`))}">
        <span class="type-card__icon" data-icon="${entry.icon}"></span>
        <span class="type-card__name">${escHtml(nameFa)}</span>
      </button>
    `;
    },
  ).join("");
  return `
    <div class="modal-overlay">
      <div class="modal modal--wide modal--type-picker" role="dialog" aria-modal="true"
        aria-label="${t("services.pickTypeTitle")}">
        <div class="form__title">${t("services.pickTypeTitle")}</div>
        <div class="field type-picker__search">
          <label class="field__label" for="type-search">${t("services.searchLabel")}</label>
          <div class="type-search">
            <input class="field__input type-search__input js-type-search" id="type-search"
              type="search" autocomplete="off" autocapitalize="off" spellcheck="false"
              value="${escHtml(query)}" placeholder="${t("services.searchPlaceholder")}" />
            <button type="button" class="type-search__clear js-type-search-clear"
              ${query === "" ? "hidden" : ""}
              aria-label="${t("services.searchClear")}" title="${t("services.searchClear")}">
              <span data-icon="x" aria-hidden="true"></span>
            </button>
          </div>
        </div>
        <div class="type-grid">
          ${typeCards}
          <div class="type-picker__empty js-type-empty" hidden>
            <span class="type-picker__empty-icon" data-icon="search" aria-hidden="true"></span>
            <p class="type-picker__empty-text">${t("services.searchEmpty")}</p>
          </div>
          <button type="button" class="type-card type-card--custom js-pick-type js-type-card" data-catalog-id=""
            data-search="${escHtml(normalizeTypeSearch(`${t("services.customType")} custom`))}">
            <span class="type-card__icon" data-icon="custom"></span>
            <span class="type-card__name">${t("services.customType")}</span>
          </button>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-close-overlay">${t("common.cancel")}</button>
        </div>
      </div>
    </div>
  `;
}

/** Hides the type cards that don't match the query and keeps the clear
 * button and empty state in sync. Runs after every render and on each
 * keystroke; it touches presentation only — cards reappear when the query
 * clears and the CATALOG itself is never modified. */
function applyTypeFilter(container: HTMLElement): void {
  const input = container.querySelector<HTMLInputElement>(".js-type-search");
  const query = normalizeTypeSearch(input?.value ?? state.typeQuery);
  let matches = 0;
  container.querySelectorAll<HTMLButtonElement>(".js-type-card").forEach((card) => {
    const hit = query === "" || (card.dataset.search ?? "").includes(query);
    card.hidden = !hit;
    if (hit) matches += 1;
  });
  const grid = container.querySelector<HTMLElement>(".type-grid");
  const empty = container.querySelector<HTMLElement>(".js-type-empty");
  if (grid) grid.classList.toggle("type-grid--no-results", matches === 0);
  if (empty) empty.hidden = matches > 0;
  const clear = container.querySelector<HTMLButtonElement>(".js-type-search-clear");
  if (clear) clear.hidden = query === "";
}

/** Icon-choices modal shown on top of the service form (never inline). */
function iconPickerModalHtml(): string {
  const grid = SERVICE_ICON_CHOICES.map(
    (icon) => `
      <button type="button" class="icon-choice js-form-icon-choice ${state.icon === icon ? "icon-choice--active" : ""}"
        data-form-icon="${icon}" aria-pressed="${state.icon === icon}" aria-label="${icon}">
        <span data-icon="${icon}"></span>
      </button>`,
  ).join("");
  return `
    <div class="modal-overlay" data-overlay="icon-picker">
      <div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true"
        aria-label="${t("services.iconLabel")}">
        <div class="form__title">${t("services.iconLabel")}</div>
        <div class="icon-picker icon-picker--grid">
          ${grid}
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-close-icon-picker">${t("common.cancel")}</button>
        </div>
      </div>
    </div>
  `;
}

/* --- Service form modal (add / edit) --- */

function serviceFormModalHtml(): string {
  const form = state.form;
  if (!form) return "";
  const dataset = store.get();
  const editing = form.mode === "edit";
  const item = editing ? (dataset.maintenanceItems.find((c) => c.id === form.itemId) ?? null) : null;
  const entry = !editing && form.catalogId ? catalogEntry(form.catalogId) : null;
  // Recommendation follows the catalog template (add) or the item's linked
  // catalog id (edit); custom services have none.
  const catalogIdForHint = editing ? item?.catalogId ?? null : form.catalogId;
  const recommendedKm = catalogIdForHint ? catalogEntry(catalogIdForHint)?.suggestedKm ?? null : null;

  // Add mode: lifespan stays empty — user types it or applies the hint.
  // Edit mode: show the item's saved interval only (not the recommendation).
  const prefillKm = editing ? item?.rule.intervalKm ?? null : null;
  const prefillName = editing ? item?.name ?? "" : (entry ? serviceName(entry.id) : "");
  const title = t(editing ? "maintenance.editTitle" : "services.addService");
  const vehicleId = resolveSelectedVehicleId(dataset);
  // The icon field belongs to custom services only (دلخواه); catalog-based
  // services keep their predefined icon (§37).
  const isCustom = form.mode === "edit" ? (item?.catalogId == null) : form.catalogId == null;
  // Current odometer of the selected vehicle, offered as a quick-fill for
  // «کیلومتر آخرین تعویض»; disabled when no mileage is on record.
  const currentKm = vehicleId
    ? (dataset.vehicles.find((v) => v.id === vehicleId)?.currentOdometer ?? null)
    : null;

  const displayOptions = DISPLAY_OPTIONS.map(
    (option) => `
      <button type="button" class="health-option js-display-option
        ${state.displayMode === option.value ? "health-option--active" : ""}"
        data-display="${option.value}" role="radio" aria-checked="${state.displayMode === option.value}">
        <span class="health-option__indicator" aria-hidden="true"></span>
        <span class="health-option__text">
          <span class="health-option__title">${t(option.key)}</span>
          <span class="health-option__hint">${t(option.hintKey)}</span>
        </span>
      </button>
    `,
  ).join("");

  const replacementSection = editing
    ? ""
    : `
    <div class="field">
      <label class="field__label" for="service-date">${t("services.replacementDate")}</label>
      ${dateFieldHtml({
        fieldId: "service-date",
        name: "serviceDate",
        // Never auto-fill today: the user records the actual replacement
        // date, and an empty field shows the label inside as a placeholder.
        value: fieldValue("serviceDate"),
        label: t("services.replacementDate"),
      })}
      <p class="field__error" id="service-error-date" hidden></p>
    </div>
    <div class="field">
      <label class="field__label" for="service-odometer">${t("services.replacementKm")}</label>
      <div class="affix-field">
        <input class="field__input affix-field__input" id="service-odometer" name="serviceOdometer" type="number"
          inputmode="numeric" min="0" step="1" value="${escHtml(fieldValue("serviceOdometer"))}" />
        <button type="button" class="affix-field__btn js-use-current-km"
          ${currentKm == null ? "disabled" : ""}
          title="${escHtml(t("services.useCurrentKm"))}"
          aria-label="${escHtml(t("services.useCurrentKm"))}">
          <span data-icon="file-input" aria-hidden="true"></span>
        </button>
      </div>
      <p class="field__error" id="service-error-odometer" hidden></p>
    </div>
  `;

  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
        <form id="service-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <input type="hidden" name="vehicleId" value="${escHtml(vehicleId ?? "")}" />

          <div class="field">
            <label class="field__label" for="service-name">${t("services.titleLabel")}</label>
            <input class="field__input" id="service-name" name="name" type="text"
              value="${escHtml(fieldValue("name", prefillName))}"
              placeholder="${t("services.titlePlaceholder")}" />
            <p class="field__error" id="service-error-name" hidden></p>
          </div>

          ${isCustom ? `
          <div class="field">
            <div class="icon-mode-switch" role="radiogroup" aria-label="${t("services.iconLabel")}">
              <button type="button" class="icon-mode-switch__option js-icon-mode ${state.iconMode === "icon" ? "icon-mode-switch__option--active" : ""}" data-mode="icon">آیکون‌های برنامه</button>
              <button type="button" class="icon-mode-switch__option js-icon-mode ${state.iconMode === "emoji" ? "icon-mode-switch__option--active" : ""}" data-mode="emoji">ایموجی دلخواه</button>
            </div>
            <div class="icon-selection-row">
              ${state.iconMode === "icon" ? `
              <div class="icon-preview-box"><span data-icon="${state.icon}"></span></div>
              <span class="icon-selection-row__title">${escHtml(state.icon)}</span>
              <button type="button" class="icon-selection-row__button js-icon-toggle">
                <span data-icon="pencil"></span>
                انتخاب آیکون
              </button>` : `
              <input class="field__input icon-selection-row__input" id="service-emoji" name="serviceEmoji" type="text"
                value="${escHtml(state.emoji)}" placeholder="ایموجی را وارد کنید" />
              `}
            </div>
            <p class="field__error js-emoji-error" ${isSingleEmoji(state.emoji) ? "hidden" : ""}>فقط یک ایموجی معتبر وارد کنید.</p>
          </div>` : ""}

          ${replacementSection}

          <div class="field">
            <label class="field__label" for="service-km">${t("services.lifeKm")}</label>
            ${recommendedKm != null ? `
            <div class="affix-field">
              <input class="field__input affix-field__input" id="service-km" name="intervalKm" type="number"
                inputmode="numeric" min="1" step="1"
                value="${escHtml(fieldValue("intervalKm", prefillKm != null ? String(prefillKm) : ""))}" />
              <button type="button" class="affix-field__btn js-use-recommended-km"
                data-recommended-km="${recommendedKm}"
                title="${escHtml(t("services.useRecommendedLifespan"))}"
                aria-label="${escHtml(t("services.useRecommendedLifespan"))}">
                <span data-icon="file-input" aria-hidden="true"></span>
              </button>
            </div>
            <p class="field__hint">${t("services.recommendedLifespanHint")} ${faNum(recommendedKm)} ${t("common.kmUnit")}</p>` : `
            <input class="field__input" id="service-km" name="intervalKm" type="number"
              inputmode="numeric" min="1" step="1"
              value="${escHtml(fieldValue("intervalKm", prefillKm != null ? String(prefillKm) : ""))}" />`}
            <p class="field__error" id="service-error-km" hidden></p>
          </div>
          <p class="field__error" id="service-error-rule" hidden></p>

          <div class="field">
            <span class="field__label" id="service-health-mode-label">${t("services.calculationMode")}</span>
            <div class="health-options" role="radiogroup" aria-labelledby="service-health-mode-label">
              ${displayOptions}
            </div>
          </div>

          ${!editing ? `
          <div class="field">
            <label class="field__label" for="service-cost">${t("maintenance.record.costLabel")}</label>
            <input class="field__input" id="service-cost" name="serviceCost" type="number"
              inputmode="decimal" min="0" step="any" value="${escHtml(fieldValue("serviceCost"))}"
              placeholder="${faNum(0)} ${currencyLabel(store.get().settings.currency)}" />
            <p class="field__error" id="service-error-cost" hidden></p>
          </div>` : ""}

          <div class="form__actions">
            <button type="button" class="btn btn--text js-form-back">${t("maintenance.form.back")}</button>
            <button type="submit" class="btn btn--filled">
              ${editing ? t("common.save") : t("services.submit")}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}

/* --- Detail page (§32–§36): status/calculations + history + record forms --- */

/** The detail item whose page is currently rendered — used to reset the
 * history section's default open state (short histories expand) when
 * switching items. */
let renderedDetailItemId: string | null = null;

function itemDetailPageHtml(itemId: string): string {
  const dataset = store.get();
  const item = dataset.maintenanceItems.find((candidate) => candidate.id === itemId);
  const back = item?.vehicleId
    ? `#/maintenance?vehicle=${encodeURIComponent(item.vehicleId)}`
    : "#/maintenance";
  if (!item) {
    return `
      <a class="btn btn--text detail-back" href="#/maintenance">${t("maintenance.detail.backToList")}</a>
      <section class="card"><p class="empty-note">${t("maintenance.detail.notFound")}</p></section>
    `;
  }
  const services = dataset.serviceHistory.filter((r) => r.maintenanceItemId === itemId);
  if (renderedDetailItemId !== item.id) {
    renderedDetailItemId = item.id;
    // A short history (≤3 records) stays expanded by default so the empty
    // state or entries are visible; longer lists collapse so the status
    // sections stay readable without scrolling.
    state.historyOpen = services.length <= 3;
  }

  const open = state.detailMenuOpen;
  const inactive = !item.active;
  // Existing reminder for this service (synced preferred): drives the
  // یادآوری bell link and the menu's "already exists" state.
  const reminder = reminderForService(item, dataset);
  const backLink = `<a class="btn btn--text detail-back" href="${back}">
    <span data-icon="arrow-right" aria-hidden="true"></span>
    <span>${t("maintenance.detail.backToList")}</span>
  </a>`;

  // ویرایش / حذف live in the Operations speed dial: the FAB anchor on
  // mobile, and the top bar (right after the back link) on desktop. The
  // same menu markup is rendered into both; CSS shows exactly one per
  // breakpoint and flips the expansion direction (up on mobile, down on
  // desktop) without duplicating state or handlers. Like the old FAB, the
  // menu only applies to ACTIVE items — inactive ones keep the
  // reactivate flow instead.
  const itemActions = inactive
    ? ""
    : `<div class="fab-menu fab-menu--topbar${open ? " fab-menu--open" : ""}">
        ${detailOperationsMenuHtml(item.id, open)}
      </div>`;

  return `
    <div class="detail-topbar">
      ${backLink}
      ${itemActions}
    </div>
    <section class="card service-detail-card">
      <div class="service-detail-card__sections">
        <section class="service-detail-card__header">
          <div class="service-detail-card__header-row">
            <div class="service-info">
              ${iconSpan(resolveServiceIcon(item), "service-info__icon")}
              <div class="service-info__main">
                <div class="service-info__name">${escHtml(item.name)}</div>
                ${detailLifetimeRowHtml(item, dataset)}
              </div>
            </div>
            <div class="service-detail-card__header-actions">
              ${
                reminder
                  ? `<a class="reminder-status-label" href="${remindersHash({ focus: reminder.id })}" title="${t("services.viewReminder")}">
                  <span data-icon="bell" aria-hidden="true"></span>
                  ${t("services.notification")}
                </a>`
                  : ""
              }
            </div>
          </div>
          ${inactive ? `<div class="service-detail__actions">${detailActionRowHtml(item, inactive)}</div>` : ""}
        </section>
        ${detailOverviewSectionHtml(item, dataset)}
        ${detailHistorySectionHtml(services)}
      </div>
    </section>
  `;
}

/**
 * The reminder linked to a service, or null. Single source for "does this
 * service already have a reminder" — shared by the detail-page status
 * label, the یادآوری menu action, and the focus deep link. A synced
 * reminder wins over a manual one (the relationship it owns), matching
 * the old anti-duplicate rule: never create a second reminder for a
 * service that already has one.
 */
function reminderForService(
  item: MaintenanceItem,
  dataset: ReturnType<typeof store.get>,
): Reminder | null {
  const linked = dataset.reminders.filter((reminder) => reminder.serviceId === item.id);
  const synced = linked.find((reminder) => reminder.syncWithService);
  return synced ?? linked[0] ?? null;
}

/** Body actions under the header — only the legacy inactive-item reactivate
 * flow remains here; the primary record action lives in the floating bottom
 * action bar (fabBarHtml). */
function detailActionRowHtml(item: MaintenanceItem, inactive: boolean): string {
  if (!inactive) return "";
  return `
    <button type="button" class="btn btn--filled js-reactivate-item" data-id="${escHtml(item.id)}">
      ${t("maintenance.detail.reactivate")}
    </button>
  `;
}

/** Lifetime row under the service name:
 * `عمر قطعه ≈ ۴۰٬۰۰۰ کیلومتر (تقریباً ۲ سال)` when annual mileage allows
 * an estimate; otherwise just the km line. */
function detailLifetimeRowHtml(
  item: MaintenanceItem,
  dataset: ReturnType<typeof store.get>,
): string {
  const { intervalKm } = item.rule;
  if (intervalKm == null) return "";

  const averageAnnual =
    dataset.vehicles.find((vehicle) => vehicle.id === item.vehicleId)?.averageAnnualDistance ?? null;
  const estimatedDays =
    averageAnnual != null && Number.isFinite(averageAnnual) && averageAnnual > 0
      ? Math.round((intervalKm * 365) / averageAnnual)
      : null;
  const duration =
    estimatedDays != null && estimatedDays > 0
      ? ` (${t("services.approximately")} ${formatLifespanDuration(estimatedDays)})`
      : "";

  return `
    <div class="service-info__lifetime">
      ${t("services.lifeKm")} ≈ ${faNum(intervalKm)} ${t("common.kmUnit")}${duration}
    </div>
  `;
}

/**
 * Operations speed dial markup, shared by the mobile FAB anchor (inside
 * .fab-bar, expands upward) and the desktop top-bar anchor (inside
 * .detail-topbar, right after the back link, expands downward). Rendered
 * into both — CSS shows exactly one per breakpoint — so both anchors stay
 * in one state (detailMenuOpen) with one set of handlers (the shared
 * js-detail-menu-* / js-service-menu-* / js-record-service hooks).
 *
 * --fab-stagger orders the stagger: 0 = nearest the trigger (appears
 * first), higher = farther (appears later). The DOM order keeps Delete
 * first for the upward dial (danger farthest from the trigger).
 */
function detailOperationsMenuHtml(itemId: string, open: boolean): string {
  const dataset = store.get();
  const item = dataset.maintenanceItems.find((candidate) => candidate.id === itemId);
  // The یادآوری action needs the live item to build its target; without it
  // (item deleted mid-session) the link simply has no target.
  const reminder = item != null ? reminderForService(item, dataset) : null;
  // No reminder → the creation flow (service-synchronized add form). With
  // one already present → a button that opens the "already has a reminder"
  // message instead of silently creating a duplicate.
  const reminderHref =
    item != null && reminder == null ? remindersHash({ service: item.id }) : "#/reminders";
  return `
    <div class="card-menu__backdrop js-detail-menu-close"></div>
    <div class="fab-menu__actions" role="menu" aria-label="${t("services.operations")}">
      <button type="button" class="card-menu__item card-menu__item--danger fab-menu__action js-service-menu-delete"
        role="menuitem" data-id="${escHtml(itemId)}" style="--fab-stagger: 3">
        <span data-icon="trash-2" aria-hidden="true"></span>
        ${t("maintenance.detail.delete")}
      </button>
      <button type="button" class="card-menu__item fab-menu__action js-service-menu-edit"
        role="menuitem" data-id="${escHtml(itemId)}" style="--fab-stagger: 2">
        <span data-icon="pencil" aria-hidden="true"></span>
        ${t("maintenance.editItem")}
      </button>
      ${
        reminder != null
          ? `<button type="button" class="card-menu__item fab-menu__action js-reminder-exists"
        role="menuitem" data-reminder-id="${escHtml(reminder.id)}" style="--fab-stagger: 1">
        <span data-icon="bell" aria-hidden="true"></span>
        ${t("services.notification")}
      </button>`
          : `<a class="card-menu__item fab-menu__action js-detail-notification" role="menuitem"
        href="${reminderHref}" style="--fab-stagger: 1">
        <span data-icon="bell" aria-hidden="true"></span>
        ${t("services.notification")}
      </a>`
      }
      <button type="button" class="card-menu__item fab-menu__action js-record-service"
        role="menuitem" data-id="${escHtml(itemId)}" style="--fab-stagger: 0">
        <span data-icon="refresh-cw" aria-hidden="true"></span>
        ${t("maintenance.detail.replaceService")}
      </button>
    </div>
    <button type="button" class="btn btn--filled fab-menu__toggle js-detail-menu-toggle"
      aria-haspopup="menu" aria-expanded="${open}"
      aria-label="${t("services.operations")}">
      <span class="fab-menu__toggle-icon" aria-hidden="true">
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--open" data-icon="x"></span>
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--closed" data-icon="settings-2"></span>
      </span>
      ${t("services.operations")}
    </button>`;
}

function detailOverviewSectionHtml(item: MaintenanceItem, dataset: ReturnType<typeof store.get>): string {
  const calc = calculateMaintenance(item, contextForVehicle(dataset, item.vehicleId));
  const percent = calc.remainingPercent;
  const rounded = percent != null ? Math.max(0, Math.min(100, Math.round(percent))) : null;
  // The same rounded value colors the percentage text and the bar fill, so
  // the value and the chart always agree.
  const band = rounded != null ? healthBand(rounded, dataset.settings.statusThresholds) : null;

  const healthValue =
    rounded != null ? `${faNum(rounded)}<small class="status-card__unit">٪</small>` : "—";
  const healthBar =
    rounded != null && band != null
      ? `<div class="health-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${rounded}" aria-label="${t("maintenance.detail.health")}">
          <div class="health-bar__fill health-bar__fill--${band}" style="width: ${rounded}%"></div>
        </div>`
      : "";

  const recommendedDate = calc.estimatedDueDate ?? calc.nextDueDate;
  const dateValue = recommendedDate ? formatDate(recommendedDate) : t("maintenance.detail.notRecorded");
  let dateSecondary = "";
  if (recommendedDate) {
    dateSecondary = formatRemainingCountdown(diffDays(recommendedDate, todayIso()));
  }

  const dueKm = calc.nextDueOdometer;
  const kmValue =
    dueKm != null ? `${faNum(dueKm)} ${t("common.kmUnit")}` : t("maintenance.detail.notRecorded");
  let kmSecondary = "";
  if (calc.remainingKm != null) {
    kmSecondary =
      calc.remainingKm >= 0
        ? `${faNum(calc.remainingKm)} ${t("common.kmUnit")} ${t("maintenance.detail.remainingKm")}`
        : `${faNum(-calc.remainingKm)} ${t("common.kmUnit")} ${t("maintenance.detail.pastKm")}`;
  }

  return `
    <section class="service-detail-card__status">
      <div class="status-grid">
        <article class="status-card">
          <span class="status-card__icon" data-icon="heart" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("maintenance.detail.health")}</h3>
          <div class="status-card__value${rounded != null && band != null ? ` status-card__value--${band}` : ""}">${healthValue}</div>
          ${healthBar}
        </article>
        <article class="status-card">
          <span class="status-card__icon" data-icon="calendar" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("maintenance.detail.recommendedDate")}</h3>
          <div class="status-card__value">${escHtml(dateValue)}</div>
          ${dateSecondary ? `<div class="status-card__secondary">${escHtml(dateSecondary)}</div>` : ""}
        </article>
        <article class="status-card">
          <span class="status-card__icon" data-icon="gauge" aria-hidden="true"></span>
          <h3 class="status-card__title">${t("maintenance.detail.recommendedKm")}</h3>
          <div class="status-card__value">${escHtml(kmValue)}</div>
          ${kmSecondary ? `<div class="status-card__secondary">${escHtml(kmSecondary)}</div>` : ""}
        </article>
      </div>
    </section>
  `;
}

/** Row actions for a history record: a single three-dot button opening a
 * dropdown popover with the ویرایش / جزئیات / حذف text actions (nothing is
 * injected into the row itself). */
function historyRowActionsHtml(
  record: { id: string; date: string; odometer: number | null },
): string {
  const menuOpen = state.recordMenu?.recordId === record.id;
  return `
    <div class="history__actions">
      <button type="button" class="icon-btn js-record-menu-toggle" data-id="${escHtml(record.id)}"
        aria-haspopup="menu" aria-expanded="${menuOpen}"
        aria-label="${t("maintenance.detail.recordMenu")}" title="${t("maintenance.detail.recordMenu")}">
        <span data-icon="more-horizontal"></span>
      </button>
      ${menuOpen ? recordMenuHtml(record.id) : ""}
    </div>
  `;
}

/** Dropdown popover + full-screen click-away backdrop for a record's menu. */
function recordMenuHtml(recordId: string): string {
  return `
    <div class="card-menu__backdrop js-record-menu-backdrop"></div>
    <div class="history-menu" role="menu" aria-label="${t("maintenance.detail.recordMenu")}">
      <button type="button" class="card-menu__item js-record-menu-edit" role="menuitem"
        data-id="${escHtml(recordId)}">
        <span data-icon="pencil"></span>
        ${t("maintenance.detail.editRecord")}
      </button>
      <button type="button" class="card-menu__item js-record-menu-info" role="menuitem"
        data-id="${escHtml(recordId)}">
        <span data-icon="info"></span>
        ${t("maintenance.detail.recordInfo")}
      </button>
      <div class="card-menu__divider" role="separator"></div>
      <button type="button" class="card-menu__item card-menu__item--danger js-record-menu-delete" role="menuitem"
        data-id="${escHtml(recordId)}">
        <span data-icon="trash-2"></span>
        ${t("maintenance.detail.delete")}
      </button>
    </div>
  `;
}

/** Single-row history entry: date first, mileage after, cost when present, actions at the left. */
function historyRecordRowHtml(
  record: { id: string; date: string; odometer: number | null; cost: number | null },
): string {
  return `
    <li class="history__item">
      <div class="history__main">
        <span class="history__date">${formatDate(record.date)}</span>
        ${
          record.odometer != null
            ? `<span class="history__km">${faNum(record.odometer)} ${t("common.kmUnit")}</span>`
            : ""
        }
        ${
          record.cost != null
            ? `<span class="history__cost">${faNum(record.cost)} ${currencyLabel(store.get().settings.currency)}</span>`
            : ""
        }
      </div>
      ${historyRowActionsHtml(record)}
    </li>
  `;
}

/** History content inside the unified card's third section — collapsible:
 * the section header toggles the panel (collapsed by default, per item).
 * Every item's service history renders here (سوابق سرویس). */
function detailHistorySectionHtml(services: ServiceRecord[]): string {
  const serviceRows = sortHistoryNewestFirst(services)
    .map((record) => historyRecordRowHtml(record))
    .join("");

  const title = t("maintenance.detail.serviceHistoryTitle");
  const serviceBlock = serviceRows ? `<ul class="history__list">${serviceRows}</ul>` : "";

  let content = "";
  if (state.historyOpen) {
    content = `
    ${serviceBlock || `<p class="history__empty">${t("maintenance.detail.noServiceHistory")}</p>`}`;
  }

  return `
    <section class="service-detail-card__history service-detail__section--board">
      <h2 class="service-detail__section-title">
        <button type="button" class="collapse-head js-history-toggle" aria-expanded="${state.historyOpen}"
          aria-controls="service-detail-history-panel">
          <span>${title}</span>
          <span class="collapse-head__chevron" data-icon="chevron-right"></span>
        </button>
      </h2>
      <div id="service-detail-history-panel" class="service-detail__history-panel">${content}</div>
    </section>
  `;
}

/* --- Record service forms (detail page) --- */

function defaultRecordOdometer(itemId: string): number | null {
  const dataset = store.get();
  const item = dataset.maintenanceItems.find((candidate) => candidate.id === itemId);
  if (!item?.vehicleId) return null;
  const vehicle = dataset.vehicles.find((v) => v.id === item.vehicleId);
  return vehicle?.currentOdometer ?? null;
}

function findServiceRecord(recordId: string | null): ServiceRecord | null {
  if (!recordId) return null;
  return store.get().serviceHistory.find((r) => r.id === recordId) ?? null;
}

/** Record add/edit forms live in a modal overlay (never inline on the page). */
function recordFormModalHtml(): string {
  if (!state.recordForm) return "";
  return recordServiceFormModalHtml();
}

function recordServiceFormModalHtml(): string {
  const form = state.recordForm;
  const record = form ? findServiceRecord(form.recordId) : null;
  const isEdit = record != null;
  const itemId = form?.itemId ?? "";
  const defaultKm = defaultRecordOdometer(itemId);
  const title = isEdit ? t("maintenance.record.serviceEditTitle") : t("maintenance.record.serviceTitle");
  const currency = currencyLabel(store.get().settings.currency);

  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
      <form id="record-form" class="form" novalidate>
        <div class="form__title">${escHtml(title)}</div>
        <div class="field">
          <label class="field__label" for="record-date">${t("maintenance.record.dateLabel")}</label>
          ${dateFieldHtml({
            fieldId: "record-date",
            name: "date",
            // Never auto-fill today — the user records the actual service
            // date (the record's own value still shows when editing).
            value: record?.date ?? "",
            label: t("maintenance.record.dateLabel"),
          })}
          <p class="field__error" id="record-error-date" hidden></p>
        </div>
        <div class="field">
          <label class="field__label" for="record-odometer">${t("maintenance.record.odometerLabel")}</label>
          <div class="affix-field">
            <input class="field__input affix-field__input" id="record-odometer" name="odometer" type="number"
              inputmode="numeric" min="0" step="1" value="${record?.odometer ?? ""}" />
            <button type="button" class="affix-field__btn js-use-current-km"
              ${defaultKm == null ? "disabled" : ""}
              title="${escHtml(t("services.useCurrentKm"))}"
              aria-label="${escHtml(t("services.useCurrentKm"))}">
              <span data-icon="download" aria-hidden="true"></span>
            </button>
          </div>
          <p class="field__error" id="record-error-odometer" hidden></p>
        </div>
        <div class="field">
          <label class="field__label" for="record-cost">${t("maintenance.record.costLabel")}</label>
          <input class="field__input" id="record-cost" name="cost" type="number"
            inputmode="decimal" min="0" step="any" value="${record?.cost ?? ""}"
            placeholder="${faNum(0)} ${currency}" />
          <p class="field__error" id="record-error-cost" hidden></p>
        </div>
        <div class="field">
          <label class="field__label" for="record-notes">${t("maintenance.record.notesLabel")}</label>
          <textarea class="field__input" id="record-notes" name="notes" rows="2"
            placeholder="${t("maintenance.record.notesPlaceholder")}">${record ? escHtml(record.notes) : ""}</textarea>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-record">${t("maintenance.record.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("maintenance.record.save")}</button>
        </div>
      </form>
      </div>
    </div>
  `;
}

/** Popover showing the full detail of one history record (cost, notes…). */
function recordDetailsModalHtml(): string {
  const details = state.recordDetails;
  if (!details) return "";
  const record = findServiceRecord(details.recordId);
  if (!record) return "";
  const title = t("maintenance.detail.recordInfoServiceTitle");

  const rows: { label: string; value: string }[] = [];
  rows.push({ label: t("maintenance.record.dateLabel"), value: formatDate(record.date) });
  if (record.odometer != null) {
    rows.push({
      label: t("maintenance.record.odometerLabel"),
      value: `${faNum(record.odometer)} ${t("common.kmUnit")}`,
    });
  }
  if (record.cost != null) {
    rows.push({
      label: t("maintenance.detail.costLabel"),
      value: `${faNum(record.cost)} ${currencyLabel(store.get().settings.currency)}`,
    });
  }
  const notes = record.notes?.trim() ?? "";
  const list = rows
    .map(
      (row) => `
        <div class="info-list__row"><dt>${escHtml(row.label)}</dt><dd>${escHtml(row.value)}</dd></div>
      `,
    )
    .join("");

  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
        <div class="modal__head">
          <div class="form__title">${escHtml(title)}</div>
          <button type="button" class="icon-btn js-close-overlay"
            aria-label="${t("common.close")}" title="${t("common.close")}">
            <span data-icon="x"></span>
          </button>
        </div>
        ${list ? `<dl class="info-list">${list}</dl>` : ""}
        ${
          notes
            ? `
        <div class="info-list__row">
          <dt>${t("maintenance.record.notesLabel")}</dt>
          <dd class="record-detail__note">${escHtml(notes)}</dd>
        </div>`
            : ""
        }
      </div>
    </div>
  `;
}

/**
 * "This service already has a reminder" message modal — shown when the
 * یادآوری action finds an existing reminder instead of silently creating
 * a duplicate. مشاهده navigates exactly like the detail page's reminder
 * status label: reminders index + scroll + temporary highlight (focus=).
 */
function reminderExistsModalHtml(): string {
  const reminderId = state.reminderExistsReminderId;
  if (!reminderId) return "";
  const reminder = store.get().reminders.find((candidate) => candidate.id === reminderId);
  if (!reminder) return "";
  return `
    <div class="modal-overlay">
      <div class="modal" role="alertdialog" aria-modal="true" aria-label="${t("services.reminderExistsTitle")}">
        <div class="form">
          <div class="form__title">${t("services.reminderExistsTitle")}</div>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-close-overlay">${t("common.cancel")}</button>
            <a class="btn btn--filled" href="${remindersHash({ focus: reminder.id })}">
              ${t("services.viewReminder")}
            </a>
          </div>
        </div>
      </div>
    </div>
  `;
}

/** Dedicated confirmation modal for deleting a service (detail header trash). */
function deleteConfirmModalHtml(): string {
  const itemId = state.deleteConfirmId;
  if (!itemId) return "";
  const item = store.get().maintenanceItems.find((candidate) => candidate.id === itemId);
  if (!item) return "";
  return `
    <div class="modal-overlay">
      <div class="modal" role="alertdialog" aria-modal="true" aria-label="${t("maintenance.detail.deleteServiceTitle")}">
        <div class="form">
          <div class="form__title">${t("maintenance.detail.deleteServiceTitle")}</div>
          <div class="box box--danger" role="alert">
            <span data-icon="triangle-alert"></span>
            <span>${t("maintenance.detail.deleteConfirm")} «${escHtml(item.name)}»</span>
          </div>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-close-overlay">${t("common.cancel")}</button>
            <button type="button" class="btn btn--danger js-confirm-delete" data-id="${escHtml(item.id)}">
              ${t("maintenance.detail.confirm")}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

/** Dedicated confirmation modal for deleting a history record. */
function recordDeleteConfirmModalHtml(): string {
  const confirm = state.recordDeleteConfirm;
  if (!confirm) return "";
  return `
    <div class="modal-overlay">
      <div class="modal" role="alertdialog" aria-modal="true" aria-label="${t("maintenance.detail.recordDeleteTitle")}">
        <div class="form">
          <div class="form__title">${t("maintenance.detail.recordDeleteTitle")}</div>
          <div class="box box--danger" role="alert">
            <span data-icon="triangle-alert"></span>
            <span>${t("maintenance.detail.recordDeleteConfirm")}</span>
          </div>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-close-overlay">${t("common.cancel")}</button>
            <button type="button" class="btn btn--danger js-confirm-record-delete"
              data-id="${escHtml(confirm.recordId)}">
              ${t("maintenance.detail.confirm")}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* --- Events --- */

function bind(container: HTMLElement): void {
  bindDateFields(container);
  bindListEvents(container);
  bindModalEvents(container);
  bindDetailEvents(container);
  bindFormEvents(container);
  bindRecordFormEvents(container);
}

/** Events on the list page (vehicle select, add button, picker). */
function bindListEvents(container: HTMLElement): void {
  /* Vehicle menu: open/close and pick a vehicle. */
  container.querySelectorAll<HTMLButtonElement>(".js-vehicle-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      state.vehicleMenuOpen = !state.vehicleMenuOpen;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLElement>(".js-vehicle-menu-close").forEach((el) => {
    el.addEventListener("click", () => {
      state.vehicleMenuOpen = false;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-vehicle-option").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.vehicleId ?? null;
      if (id) {
        state.selectedVehicleId = id;
        store.update((draft) => { draft.settings.defaultVehicleId = id; });
      }
      state.vehicleMenuOpen = false;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-add-service").forEach((button) => {
    button.addEventListener("click", () => {
      openTypePicker();
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-pick-type").forEach((button) => {
    button.addEventListener("click", () => {
      const catalogId = button.dataset.catalogId ?? null;
      openServiceForm(catalogId);
      redraw(container);
    });
  });

  /* Type-picker search: filtering happens on the live DOM (no redraw), so
   * the input keeps focus and the caret never jumps while typing. */
  const typeSearch = container.querySelector<HTMLInputElement>(".js-type-search");
  if (typeSearch) {
    typeSearch.addEventListener("input", () => {
      state.typeQuery = typeSearch.value;
      applyTypeFilter(container);
    });
    // A first Escape clears the query; the global handler only closes the
    // modal when the field is already empty.
    typeSearch.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && typeSearch.value !== "") {
        state.typeQuery = "";
        typeSearch.value = "";
        typeSearch.dispatchEvent(new Event("input"));
        event.preventDefault();
        event.stopPropagation();
      }
    });
  }
  container.querySelectorAll<HTMLButtonElement>(".js-type-search-clear").forEach((button) => {
    button.addEventListener("click", () => {
      const input = container.querySelector<HTMLInputElement>(".js-type-search");
      if (!input) return;
      state.typeQuery = "";
      input.value = "";
      input.dispatchEvent(new Event("input"));
      input.focus();
    });
  });

  /* Sort menu: toggle open/close and pick a sort mode. */
  container.querySelectorAll<HTMLButtonElement>(".js-sort-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      state.sortMenuOpen = !state.sortMenuOpen;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLElement>(".js-sort-menu-close").forEach((el) => {
    el.addEventListener("click", () => {
      state.sortMenuOpen = false;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-sort-option").forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.sort as SortMode | undefined;
      if (mode) {
        state.sortMode = mode;
        writeSortPreference(SERVICE_SORT_KEY, mode);
      }
      state.sortMenuOpen = false;
      redraw(container);
    });
  });

  const searchInput = container.querySelector<HTMLInputElement>(".js-search-input");
  searchInput?.addEventListener("input", (event) => {
    const value = (event.target as HTMLInputElement).value;
    state.searchQuery = value;
    const cursor = searchInput.selectionStart;
    redraw(container);
    const next = container.querySelector<HTMLInputElement>(".js-search-input");
    next?.focus();
    if (cursor != null) next?.setSelectionRange(cursor, cursor);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-search-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.searchOpen = !state.searchOpen;
      redraw(container);
      if (state.searchOpen) {
        const next = container.querySelector<HTMLInputElement>(".js-search-input");
        next?.focus();
      }
    });
  });
}

/** The container rendered last; used by the global Escape handler. */
let activeContainer: HTMLElement | null = null;

/**
 * Events shared by the modals: explicit close controls (انصراف / ×) CLOSE
 * the modal AND re-render (state-only changes would leave stale UI behind —
 * decision 27 pattern). Clicking outside a modal does NOT close it
 * (project-wide modal rule).
 */
function bindModalEvents(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".js-close-overlay").forEach((button) => {
    button.addEventListener("click", () => {
      closeModals();
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-close-icon-picker").forEach((button) => {
    button.addEventListener("click", () => {
      state.iconPickerOpen = false;
      redraw(container);
    });
  });
}

/** Pressing Esc closes an open modal (unless a date popover is open — that
 * popover owns the key first). Registered once per module load. */
function registerGlobalKeys(): void {
  if (globalKeysBound) return;
  globalKeysBound = true;
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const datePopoverOpen =
      document.querySelector<HTMLElement>("[data-df-popover]:not([hidden])") != null;
    if (datePopoverOpen) return;
    const container = activeContainer;
    if (!container) return;
    // Topmost modal first: the icon picker closes on its own Esc press; a
    // second Esc then closes the form modal beneath it.
    if (state.iconPickerOpen) {
      state.iconPickerOpen = false;
      redraw(container);
      return;
    }
    // Transient dropdown menus close on their own Esc press.
    if (state.recordMenu) {
      state.recordMenu = null;
      redraw(container);
      return;
    }
    if (state.detailMenuOpen) {
      setDetailMenuOpen(container, false);
      return;
    }
    if (
      !(
        state.pickerOpen ||
        state.form ||
        state.recordForm ||
        state.recordDetails ||
        state.recordDeleteConfirm ||
        state.reminderExistsReminderId ||
        state.deleteConfirmId
      )
    ) {
      return;
    }
    closeModals();
    redraw(container);
  });
}

let globalKeysBound = false;

function openTypePicker(): void {
  state.pickerOpen = true;
  state.form = null;
  state.formValues = {};
  state.typeQuery = "";
}

function openServiceForm(catalogId: string | null): void {
  state.pickerOpen = false;
  state.form = { mode: "add", catalogId: catalogId === "" ? null : catalogId };
  state.iconPickerOpen = false;
  state.formValues = {};
  const entry = catalogId ? catalogEntry(catalogId) : null;
  state.icon = entry?.icon ?? "cogwheel";
  state.iconMode = "icon";
  state.emoji = "";
  state.displayMode = healthMode(entry?.displayMode ?? "km");
}

function openEditServiceForm(item: MaintenanceItem): void {
  state.pickerOpen = false;
  state.form = { mode: "edit", itemId: item.id };
  state.iconPickerOpen = false;
  state.formValues = {};
  // Catalog-linked items always display the canonical icon; seed the form
  // with the resolved value so a stale persisted icon can never be written
  // back on save. Custom items keep their stored (user-chosen) icon.
  const resolvedIcon = resolveServiceIcon(item);
  if (ICON_ASSETS[resolvedIcon]) {
    state.iconMode = "icon";
    state.icon = resolvedIcon;
    state.emoji = "";
  } else {
    state.iconMode = "emoji";
    state.emoji = resolvedIcon;
    state.icon = "wrench";
  }
  state.displayMode = healthMode(item.rule.displayMode);
}

function closeModals(): void {
  state.pickerOpen = false;
  state.form = null;
  state.iconPickerOpen = false;
  state.recordForm = null;
  state.recordDetails = null;
  state.recordMenu = null;
  state.recordDeleteConfirm = null;
  state.reminderExistsReminderId = null;
  state.deleteConfirmId = null;
  state.deleteArmedId = null;
  state.detailMenuOpen = false;
}

/** Opens/closes the Operations FAB action menu by toggling the mounted
 * panel's class (CSS transitions animate both directions); aria-expanded
 * and state stay in sync so later full redraws render the same state. */
function setDetailMenuOpen(container: HTMLElement, open: boolean): void {
  state.detailMenuOpen = open;
  // Both menu anchors (mobile FAB + desktop top bar) exist in the DOM at
  // once; keep every instance's class and aria-expanded in sync so the
  // state is identical whichever one the user interacts with.
  container.querySelectorAll<HTMLElement>(".fab-menu").forEach((menu) => {
    menu.classList.toggle("fab-menu--open", open);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-detail-menu-toggle").forEach((button) => {
    button.setAttribute("aria-expanded", String(open));
  });
}

/** Events on the detail page. */
function bindDetailEvents(container: HTMLElement): void {
  const currentItemId = maintenanceItemIdFromHash(window.location.hash);

  /* Service History section on the detail page: expand/collapse. */
  container.querySelectorAll<HTMLButtonElement>(".js-history-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      state.historyOpen = !state.historyOpen;
      redraw(container);
    });
  });

  /* Operations FAB menu: toggle + backdrop close. The mounted panel's
   * class is flipped directly (no full redraw) so the CSS transitions
   * animate both the expand and the collapse; state stays in sync so any
   * later full redraw renders the same state. The یادآوری item is a plain
   * navigation link — hashchange re-renders the route and the menu goes
   * away with the view. */
  container.querySelectorAll<HTMLButtonElement>(".js-detail-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      setDetailMenuOpen(container, !state.detailMenuOpen);
    });
  });
  container.querySelectorAll<HTMLElement>(".js-detail-menu-close").forEach((el) => {
    el.addEventListener("click", () => {
      setDetailMenuOpen(container, false);
    });
  });

  /* ویرایش/حذف on the detail page's Operations menu. */
  container.querySelectorAll<HTMLButtonElement>(".js-service-menu-edit").forEach((button) => {
    button.addEventListener("click", () => {
      const item = store.get().maintenanceItems.find((candidate) => candidate.id === button.dataset.id);
      if (!item) return;
      state.detailMenuOpen = false;
      openEditServiceForm(item);
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-service-menu-delete").forEach((button) => {
    button.addEventListener("click", () => {
      state.detailMenuOpen = false;
      state.deleteConfirmId = button.dataset.id ?? null;
      redraw(container);
    });
  });

  /* یادآوری with an existing reminder: never create a duplicate — open the
   * "already has a reminder" message (مشاهده navigates to the reminder's
   * card via the focus deep link). */
  container.querySelectorAll<HTMLButtonElement>(".js-reminder-exists").forEach((button) => {
    button.addEventListener("click", () => {
      state.detailMenuOpen = false;
      state.reminderExistsReminderId = button.dataset.reminderId ?? null;
      redraw(container);
    });
  });

  container.querySelectorAll<HTMLButtonElement>(".js-record-service").forEach((button) => {
    button.addEventListener("click", () => {
      state.recordDetails = null;
      state.recordMenu = null;
      state.recordDeleteConfirm = null;
      state.detailMenuOpen = false;
      state.recordForm = { recordId: null, itemId: button.dataset.id ?? currentItemId ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-cancel-record").forEach((button) => {
    button.addEventListener("click", () => {
      state.recordForm = null;
      state.recordDeleteConfirm = null;
      redraw(container);
    });
  });
  /* Three-dot menu on history rows: toggle + click-away backdrop + items. */
  container.querySelectorAll<HTMLButtonElement>(".js-record-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.id ?? "";
      state.recordMenu = state.recordMenu?.recordId === id ? null : { recordId: id };
      redraw(container);
    });
  });
  container.querySelector<HTMLElement>(".js-record-menu-backdrop")?.addEventListener("click", () => {
    state.recordMenu = null;
    redraw(container);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-record-menu-edit").forEach((button) => {
    button.addEventListener("click", () => {
      state.recordMenu = null;
      state.recordDetails = null;
      state.recordDeleteConfirm = null;
      state.recordForm = { recordId: button.dataset.id ?? null, itemId: currentItemId ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-record-menu-info").forEach((button) => {
    button.addEventListener("click", () => {
      state.recordMenu = null;
      state.recordForm = null;
      state.recordDeleteConfirm = null;
      state.recordDetails = { recordId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-record-menu-delete").forEach((button) => {
    button.addEventListener("click", () => {
      state.recordMenu = null;
      state.recordForm = null;
      state.recordDetails = null;
      state.recordDeleteConfirm = { recordId: button.dataset.id ?? "" };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-confirm-record-delete").forEach((button) => {
    button.addEventListener("click", () => {
      deleteRecord(button.dataset.id ?? "");
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-reactivate-item").forEach((button) => {
    button.addEventListener("click", () => {
      const itemId = button.dataset.id;
      store.update((draft) => {
        const item = draft.maintenanceItems.find((candidate) => candidate.id === itemId);
        if (item) {
          item.active = true;
          item.updatedAt = new Date().toISOString();
        }
      });
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-arm-delete").forEach((button) => {
    button.addEventListener("click", () => {
      state.deleteArmedId = button.dataset.id ?? null;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-cancel-delete").forEach((button) => {
    button.addEventListener("click", () => {
      state.deleteArmedId = null;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-confirm-delete").forEach((button) => {
    button.addEventListener("click", () => {
      deleteItemPermanently(button.dataset.id ?? null);
    });
  });
}

/** Removes one history record (service event). */
function deleteRecord(recordId: string): void {
  if (!recordId) return;
  state.recordDeleteConfirm = null;
  state.recordMenu = null;
  store.update((draft) => {
    draft.serviceHistory = draft.serviceHistory.filter((record) => record.id !== recordId);
  });
}

/** Removes the item AND its history records. Leaves the detail page if open. */
function deleteItemPermanently(itemId: string | null): void {
  if (!itemId) return;
  state.deleteConfirmId = null;
  state.deleteArmedId = null;
  state.recordForm = null;
  store.update((draft) => {
    draft.maintenanceItems = draft.maintenanceItems.filter((item) => item.id !== itemId);
    draft.serviceHistory = draft.serviceHistory.filter((record) => record.maintenanceItemId !== itemId);
  });
  if (maintenanceItemIdFromHash(window.location.hash) === itemId) {
    window.location.hash = "#/maintenance";
  }
}

/** Events for the service form modal (icon picker, calc mode, submit). */
function bindFormEvents(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".js-form-back").forEach((button) => {
    button.addEventListener("click", () => {
      // Returning to the service-type picker keeps the whole modal flow
      // open (search query preserved) instead of discarding it. Editing
      // a service starts from the detail page, not the picker — there
      // the back button closes the form and returns to the item.
      if (state.form && state.form.mode === "add") {
        state.pickerOpen = true;
        state.form = null;
        state.iconPickerOpen = false;
        state.formValues = {};
        redraw(container);
        return;
      }
      closeModals();
      redraw(container);
    });
  });

  container.querySelectorAll<HTMLButtonElement>(".js-icon-mode").forEach((button) => {
    button.addEventListener("click", () => {
      state.iconMode = button.dataset.mode === "emoji" ? "emoji" : "icon";
      redraw(container);
    });
  });
  const emojiInput = container.querySelector<HTMLInputElement>("#service-emoji");
  emojiInput?.addEventListener("input", () => {
    state.emoji = emojiInput.value;
    const error = container.querySelector<HTMLElement>(".js-emoji-error");
    const valid = isSingleEmoji(state.emoji);
    const empty = state.emoji.trim() === "";
    if (error) {
      error.hidden = valid || empty;
      if (!error.hidden) error.textContent = "فقط یک ایموجی معتبر وارد کنید.";
    }
    emojiInput.classList.toggle("field__input--error", !valid && !empty);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-icon-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      state.iconPickerOpen = !state.iconPickerOpen;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-form-icon-choice").forEach((button) => {
    button.addEventListener("click", () => {
      state.icon = button.dataset.formIcon ?? state.icon;
      state.iconPickerOpen = false;
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-display-option").forEach((button) => {
    button.addEventListener("click", () => {
      state.displayMode = (button.dataset.display as DisplayMode) ?? "auto";
      redraw(container);
    });
  });
  /* «استفاده از کیلومتر فعلی»: quick-fills the last-replacement odometer
   * with the vehicle's registered mileage. Only a UI convenience — the
   * value flows through the same input/capture path as manual typing. */
  container.querySelectorAll<HTMLButtonElement>(".js-use-current-km").forEach((button) => {
    button.addEventListener("click", () => {
      const dataset = store.get();
      const vehicleId = resolveSelectedVehicleId(dataset);
      const km = vehicleId ? (dataset.vehicles.find((v) => v.id === vehicleId)?.currentOdometer ?? null) : null;
      if (km == null) return;
      const input = container.querySelector<HTMLInputElement>("#service-odometer");
      if (!input) return;
      input.value = String(km);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });
  /* «استفاده از مقدار پیشنهادی»: fills عمر قطعه from the configured
   * recommendation. Only on click — never overwrites typed values alone. */
  container.querySelectorAll<HTMLButtonElement>(".js-use-recommended-km").forEach((button) => {
    button.addEventListener("click", () => {
      const km = Number(button.dataset.recommendedKm);
      if (!Number.isFinite(km) || km <= 0) return;
      const input = container.querySelector<HTMLInputElement>("#service-km");
      if (!input) return;
      input.value = String(km);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });

  const serviceForm = container.querySelector<HTMLFormElement>("#service-form");
  serviceForm?.addEventListener("input", captureFormValue);
  serviceForm?.addEventListener("change", captureFormValue);
  serviceForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitServiceForm(container, event.currentTarget as HTMLFormElement);
  });
}

function bindRecordFormEvents(container: HTMLElement): void {
  const form = container.querySelector<HTMLFormElement>("#record-form");
  if (!form) return;
  /* «استفاده از کیلومتر فعلی»: quick-fills the record's odometer with the
   * vehicle's registered mileage — same convenience as in the service form. */
  container.querySelectorAll<HTMLButtonElement>(".js-use-current-km").forEach((button) => {
    button.addEventListener("click", () => {
      const itemId = state.recordForm?.itemId ?? "";
      const km = defaultRecordOdometer(itemId);
      if (km == null) return;
      const input = container.querySelector<HTMLInputElement>("#record-odometer");
      if (!input) return;
      input.value = String(km);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitRecordForm(container, form);
  });
}

/* --- Submit: add/edit service --- */

function submitServiceForm(container: HTMLElement, form: HTMLFormElement): void {
  const serviceForm = state.form;
  if (!serviceForm) return;
  const data = new FormData(form);
  const name = String(data.get("name") ?? "").trim();
  const kmRaw = String(data.get("intervalKm") ?? "").trim();
  const intervalKm = kmRaw === "" ? null : Number(toLatinDigits(kmRaw));
  // Time-based part lifetime was removed — parts are tracked by mileage only.
  const intervalMonths = null;
  const editing = serviceForm.mode === "edit";

  if (editing) {
    const item = store.get().maintenanceItems.find((c) => c.id === serviceForm.itemId);
    if (!item) return;
    // Catalog-linked items are developer-owned for the icon: always persist
    // the canonical icon so a stale stored value can never survive an edit.
    // Custom items keep the user-chosen icon from the picker.
    const canonical = canonicalIconForCatalogId(item.catalogId);
    let chosenIcon = state.icon;
    if (item.catalogId == null && state.iconMode === "emoji") {
      const emojiValue = state.emoji.trim();
      if (emojiValue !== "" && !isSingleEmoji(emojiValue)) {
        const error = container.querySelector<HTMLElement>(".js-emoji-error");
        if (error) {
          error.hidden = false;
          error.textContent = "فقط یک ایموجی معتبر وارد کنید.";
        }
        const input = container.querySelector<HTMLInputElement>("#service-emoji");
        if (input) {
          input.classList.add("field__input--error");
          input.focus();
        }
        return;
      }
      chosenIcon = emojiValue === "" ? "wrench" : emojiValue;
    }
    const draft: ItemDraft = {
      name,
      category: item.category as ItemDraft["category"],
      icon: canonical ?? chosenIcon,
      intervalKm,
      intervalMonths,
      displayMode: state.displayMode,
    };
    const errors = validateItemDraft(draft);
    if (errors.length > 0) {
      showServiceErrors(container, errors.map((error) => [error, t(DRAFT_ERROR_KEYS[error])]));
      return;
    }
    closeModals();
    store.update((draftData) => {
      const target = draftData.maintenanceItems.find((c) => c.id === item.id);
      if (!target) return;
      target.name = draft.name;
      target.icon = draft.icon;
      target.rule = {
        intervalKm: draft.intervalKm,
        intervalMonths: draft.intervalMonths,
        trigger: "any",
        displayMode: draft.displayMode,
      };
      target.updatedAt = new Date().toISOString();
    });
    return;
  }

  // Add a new service for the chosen vehicle.
  const entry = serviceForm.catalogId ? catalogEntry(serviceForm.catalogId) : null;
  const vehicleId = String(data.get("vehicleId") ?? "") || null;
  const date = String(data.get("serviceDate") ?? "");
  const odometerRaw = String(data.get("serviceOdometer") ?? "").trim();
  const odometer = odometerRaw === "" ? null : Number(toLatinDigits(odometerRaw));

  if (!entry && state.iconMode === "emoji") {
    const emojiValue = state.emoji.trim();
    if (emojiValue !== "" && !isSingleEmoji(emojiValue)) {
      const error = container.querySelector<HTMLElement>(".js-emoji-error");
      if (error) {
        error.hidden = false;
        error.textContent = "فقط یک ایموجی معتبر وارد کنید.";
      }
      const input = container.querySelector<HTMLInputElement>("#service-emoji");
      if (input) {
        input.classList.add("field__input--error");
        input.focus();
      }
      return;
    }
  }

  const draft: ItemDraft = {
    name,
    category: entry?.category ?? "other",
    // New catalog services always start from the current canonical icon
    // (acceptance 7); custom services use the user-picked icon.
    icon: entry
      ? (entry.icon ?? state.icon)
      : state.iconMode === "emoji"
        ? (state.emoji.trim() === "" ? "wrench" : state.emoji.trim())
        : state.icon,
    intervalKm,
    intervalMonths,
    displayMode: state.displayMode,
  };
  const errors = validateItemDraft(draft);
  const initialErrors = validateInitialService({ date, odometer }, todayIso());
  const costRaw = String(data.get("serviceCost") ?? "").trim();
  const cost = costRaw === "" ? null : Number(toLatinDigits(costRaw));
  const recordErrors = validateServiceRecordEntry({ date, odometer, cost }, { today: todayIso() });

  if (errors.length > 0 || initialErrors.length > 0 || recordErrors.length > 0) {
    showServiceErrors(container, [
      ...errors.map((error): [ItemDraftError | InitialDataError | ServiceRecordError, string] => [error, t(DRAFT_ERROR_KEYS[error])]),
      ...initialErrors.map((error): [ItemDraftError | InitialDataError | ServiceRecordError, string] => [error, t(INITIAL_ERROR_KEYS[error])]),
      ...recordErrors.map((error): [ItemDraftError | InitialDataError | ServiceRecordError, string] => [error as ItemDraftError | InitialDataError | ServiceRecordError, t(SERVICE_ERROR_KEYS[error])]),
    ]);
    return;
  }

  const now = new Date().toISOString();
  const itemId = createId();
  const catalogId = entry?.id ?? null;
  closeModals();
  store.update((draftData) => {
    const item = buildItem(draft, { catalogId, now, id: itemId, vehicleId });
    draftData.maintenanceItems.push(item);
    if (date === "") return;
    draftData.serviceHistory.push({
      id: createId(),
      maintenanceItemId: itemId,
      vehicleId,
      date,
      odometer,
      notes: "",
      cost,
      createdAt: now,
    });
  });
}

function showServiceErrors(
  container: HTMLElement,
  errors: [ItemDraftError | InitialDataError | ServiceRecordError, string][],
): void {
  for (const [error, message] of errors) {
    const id =
      error in DRAFT_ERROR_IDS
        ? DRAFT_ERROR_IDS[error as ItemDraftError]
        : error === "invalidOdometer"
          ? "service-error-odometer"
          : error === "invalidCost"
            ? "service-error-cost"
            : "service-error-date";
    const element = container.querySelector<HTMLElement>(`#${id}`);
    if (element) {
      element.textContent = message;
      element.hidden = false;
    }
  }
}

/* --- Submit: record service events (detail page) --- */

function submitRecordForm(container: HTMLElement, form: HTMLFormElement): void {
  const recordForm = state.recordForm;
  if (!recordForm) return;
  const itemId = maintenanceItemIdFromHash(window.location.hash);
  if (!itemId) return;
  const item = store.get().maintenanceItems.find((candidate) => candidate.id === itemId);
  if (!item) return;

  const data = new FormData(form);
  const date = String(data.get("date") ?? "");
  const kmRaw = String(data.get("odometer") ?? "").trim();
  const odometer = kmRaw === "" ? null : Number(toLatinDigits(kmRaw));
  const notes = String(data.get("notes") ?? "").trim();

  const costRaw = String(data.get("cost") ?? "").trim();
  const cost = costRaw === "" ? null : Number(toLatinDigits(costRaw));
  const errors = validateServiceRecordEntry({ date, odometer, cost }, { today: todayIso() });
  if (errors.length > 0) {
    showRecordErrors(container, errors.map((error) => [error, t(SERVICE_ERROR_KEYS[error])]));
    return;
  }
  state.recordForm = null;
  const now = new Date().toISOString();
  store.update((draft) => {
    const recordId = recordForm.recordId;
    if (recordId) {
      const record = draft.serviceHistory.find((r) => r.id === recordId);
      if (record) {
        record.date = date;
        record.odometer = odometer;
        record.cost = cost;
        record.notes = notes;
        return;
      }
    }
    draft.serviceHistory.push({
      id: createId(),
      maintenanceItemId: itemId,
      vehicleId: item.vehicleId,
      date,
      odometer,
      notes,
      cost,
      createdAt: now,
    });
  });
}

function showRecordErrors(container: HTMLElement, errors: [ServiceRecordError, string][]): void {
  for (const [error, message] of errors) {
    const fieldId =
      error === "invalidOdometer"
        ? "record-error-odometer"
        : error === "invalidCost"
          ? "record-error-cost"
          : "record-error-date";
    const element = container.querySelector<HTMLElement>(`#${fieldId}`);
    if (element) {
      element.textContent = message;
      element.hidden = false;
    }
  }
}

/** Re-renders without notifying the store (view-local transitions). */
function redraw(container: HTMLElement): void {
  container.innerHTML = servicesViewHtml();
  bind(container);
  applyIcons();
  bindFloatingFields(container);
  applyTypeFilter(container);
  alignFabBar();
}
