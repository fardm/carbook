import { CATALOG, REPAIR_CATALOG, catalogEntry, serviceName } from "../catalog";
import { resolveRepairIcon } from "../domain/repair-icon";
import { createId } from "../domain/ids";
import type { Repair, RepairRecord } from "../domain/types";
import { t } from "../i18n";
import { store } from "../state/store";
import { bindDateFields, dateFieldHtml } from "../ui/date-field";
import { validateServiceRecordEntry } from "../domain/records";
import { toLatinDigits } from "../ui/format";
import { currencyLabel } from "../ui/currency";
import { escHtml } from "../ui/escape";
import { alignFabBar } from "../ui/fab";
import { faNum, formatDate } from "../ui/format";
import { bindFloatingFields } from "../ui/floating-field";
import { applyIcons, CUSTOM_ICON_CHOICES, ICON_ASSETS } from "../ui/icons";
import { readSortPreference, writeSortPreference } from "../ui/sort-preference";
import { matchesTitle } from "../ui/text-search";
import { repairDetailHash, repairIdFromHash } from "../ui/router";

type SortMode =
  | "healthBest"
  | "healthWorst"
  | "dueDateNearest"
  | "dueDateFarthest"
  | "remainingKmLeast"
  | "remainingKmMost"
  | "serviceDateNewest"
  | "serviceDateOldest";

const REPAIR_SORT_MODES = [
  "healthBest",
  "healthWorst",
  "dueDateNearest",
  "dueDateFarthest",
  "remainingKmLeast",
  "remainingKmMost",
  "serviceDateNewest",
  "serviceDateOldest",
] as const;
const REPAIR_SORT_KEY = "carbook:sort:repairs";

interface RepairsViewState {
  selectedVehicleId: string | null;
  pickerOpen: boolean;
  typeQuery: string;
  form: { mode: "add"; catalogId: string | null } | { mode: "edit"; repairId: string } | null;
  icon: string;
  iconMode: "icon" | "emoji";
  emoji: string;
  iconPickerOpen: boolean;
  formValues: Record<string, string>;
  recordForm: { recordId: string | null; repairId: string } | null;
  recordDeleteConfirm: { recordId: string } | null;
  deleteConfirmId: string | null;
  vehicleMenuOpen: boolean;
  sortMode: SortMode;
  searchQuery: string;
  searchOpen: boolean;
  sortMenuOpen: boolean;
  detailMenuOpen: boolean;
}

const state: RepairsViewState = {
  selectedVehicleId: null,
  pickerOpen: false,
  typeQuery: "",
  form: null,
  icon: "wrench",
  iconMode: "icon",
  emoji: "",
  iconPickerOpen: false,
  formValues: {},
  recordForm: null,
  recordDeleteConfirm: null,
  deleteConfirmId: null,
  vehicleMenuOpen: false,
  sortMode: readSortPreference(REPAIR_SORT_KEY, REPAIR_SORT_MODES, "serviceDateNewest") as SortMode,
  searchQuery: "",
  searchOpen: false,
  sortMenuOpen: false,
  detailMenuOpen: false,
};

function fieldValue(field: string, fallback: string = ""): string {
  return state.formValues[field] ?? fallback;
}
function captureFormValue(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLSelectElement | null;
  if (!target || !target.name || target.type === "checkbox") return;
  state.formValues[target.name] = target.value;
}

function closeModals(): void {
  state.pickerOpen = false;
  state.form = null;
  state.iconPickerOpen = false;
  state.recordForm = null;
  state.recordDeleteConfirm = null;
  state.deleteConfirmId = null;
}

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

export function renderRepairs(container: HTMLElement): () => void {
  closeModals();
  state.vehicleMenuOpen = false;
  state.sortMenuOpen = false;
  state.detailMenuOpen = false;
  const draw = (): void => {
    activeContainer = container;
    container.innerHTML = repairsViewHtml();
    bind(container);
    applyIcons();
    bindFloatingFields(container);
    bindDateFields(container);
    alignFabBar();
  };
  registerGlobalKeys();
  draw();
  return store.subscribe(draw);
}

let activeContainer: HTMLElement | null = null;

function repairsViewHtml(): string {
  const repairId = repairIdFromHash(window.location.hash);
  const detail = repairId ? repairDetailPageHtml(repairId) : repairsListHtml();
  const fab = repairId ? detailFabBarHtml(repairId) : listFabBarHtml();
  const overlay = state.pickerOpen
    ? typePickerModalHtml()
    : state.form
      ? repairFormModalHtml() + (state.iconPickerOpen ? iconPickerModalHtml() : "")
      : state.recordForm
        ? recordFormModalHtml()
        : state.recordDeleteConfirm
          ? recordDeleteConfirmModalHtml()
          : state.deleteConfirmId
            ? deleteConfirmModalHtml()
            : "";
  return `<div class="view-stack view-stack--fab">${detail}${fab}${overlay}</div>`;
}

function resolveSelectedVehicleId(dataset: ReturnType<typeof store.get>): string | null {
  if (state.selectedVehicleId && dataset.vehicles.some((v) => v.id === state.selectedVehicleId)) {
    return state.selectedVehicleId;
  }
  const param = repairsVehicleIdFromHash(window.location.hash);
  if (param && dataset.vehicles.some((v) => v.id === param)) return param;
  const defaultId = dataset.settings.defaultVehicleId;
  if (defaultId && dataset.vehicles.some((v) => v.id === defaultId)) return defaultId;
  return dataset.vehicles[0]?.id ?? null;
}

function repairsListHtml(): string {
  const dataset = store.get();
  const vehicleId = resolveSelectedVehicleId(dataset);
  const repairs = dataset.repairs.filter((r) => r.vehicleId === vehicleId);
  const query = state.searchQuery ?? "";
  const filtered = query ? repairs.filter((r) => matchesTitle(r.name, query)) : repairs;
  const sorted = sortedRepairs(filtered, dataset);
  const toolbar = repairsToolbarHtml(dataset, vehicleId);
  const body =
    dataset.vehicles.length === 0
      ? noVehicleHtml()
      : repairs.length === 0
        ? emptyHtml()
        : sorted.length === 0
          ? `<p class="empty-note">موردی یافت نشد.</p>`
          : `<div class="services-grid">${sorted.map((r) => repairCardHtml(r)).join("")}</div>`;
  return `
    <div class="page-header"><h1 class="view-title">${t("view.repairs.title")}</h1></div>
    <div class="services-toolbar-row">${toolbar}</div>
    ${body}
  `;
}

function repairsToolbarHtml(dataset: ReturnType<typeof store.get>, selectedId: string | null): string {
  const noVehicles = dataset.vehicles.length === 0;
  const addButton = `<button type="button" class="btn btn--filled js-add-repair services-toolbar__add" ${noVehicles ? "disabled" : ""}><span data-icon="plus"></span> ثبت تعمیر جدید</button>`;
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

function vehicleMenuHtml(dataset: ReturnType<typeof store.get>, selectedId: string | null): string {
  const selectedVehicle = dataset.vehicles.find((v) => v.id === selectedId) ?? null;
  const triggerLabel = selectedVehicle ? escHtml(selectedVehicle.name) : escHtml("خودرو");
  const disabled = dataset.vehicles.length === 0;
  const items = dataset.vehicles
    .map(
      (vehicle) => `
        <button type="button" class="card-menu__item js-vehicle-option" data-vehicle-id="${escHtml(vehicle.id)}" aria-pressed="${vehicle.id === selectedId}">
          ${escHtml(vehicle.name)}
          ${vehicle.id === selectedId ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>` : ""}
        </button>`,
    )
    .join("");
  return `
    <div class="vehicle-menu${state.vehicleMenuOpen ? " vehicle-menu--open" : ""}">
      ${state.vehicleMenuOpen ? `<div class="card-menu__backdrop js-vehicle-menu-close"></div>` : ""}
      <button type="button" class="btn btn--secondary vehicle-menu__trigger js-vehicle-menu-toggle" aria-haspopup="true" aria-expanded="${state.vehicleMenuOpen}" ${disabled ? "disabled" : ""}>
        <span data-icon="car" aria-hidden="true"></span> ${triggerLabel}
        <span class="vehicle-menu__chevron" data-icon="chevron-right" aria-hidden="true"></span>
      </button>
      ${state.vehicleMenuOpen ? `<div class="card-menu__popover vehicle-menu__popover" role="menu">${items}</div>` : ""}
    </div>
  `;
}

/** Sort button + dropdown popover for the repairs list (mirrors services). */
function sortMenuHtml(disabled = false): string {
  type Group = { labelKey: string; options: Array<{ mode: SortMode; labelKey: string }> };
  const groups: Group[] = [
    { labelKey: "سلامت", options: [
      { mode: "healthBest", labelKey: "سالم‌ترین" },
      { mode: "healthWorst", labelKey: "ناسالم‌ترین" },
    ]},
    { labelKey: "موعد", options: [
      { mode: "dueDateNearest", labelKey: "نزدیک‌ترین" },
      { mode: "dueDateFarthest", labelKey: "دورترین" },
    ]},
    { labelKey: "کیلومتر", options: [
      { mode: "remainingKmLeast", labelKey: "کمترین" },
      { mode: "remainingKmMost", labelKey: "بیشترین" },
    ]},
    { labelKey: "تاریخ تعمیر", options: [
      { mode: "serviceDateNewest", labelKey: "جدیدترین" },
      { mode: "serviceDateOldest", labelKey: "قدیمی‌ترین" },
    ]},
  ];
  const groupItems = groups.map((group, gi) => `
    <div class="sort-menu__group-label">${group.labelKey}</div>
    ${group.options.map((opt) => `
      <button type="button" class="card-menu__item js-sort-option" data-sort="${opt.mode}"
        aria-pressed="${state.sortMode === opt.mode}">
        ${opt.labelKey}
        ${state.sortMode === opt.mode ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>` : ""}
      </button>`).join("")}
    ${gi < groups.length - 1 ? `<div class="card-menu__divider"></div>` : ""}`).join("");
  return `
    <div class="sort-menu${state.sortMenuOpen ? " sort-menu--open" : ""}">
      ${state.sortMenuOpen ? `<div class="card-menu__backdrop js-sort-menu-close"></div>` : ""}
      <button type="button" class="btn btn--secondary sort-menu__trigger js-sort-menu-toggle"
        aria-haspopup="true" aria-expanded="${state.sortMenuOpen}"
        aria-label="مرتب‌سازی"
        ${disabled ? "disabled" : ""}>
        <span data-icon="arrow-up-down" aria-hidden="true"></span>
        مرتب‌سازی
      </button>
      ${state.sortMenuOpen
        ? `<div class="card-menu__popover sort-menu__popover" role="menu">${groupItems}</div>`
        : ""}
    </div>
  `;
}

function sortedRepairs(repairs: Repair[], dataset: ReturnType<typeof store.get>): Repair[] {
  const lastDate = (repair: Repair): string | null => {
    const records = dataset.repairHistory.filter((r) => r.repairId === repair.id);
    if (records.length === 0) return null;
    return records.map((r) => r.date).sort().reverse()[0];
  };
  const lastOdo = (repair: Repair): number | null => {
    const records = dataset.repairHistory.filter((r) => r.repairId === repair.id);
    if (records.length === 0) return null;
    const sorted = records.map((r) => r.date).sort().reverse();
    const latest = records.find((r) => r.date === sorted[0]);
    return latest?.odometer ?? null;
  };
  const nameAsc = (a: Repair, b: Repair) => a.name.localeCompare(b.name, "fa");
  const arr = [...repairs];
  switch (state.sortMode) {
    case "healthBest":
    case "serviceDateNewest":
      return arr.sort((a, b) => {
        const dA = lastDate(a);
        const dB = lastDate(b);
        if (dA === null && dB === null) return nameAsc(a, b);
        if (dA === null) return 1;
        if (dB === null) return -1;
        return dA > dB ? -1 : dA < dB ? 1 : nameAsc(a, b);
      });
    case "healthWorst":
    case "serviceDateOldest":
      return arr.sort((a, b) => {
        const dA = lastDate(a);
        const dB = lastDate(b);
        if (dA === null && dB === null) return nameAsc(a, b);
        if (dA === null) return 1;
        if (dB === null) return -1;
        return dA < dB ? -1 : dA > dB ? 1 : nameAsc(a, b);
      });
    case "dueDateNearest":
      return arr.sort((a, b) => {
        const dA = lastDate(a);
        const dB = lastDate(b);
        if (dA === null && dB === null) return nameAsc(a, b);
        if (dA === null) return 1;
        if (dB === null) return -1;
        return dA < dB ? -1 : dA > dB ? 1 : nameAsc(a, b);
      });
    case "dueDateFarthest":
      return arr.sort((a, b) => {
        const dA = lastDate(a);
        const dB = lastDate(b);
        if (dA === null && dB === null) return nameAsc(a, b);
        if (dA === null) return 1;
        if (dB === null) return -1;
        return dA > dB ? -1 : dA < dB ? 1 : nameAsc(a, b);
      });
    case "remainingKmLeast":
      return arr.sort((a, b) => {
        const kA = lastOdo(a) ?? Infinity;
        const kB = lastOdo(b) ?? Infinity;
        return kA !== kB ? kA - kB : nameAsc(a, b);
      });
    case "remainingKmMost":
      return arr.sort((a, b) => {
        const kA = lastOdo(a) ?? -Infinity;
        const kB = lastOdo(b) ?? -Infinity;
        return kA !== kB ? kB - kA : nameAsc(a, b);
      });
  }
}

function listFabBarHtml(): string {
  const dataset = store.get();
  const disabled = dataset.vehicles.length === 0;
  return `
    <div class="fab-bar fab-bar--page">
      <button type="button" class="btn btn--filled js-add-repair" ${disabled ? "disabled" : ""}>
        <span data-icon="plus"></span> ثبت تعمیر جدید
      </button>
    </div>
  `;
}

function detailFabBarHtml(repairId: string): string {
  const dataset = store.get();
  const repair = dataset.repairs.find((r) => r.id === repairId);
  if (!repair) return "";
  const open = state.detailMenuOpen;
  return `
    <div class="fab-bar fab-bar--detail">
      <div class="fab-menu fab-menu--up${open ? " fab-menu--open" : ""}">
        ${repairDetailOperationsMenuHtml(repairId, open)}
      </div>
    </div>
  `;
}

function repairDetailOperationsMenuHtml(repairId: string, open: boolean): string {
  return `
    <div class="card-menu__backdrop js-detail-menu-close"></div>
    <div class="fab-menu__actions" role="menu" aria-label="عملیات">
      <button type="button" class="card-menu__item card-menu__item--danger fab-menu__action js-arm-delete-repair" role="menuitem" data-repair-id="${escHtml(repairId)}" style="--fab-stagger: 2">
        <span data-icon="trash-2" aria-hidden="true"></span> حذف
      </button>
      <button type="button" class="card-menu__item fab-menu__action js-edit-repair" role="menuitem" data-repair-id="${escHtml(repairId)}" style="--fab-stagger: 1">
        <span data-icon="pencil" aria-hidden="true"></span> ویرایش
      </button>
      <button type="button" class="card-menu__item fab-menu__action js-add-repair-record" role="menuitem" data-repair-id="${escHtml(repairId)}" style="--fab-stagger: 0">
        <span data-icon="refresh-cw" aria-hidden="true"></span> ثبت تعمیر
      </button>
    </div>
    <button type="button" class="btn btn--filled fab-menu__toggle js-detail-menu-toggle" aria-haspopup="menu" aria-expanded="${open}" aria-label="عملیات">
      <span class="fab-menu__toggle-icon" aria-hidden="true">
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--open" data-icon="x"></span>
        <span class="fab-menu__toggle-ico fab-menu__toggle-ico--closed" data-icon="settings-2"></span>
      </span>
      عملیات
    </button>
  `;
}

function repairCardHtml(repair: Repair): string {
  const dataset = store.get();
  const records = dataset.repairHistory.filter((r) => r.repairId === repair.id).sort((a, b) => (b.date > a.date ? 1 : -1));
  const last = records[0] ?? null;
  const notRecorded = t("maintenance.detail.notRecorded");
  const dateValue = last ? escHtml(formatDate(last.date)) : notRecorded;
  const kmValue = last && last.odometer != null ? `${faNum(last.odometer)} ${t("common.kmUnit")}` : notRecorded;
  return `
    <article class="card service-card">
      <a class="service-card__link" href="${repairDetailHash(repair.id)}">
        <div class="service-card__head">
          ${iconSpan(resolveRepairIcon(repair), "service-card__icon")}
          <div class="service-card__info">
            <div class="service-card__name">${escHtml(repair.name)}</div>
          </div>
        </div>
        <div class="service-card__body">
          <div class="service-card__detail">
            <div class="metric service-card__last">
              <span data-icon="calendar"></span>
              ${dateValue}
            </div>
            <div class="metric service-card__last">
              <span data-icon="gauge"></span>
              ${kmValue}
            </div>
          </div>
        </div>
      </a>
    </article>
  `;
}

function noVehicleHtml(): string {
  return `<section class="card services-empty"><span class="services-empty__icon" data-icon="car-front"></span><p class="services-empty__text">برای ثبت تعمیر، ابتدا یک خودرو اضافه کنید.</p><a class="btn btn--filled" href="#/vehicle">رفتن به خودروها</a></section>`;
}
function emptyHtml(): string {
  return `<section class="card services-empty"><span class="services-empty__icon" data-icon="wrench"></span><p class="services-empty__text">هنوز تعمیری برای این خودرو ثبت نشده است.</p></section>`;
}

function repairDetailPageHtml(repairId: string): string {
  const dataset = store.get();
  const repair = dataset.repairs.find((r) => r.id === repairId);
  const back = repair?.vehicleId ? `#/repairs?vehicle=${encodeURIComponent(repair.vehicleId)}` : "#/repairs";
  if (!repair) {
    return `<a class="btn btn--text detail-back" href="#/repairs">بازگشت</a><section class="card"><p class="empty-note">تعمیر یافت نشد.</p></section>`;
  }
  const records = dataset.repairHistory.filter((r) => r.repairId === repairId).sort((a, b) => (b.date > a.date ? 1 : -1));
  const open = state.detailMenuOpen;
  const backLink = `<a class="btn btn--text detail-back" href="${back}"><span data-icon="arrow-right" aria-hidden="true"></span><span>بازگشت به تعمیرات</span></a>`;
  return `
    <div class="detail-topbar">
      ${backLink}
      <div class="fab-menu fab-menu--topbar${open ? " fab-menu--open" : ""}">
        ${repairDetailOperationsMenuHtml(repair.id, open)}
      </div>
    </div>
    <section class="card service-detail-card">
      <div class="service-detail-card__sections">
        <section class="service-detail-card__header">
          <div class="service-detail-card__header-row">
            <div class="service-info">
              ${iconSpan(resolveRepairIcon(repair), "service-info__icon")}
              <div class="service-info__main">
                <div class="service-info__name">${escHtml(repair.name)}</div>
              </div>
            </div>
          </div>
        </section>
        ${records.length === 0 ? `<p class="empty-note">سابقه‌ای ثبت نشده است.</p>` : `<div class="repair-records">${records.map((r) => recordRowHtml(r)).join("")}</div>`}
      </div>
    </section>
  `;
}

function recordRowHtml(record: RepairRecord): string {
  const currency = currencyLabel(store.get().settings.currency);
  return `
    <div class="repair-record-row">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:center;flex:1;">
          <span class="repair-record-row__date">${escHtml(formatDate(record.date))}</span>
          <span>${record.odometer != null ? faNum(record.odometer) + " کیلومتر" : "—"}</span>
          <span>${record.cost != null ? faNum(record.cost) + " " + currency : "—"}</span>
          <span>${record.notes ? escHtml(record.notes) : "—"}</span>
        </div>
        <div class="item-list__actions">
          <button type="button" class="btn btn--text js-edit-repair-record" data-record-id="${escHtml(record.id)}" aria-label="ویرایش"><span data-icon="pencil" aria-hidden="true"></span></button>
          <button type="button" class="btn btn--text js-delete-repair-record" data-record-id="${escHtml(record.id)}" aria-label="حذف"><span data-icon="trash-2" aria-hidden="true"></span></button>
        </div>
      </div>
    </div>
  `;
}

// --- modals ---

function typePickerModalHtml(): string {
  const typeCards = REPAIR_CATALOG.map((entry) => {
    const nameFa = t(`catalog.${entry.id}` as any);
    return `<button type="button" class="type-card js-pick-type js-type-card" data-catalog-id="${escHtml(entry.id)}" data-search="${escHtml(normalizeTypeSearch(`${nameFa}`))}">
      <span class="type-card__icon" data-icon="${entry.icon}"></span>
      <span class="type-card__name">${escHtml(nameFa)}</span>
    </button>`;
  }).join("");
  return `
    <div class="modal-overlay">
      <div class="modal modal--wide modal--type-picker" role="dialog" aria-modal="true">
        <div class="form__title">انتخاب نوع تعمیر</div>
        <div class="type-grid">
          ${typeCards}
          <button type="button" class="type-card type-card--custom js-pick-type js-type-card" data-catalog-id="">
            <span class="type-card__icon" data-icon="custom"></span>
            <span class="type-card__name">دلخواه</span>
          </button>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-close-overlay">انصراف</button>
        </div>
      </div>
    </div>
  `;
}

function normalizeTypeSearch(text: string): string {
  return text.replace(/[\u200c-\u200f]/g, "").toLowerCase().replace(/\s+/g, "");
}

function repairFormModalHtml(): string {
  const form = state.form;
  if (!form) return "";
  const dataset = store.get();
  const editing = form.mode === "edit";
  const repair = editing ? dataset.repairs.find((r) => r.id === form.repairId) ?? null : null;
  const entry = !editing && form.catalogId ? catalogEntry(form.catalogId) : null;
  const prefillName = editing ? repair?.name ?? "" : (entry ? serviceName(entry.id) : "");
  const title = editing ? "ویرایش تعمیر" : "ثبت تعمیر جدید";
  const vehicleId = resolveSelectedVehicleId(dataset);
  const isCustom = form.mode === "edit" ? (repair?.catalogId == null) : form.catalogId == null;
  const showRecordFields = !editing;
  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <form id="repair-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <input type="hidden" name="vehicleId" value="${escHtml(vehicleId ?? "")}" />
          <div class="field">
            <label class="field__label" for="repair-name">عنوان تعمیر</label>
            <input class="field__input" id="repair-name" name="name" type="text" value="${escHtml(fieldValue("name", prefillName))}" placeholder="مثلاً رادیاتور" />
            <p class="field__error" id="repair-error-name" hidden></p>
          </div>

          ${isCustom ? `
          <div class="field">
            <div class="icon-mode-switch" role="radiogroup" aria-label="آیکون">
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
              <input class="field__input icon-selection-row__input" id="repair-emoji" name="repairEmoji" type="text"
                value="${escHtml(state.emoji)}" placeholder="ایموجی را وارد کنید" />
              `}
            </div>
            <p class="field__error js-emoji-error" ${isSingleEmoji(state.emoji) ? "hidden" : ""}>فقط یک ایموجی معتبر وارد کنید.</p>
          </div>` : ""}

          ${showRecordFields ? `
          <div class="field">
            <label class="field__label" for="repair-date">تاریخ انجام</label>
            ${dateFieldHtml({ fieldId: "repair-date", name: "date", value: fieldValue("date"), label: "تاریخ انجام" })}
            <p class="field__error" id="repair-error-date" hidden></p>
          </div>
          <div class="field">
            <label class="field__label" for="repair-odometer">کیلومتر خودرو</label>
            <div class="affix-field">
              <input class="field__input affix-field__input" id="repair-odometer" name="odometer" type="number" inputmode="numeric" min="0" value="${escHtml(fieldValue("odometer"))}" />
              <button type="button" class="affix-field__btn js-use-current-km" ${resolveSelectedVehicleId(store.get()) == null || (store.get().vehicles.find((v) => v.id === resolveSelectedVehicleId(store.get()))?.currentOdometer == null) ? "disabled" : ""} title="کیلومتر فعلی" aria-label="کیلومتر فعلی">
                <span data-icon="file-input" aria-hidden="true"></span>
              </button>
            </div>
            <p class="field__error" id="repair-error-odometer" hidden></p>
          </div>
          <div class="field">
            <label class="field__label" for="repair-cost">هزینه</label>
            <input class="field__input" id="repair-cost" name="cost" type="number" inputmode="decimal" min="0" step="any" value="${escHtml(fieldValue("cost"))}" />
            <p class="field__error" id="repair-error-cost" hidden></p>
          </div>
          <div class="field">
            <label class="field__label" for="repair-notes">توضیحات تعمیر</label>
            <textarea class="field__input" id="repair-notes" name="notes">${escHtml(fieldValue("notes"))}</textarea>
          </div>` : ""}
          <div class="form__actions">
            <button type="button" class="btn btn--text js-form-back">بازگشت</button>
            <button type="submit" class="btn btn--filled">${editing ? "ذخیره" : "ثبت"}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

const REPAIR_SERVICE_ICON_CHOICES: readonly string[] = [...new Set([...CUSTOM_ICON_CHOICES, ...CATALOG.map((e) => e.icon), ...REPAIR_CATALOG.map((e) => e.icon)])];

function iconPickerModalHtml(): string {
  const grid = REPAIR_SERVICE_ICON_CHOICES.map((icon) => `<button type="button" class="icon-choice js-form-icon-choice ${state.icon === icon ? "icon-choice--active" : ""}" data-form-icon="${icon}" aria-pressed="${state.icon === icon}"><span data-icon="${icon}"></span></button>`).join("");
  return `<div class="modal-overlay" data-overlay="icon-picker"><div class="modal modal--wide modal--scroll" role="dialog" aria-modal="true"><div class="form__title">انتخاب آیکون</div><div class="icon-picker icon-picker--grid">${grid}</div><div class="form__actions"><button type="button" class="btn btn--text js-close-icon-picker">انصراف</button></div></div></div>`;
}

function recordFormModalHtml(): string {
  const rf = state.recordForm;
  if (!rf) return "";
  const dataset = store.get();
  const record = rf.recordId ? dataset.repairHistory.find((r) => r.id === rf.recordId) ?? null : null;
  const title = rf.recordId ? "ویرایش تعمیر" : "ثبت تعمیر";
  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <form id="repair-record-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <div class="field">
            <label class="field__label" for="rr-date">تاریخ</label>
            ${dateFieldHtml({ fieldId: "rr-date", name: "date", value: fieldValue("date", record?.date ?? ""), label: "تاریخ" })}
          </div>
          <div class="field">
            <label class="field__label" for="rr-odometer">کیلومتر</label>
            <div class="affix-field">
              <input class="field__input affix-field__input" id="rr-odometer" name="odometer" type="number" inputmode="numeric" min="0" value="${escHtml(fieldValue("odometer", record?.odometer != null ? String(record.odometer) : ""))}" />
              <button type="button" class="affix-field__btn js-use-current-km" data-repair-id="${escHtml(rf.repairId)}" title="کیلومتر فعلی" aria-label="کیلومتر فعلی" ${(() => { const repair = dataset.repairs.find((r) => r.id === rf.repairId); const v = repair ? dataset.vehicles.find((vv) => vv.id === repair.vehicleId) : null; return v?.currentOdometer == null ? "disabled" : ""; })()}>
                <span data-icon="file-input" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="rr-cost">هزینه</label>
            <input class="field__input" id="rr-cost" name="cost" type="number" inputmode="decimal" min="0" value="${escHtml(fieldValue("cost", record?.cost != null ? String(record.cost) : ""))}" />
          </div>
          <div class="field">
            <label class="field__label" for="rr-notes">توضیحات</label>
            <textarea class="field__input" id="rr-notes" name="notes">${escHtml(fieldValue("notes", record?.notes ?? ""))}</textarea>
          </div>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-record-form-cancel">انصراف</button>
            <button type="submit" class="btn btn--filled">ذخیره</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function recordDeleteConfirmModalHtml(): string {
  const id = state.recordDeleteConfirm?.recordId;
  return `<div class="modal-overlay"><div class="modal" role="dialog" aria-modal="true"><p>این سابقه حذف شود؟</p><div class="form__actions"><button type="button" class="btn btn--text js-record-delete-cancel">انصراف</button><button type="button" class="btn btn--filled btn--danger js-record-delete-confirm" data-record-id="${escHtml(id ?? "")}">حذف</button></div></div></div>`;
}

function deleteConfirmModalHtml(): string {
  const id = state.deleteConfirmId;
  return `<div class="modal-overlay"><div class="modal" role="dialog" aria-modal="true"><p>این تعمیر و همه سوابق آن حذف شود؟</p><div class="form__actions"><button type="button" class="btn btn--text js-delete-cancel">انصراف</button><button type="button" class="btn btn--filled btn--danger js-delete-confirm" data-repair-id="${escHtml(id ?? "")}">حذف</button></div></div></div>`;
}

// --- bind ---

function repairsVehicleIdFromHash(hash: string): string | null {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const [path, query] = cleaned.split("?");
  if (path !== "/repairs") return null;
  const id = query != null ? new URLSearchParams(query).get("vehicle") : null;
  return id ? decodeURIComponent(id) : null;
}

function registerGlobalKeys(): void {}

function bind(container: HTMLElement): void {
  // vehicle menu
  container.querySelector(".js-vehicle-menu-toggle")?.addEventListener("click", () => {
    state.vehicleMenuOpen = !state.vehicleMenuOpen;
    rerender();
  });
  container.querySelector(".js-vehicle-menu-close")?.addEventListener("click", () => {
    state.vehicleMenuOpen = false;
    rerender();
  });
  container.querySelectorAll<HTMLButtonElement>(".js-vehicle-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.vehicleId ?? null;
      state.selectedVehicleId = id;
      if (id) store.update((draft) => { draft.settings.defaultVehicleId = id; });
      state.vehicleMenuOpen = false;
      rerender();
    });
  });

  // sort menu
  container.querySelector(".js-sort-menu-toggle")?.addEventListener("click", () => {
    state.sortMenuOpen = !state.sortMenuOpen;
    rerender();
  });
  container.querySelector(".js-sort-menu-close")?.addEventListener("click", () => {
    state.sortMenuOpen = false;
    rerender();
  });
  container.querySelectorAll<HTMLButtonElement>(".js-sort-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = (btn.dataset.sort as SortMode) ?? state.sortMode;
      state.sortMode = mode;
      writeSortPreference(REPAIR_SORT_KEY, mode);
      state.sortMenuOpen = false;
      rerender();
    });
  });

  const searchInput = container.querySelector<HTMLInputElement>(".js-search-input");
  searchInput?.addEventListener("input", (event) => {
    const value = (event.target as HTMLInputElement).value;
    state.searchQuery = value;
    const cursor = searchInput.selectionStart;
    rerender();
    const next = container.querySelector<HTMLInputElement>(".js-search-input");
    next?.focus();
    if (cursor != null) next?.setSelectionRange(cursor, cursor);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-search-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.searchOpen = !state.searchOpen;
      rerender();
      if (state.searchOpen) {
        const next = container.querySelector<HTMLInputElement>(".js-search-input");
        next?.focus();
      }
    });
  });

  // detail operations menu
  container.querySelector(".js-detail-menu-toggle")?.addEventListener("click", () => {
    state.detailMenuOpen = !state.detailMenuOpen;
    rerender();
  });
  container.querySelector(".js-detail-menu-close")?.addEventListener("click", () => {
    state.detailMenuOpen = false;
    rerender();
  });

  // use current km
  container.querySelectorAll<HTMLButtonElement>(".js-use-current-km").forEach((button) => {
    button.addEventListener("click", () => {
      const rid = button.dataset.repairId;
      let vehicleId: string | null = null;
      if (rid) {
        const repair = store.get().repairs.find((r) => r.id === rid);
        vehicleId = repair?.vehicleId ?? null;
      } else {
        vehicleId = resolveSelectedVehicleId(store.get());
      }
      const km = vehicleId ? (store.get().vehicles.find((v) => v.id === vehicleId)?.currentOdometer ?? null) : null;
      if (km == null) return;
      const input =
        container.querySelector<HTMLInputElement>("#repair-odometer") ??
        container.querySelector<HTMLInputElement>("#rr-odometer");
      if (!input) return;
      input.value = String(km);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });

  // add repair
  container.querySelectorAll(".js-add-repair").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.form = { mode: "add", catalogId: null };
      state.pickerOpen = true;
      state.formValues = {};
      state.icon = "cogwheel";
      state.iconMode = "icon";
      state.emoji = "";
      rerender();
    });
  });

  // type picker
  container.querySelectorAll<HTMLButtonElement>(".js-pick-type").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cid = btn.dataset.catalogId ?? "";
      state.pickerOpen = false;
      state.form = { mode: "add", catalogId: cid === "" ? null : cid };
      if (cid) {
        const entry = catalogEntry(cid);
        state.icon = entry?.icon ?? "cogwheel";
        state.iconMode = "icon";
        state.emoji = "";
      } else {
        state.icon = "cogwheel";
        state.iconMode = "icon";
        state.emoji = "";
      }
      state.formValues = {};
      rerender();
    });
  });
  container.querySelector(".js-close-overlay")?.addEventListener("click", () => {
    state.pickerOpen = false;
    state.form = null;
    rerender();
  });

  // close icon picker
  container.querySelector(".js-close-icon-picker")?.addEventListener("click", () => {
    state.iconPickerOpen = false;
    rerender();
  });
  container.querySelectorAll<HTMLButtonElement>(".js-icon-mode").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.iconMode = btn.dataset.mode === "emoji" ? "emoji" : "icon";
      rerender();
    });
  });
  const emojiInput = container.querySelector<HTMLInputElement>("#repair-emoji");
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
  container.querySelectorAll<HTMLButtonElement>(".js-form-icon-choice").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.icon = btn.dataset.formIcon ?? state.icon;
      state.iconPickerOpen = false;
      rerender();
    });
  });
  container.querySelector(".js-icon-toggle")?.addEventListener("click", () => {
    state.iconPickerOpen = true;
    rerender();
  });

  // form back
  container.querySelector(".js-form-back")?.addEventListener("click", () => {
    state.form = null;
    rerender();
  });

  // repair form submit
  const repairForm = container.querySelector<HTMLFormElement>("#repair-form");
  repairForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(repairForm);
    const name = String(fd.get("name") ?? "").trim();
    const vehicleId = String(fd.get("vehicleId") ?? "") || null;
    const dataset = store.get();
    const form = state.form;
    if (!form) return;

    if (form.mode === "edit") {
      if (!name) return;
      const repair = dataset.repairs.find((r) => r.id === form.repairId);
      if (repair) {
        const catalogId = repair.catalogId;
        let chosenIcon = state.icon;
        if (catalogId == null && state.iconMode === "emoji") {
          const emojiValue = state.emoji.trim();
          if (emojiValue !== "" && !isSingleEmoji(emojiValue)) {
            const error = container.querySelector<HTMLElement>(".js-emoji-error");
            if (error) { error.hidden = false; error.textContent = "فقط یک ایموجی معتبر وارد کنید."; }
            const input = container.querySelector<HTMLInputElement>("#repair-emoji");
            if (input) { input.classList.add("field__input--error"); input.focus(); }
            return;
          }
          chosenIcon = emojiValue === "" ? "wrench" : emojiValue;
        }
        const icon = catalogId ? (catalogEntry(catalogId)?.icon ?? state.icon) : chosenIcon;
        store.update((draft) => {
          const r = draft.repairs.find((x) => x.id === form.repairId);
          if (r) {
            r.name = name;
            r.icon = icon;
            r.updatedAt = new Date().toISOString();
          }
        });
      }
      state.form = null;
      state.formValues = {};
      rerender();
      return;
    }

    // Add mode validation
    if (!name) {
      const el = container.querySelector<HTMLElement>("#repair-error-name");
      if (el) { el.textContent = "عنوان تعمیر را وارد کنید."; el.hidden = false; }
      return;
    }
    const date = String(fd.get("date") ?? "").trim();
    const odometerRaw = String(fd.get("odometer") ?? "").trim();
    const odometer = odometerRaw === "" ? null : Number(toLatinDigits(odometerRaw));
    const costRaw = String(fd.get("cost") ?? "").trim();
    const cost = costRaw === "" ? null : Number(toLatinDigits(costRaw));
    const notes = String(fd.get("notes") ?? "").trim();

    const today = new Date().toISOString().slice(0, 10);
    const errors = date === ""
      ? []
      : validateServiceRecordEntry({ date, odometer, cost }, { today });
    if (errors.length > 0) {
      const map: Record<string, string> = {
        missingDate: "repair-error-date",
        invalidDate: "repair-error-date",
        futureDate: "repair-error-date",
        invalidOdometer: "repair-error-odometer",
        invalidCost: "repair-error-cost",
      };
      // show first? show all by mapping
      for (const err of errors) {
        const id = map[err];
        const el = id ? container.querySelector<HTMLElement>(`#${id}`) : null;
        if (el) {
          el.textContent = err === "missingDate" ? "تاریخ را وارد کنید." : err === "invalidDate" ? "تاریخ معتبر نیست." : err === "futureDate" ? "تاریخ نمی‌تواند در آینده باشد." : err === "invalidOdometer" ? "کیلومتر باید عددی صحیح و غیرمنفی باشد." : "هزینه معتبر نیست.";
          el.hidden = false;
        }
      }
      return;
    }

    const catalogId = form.catalogId;
    let chosenIcon = state.icon;
    if (catalogId == null && state.iconMode === "emoji") {
      const emojiValue = state.emoji.trim();
      if (emojiValue !== "" && !isSingleEmoji(emojiValue)) {
        const error = container.querySelector<HTMLElement>(".js-emoji-error");
        if (error) { error.hidden = false; error.textContent = "فقط یک ایموجی معتبر وارد کنید."; }
        const input = container.querySelector<HTMLInputElement>("#repair-emoji");
        if (input) { input.classList.add("field__input--error"); input.focus(); }
        return;
      }
      chosenIcon = emojiValue === "" ? "wrench" : emojiValue;
    }
    const icon = catalogId ? (catalogEntry(catalogId)?.icon ?? state.icon) : chosenIcon;
    const now = new Date().toISOString();
    const newRepairId = createId();
    closeModals();
    store.update((draftData) => {
      draftData.repairs.push({
        id: newRepairId,
        vehicleId,
        catalogId,
        name,
        icon,
        active: true,
        createdAt: now,
        updatedAt: now,
      });
      if (date !== "") {
        draftData.repairHistory.push({
          id: createId(),
          repairId: newRepairId,
          vehicleId,
          date,
          odometer,
          cost,
          notes,
          createdAt: now,
        });
      }
    });
    state.form = null;
    state.formValues = {};
    rerender();
  });
  repairForm?.addEventListener("input", captureFormValue);

  // delete repair
  container.querySelectorAll(".js-delete-confirm").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = (btn as HTMLElement).dataset.repairId;
      if (!id) return;
      store.update((draft) => {
        draft.repairs = draft.repairs.filter((r) => r.id !== id);
        draft.repairHistory = draft.repairHistory.filter((r) => r.repairId !== id);
      });
      state.deleteConfirmId = null;
      rerender();
    });
  });
  container.querySelector(".js-delete-cancel")?.addEventListener("click", () => {
    state.deleteConfirmId = null;
    rerender();
  });
  // arm delete via? We'll add delete buttons in detail page
  container.querySelectorAll<HTMLButtonElement>(".js-arm-delete-repair").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.deleteConfirmId = btn.dataset.repairId ?? null;
      rerender();
    });
  });

  // edit repair
  container.querySelectorAll<HTMLButtonElement>(".js-edit-repair").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rid = btn.dataset.repairId;
      if (!rid) return;
      const repair = store.get().repairs.find((r) => r.id === rid);
      if (!repair) return;
      state.form = { mode: "edit", repairId: rid };
      const resolvedIcon = resolveRepairIcon(repair);
      if (ICON_ASSETS[resolvedIcon]) {
        state.iconMode = "icon";
        state.icon = resolvedIcon;
        state.emoji = "";
      } else {
        state.iconMode = "emoji";
        state.emoji = resolvedIcon;
        state.icon = "wrench";
      }
      state.formValues = { name: repair.name };
      rerender();
    });
  });

  // add repair record
  container.querySelectorAll<HTMLButtonElement>(".js-add-repair-record").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rid = btn.dataset.repairId;
      if (!rid) return;
      state.recordForm = { recordId: null, repairId: rid };
      state.formValues = {};
      rerender();
    });
  });

  // edit record
  container.querySelectorAll<HTMLButtonElement>(".js-edit-repair-record").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rid = btn.dataset.recordId;
      if (!rid) return;
      const record = store.get().repairHistory.find((r) => r.id === rid);
      if (!record) return;
      state.recordForm = { recordId: rid, repairId: record.repairId };
      state.formValues = {};
      rerender();
    });
  });

  // delete record
  container.querySelectorAll<HTMLButtonElement>(".js-delete-repair-record").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rid = btn.dataset.recordId;
      if (!rid) return;
      state.recordDeleteConfirm = { recordId: rid };
      rerender();
    });
  });
  container.querySelector(".js-record-delete-cancel")?.addEventListener("click", () => {
    state.recordDeleteConfirm = null;
    rerender();
  });
  container.querySelector(".js-record-delete-confirm")?.addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).dataset.recordId;
    if (!id) return;
    store.update((draft) => {
      draft.repairHistory = draft.repairHistory.filter((r) => r.id !== id);
    });
    state.recordDeleteConfirm = null;
    rerender();
  });

  // record form cancel
  container.querySelector(".js-record-form-cancel")?.addEventListener("click", () => {
    state.recordForm = null;
    rerender();
  });

  // record form submit
  const recordForm = container.querySelector<HTMLFormElement>("#repair-record-form");
  recordForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(recordForm);
    const rf = state.recordForm;
    if (!rf) return;
    const date = String(fd.get("date") ?? "").trim();
    if (!date) return;
    const odometerRaw = String(fd.get("odometer") ?? "").trim();
    const costRaw = String(fd.get("cost") ?? "").trim();
    const odometer = odometerRaw === "" ? null : Number(odometerRaw);
    const cost = costRaw === "" ? null : Number(costRaw);
    const notes = String(fd.get("notes") ?? "").trim();
    const vehicleId = store.get().repairs.find((r) => r.id === rf.repairId)?.vehicleId ?? null;
    if (rf.recordId) {
      store.update((draft) => {
        const rec = draft.repairHistory.find((r) => r.id === rf.recordId);
        if (rec) {
          rec.date = date;
          rec.odometer = odometer;
          rec.cost = cost;
          rec.notes = notes;
        }
      });
    } else {
      const newRec: RepairRecord = {
        id: createId(),
        repairId: rf.repairId,
        vehicleId,
        date,
        odometer,
        cost,
        notes,
        createdAt: new Date().toISOString(),
      };
      store.update((draft) => {
        draft.repairHistory.push(newRec);
      });
    }
    state.recordForm = null;
    state.formValues = {};
    rerender();
  });
  recordForm?.addEventListener("input", captureFormValue);
}

function rerender(): void {
  if (!activeContainer) return;
  activeContainer.innerHTML = repairsViewHtml();
  bind(activeContainer);
  applyIcons();
  bindFloatingFields(activeContainer);
  bindDateFields(activeContainer);
  alignFabBar();
}
