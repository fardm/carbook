import { t } from "../i18n";
import { parseIso } from "../domain/calendar";
import { store } from "../state/store";
import { escHtml } from "../ui/escape";
import { applyIcons } from "../ui/icons";
import { bindFloatingFields } from "../ui/floating-field";
import { alignFabBar } from "../ui/fab";
import { faNum, formatDate } from "../ui/format";
import { currencyLabel } from "../ui/currency";
import { bindDateFields, dateFieldHtml } from "../ui/date-field";
import { extractExpenses, expenseTypeLabel, type Expense, type ExpenseType } from "../domain/expenses";
import { CHART_RANGES, type ChartRange } from "../domain/expense-charts";
import { bindExpenseCharts, categoryPanelHtml, trendPanelHtml } from "./expense-charts";
import type { ExpenseCategory } from "../domain/types";
import { createId } from "../domain/ids";
import { toLatinDigits } from "../ui/format";
import { readSortPreference, writeSortPreference } from "../ui/sort-preference";
import { matchesTitle } from "../ui/text-search";
import { maintenanceDetailHash, repairDetailHash, tireDetailHash } from "../ui/router";

type TypeFilter = "all" | "service" | "repair" | "tire" | "other";
type RangeMode = "all" | "1m" | "3m" | "1y" | "custom";
type ExpenseTab = "table" | "trend" | "category";
type SortColumn = "title" | "type" | "category" | "date" | "amount";
type SortDirection = "asc" | "desc";
type SortState =
  | { kind: "column"; column: SortColumn; direction: SortDirection }
  | null;

interface ExpensesViewState {
  selectedVehicleId: string | null;
  vehicleMenuOpen: boolean;
  activeTab: ExpenseTab;
  trendRange: ChartRange;
  categoryRange: ChartRange;
  trendSelectedStart: string | null;
  categorySelectedType: ExpenseType | null;
  typeFilter: TypeFilter;
  typeMenuOpen: boolean;
  sortState: SortState;
  rangeMode: RangeMode;
  rangeMenuOpen: boolean;
  customStart: string;
  customEnd: string;
  customOpen: boolean;
  searchQuery: string;
  searchOpen: boolean;
  expenseForm: { mode: "add" } | { mode: "edit"; id: string } | null;
  expenseFormValues: Record<string, string>;
  expenseDeleteConfirm: string | null;
  categoryForm: { mode: "add" } | { mode: "edit"; id: string } | null;
  categoryFormValues: Record<string, string>;
  categoryFilter: string;
  categoryMenuOpen: boolean;
}

const TYPE_FILTERS: readonly TypeFilter[] = ["all", "service", "repair", "tire", "other"];
const RANGE_MODES: readonly RangeMode[] = ["all", "1m", "3m", "1y", "custom"];
const EXPENSE_TABS: readonly ExpenseTab[] = ["table", "trend", "category"];
const TAB_KEY = "carbook:expenses:activeTab";
const TREND_RANGE_KEY = "carbook:expenses:trendRange";
const CATEGORY_RANGE_KEY = "carbook:expenses:categoryRange";
const SORT_COLUMNS: readonly SortColumn[] = ["title", "type", "category", "date", "amount"];

const TYPE_KEY = "carbook:expenses:typeFilter";
const OTHER_EXPENSE_KEYS = ["expenses", "otherExpenses", "expenseHistory", "otherExpenseHistory", "customExpenses", "manualExpenses"] as const;

function categoryNameForExpense(expenseId: string): string {
  const rec = store.get().expenses.find((e) => e.id === expenseId);
  if (!rec?.categoryId) return "بدون دسته‌بندی";
  return store.get().expenseCategories.find((c) => c.id === rec.categoryId)?.name ?? "بدون دسته‌بندی";
}

function findOtherExpense(id: string): { title: string; amount: number; notes?: string; description?: string } | null {
  const dataset = store.get() as unknown as Record<string, unknown>;
  for (const key of OTHER_EXPENSE_KEYS) {
    const list = dataset[key];
    if (!Array.isArray(list)) continue;
    const rec = list.find((x: any) => x?.id === id);
    if (rec) return rec;
  }
  return null;
}
const SORT_STATE_KEY = "carbook:expenses:sortState";
const RANGE_KEY = "carbook:expenses:rangeMode";
const CUSTOM_START_KEY = "carbook:expenses:customStart";
const CUSTOM_END_KEY = "carbook:expenses:customEnd";

const state: ExpensesViewState = {
  selectedVehicleId: null,
  vehicleMenuOpen: false,
  activeTab: readSortPreference(TAB_KEY, EXPENSE_TABS, "table") as ExpenseTab,
  trendRange: readSortPreference(TREND_RANGE_KEY, CHART_RANGES, "1y") as ChartRange,
  categoryRange: readSortPreference(CATEGORY_RANGE_KEY, CHART_RANGES, "1y") as ChartRange,
  trendSelectedStart: null,
  categorySelectedType: null,
  typeFilter: readSortPreference(TYPE_KEY, TYPE_FILTERS, "all") as TypeFilter,
  typeMenuOpen: false,
  sortState: readSortState(),
  rangeMode: readSortPreference(RANGE_KEY, RANGE_MODES, "1m") as RangeMode,
  rangeMenuOpen: false,
  customStart: safeStorageGet(CUSTOM_START_KEY),
  customEnd: safeStorageGet(CUSTOM_END_KEY),
  customOpen: false,
  searchQuery: "",
  searchOpen: false,
  expenseForm: null,
  expenseFormValues: {},
  expenseDeleteConfirm: null,
  categoryForm: null,
  categoryFormValues: {},
  categoryFilter: "all",
  categoryMenuOpen: false,
};

function safeStorageGet(key: string): string {
  try {
    return globalThis.localStorage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function readSortState(): SortState {
  const raw = safeStorageGet(SORT_STATE_KEY);
  if (!raw) return null;
  const parts = raw.split(":");
  if (parts.length !== 3 || parts[0] !== "col") return null;
  const column = parts[1] as SortColumn;
  const direction = parts[2] as SortDirection;
  if (!SORT_COLUMNS.includes(column)) return null;
  if (direction !== "asc" && direction !== "desc") return null;
  return { kind: "column", column, direction };
}

function writeSortState(value: SortState): void {
  if (!value) {
    safeStorageSet(SORT_STATE_KEY, "");
    return;
  }
  safeStorageSet(SORT_STATE_KEY, `col:${value.column}:${value.direction}`);
}

export function ensureDefaultExpenseCategories(): void {
  // Guests have a read-only dataset: never attempt a write during render.
  if (!store.canWrite()) return;
  const dataset = store.get();
  if (dataset.expenseCategories.length > 0) return;
  const now = new Date().toISOString();
  store.update((draft) => {
    draft.expenseCategories = [
      { id: createId(), name: "لوازم یدکی", isDefault: true, createdAt: now, updatedAt: now },
      { id: createId(), name: "لوازم جانبی", isDefault: true, createdAt: now, updatedAt: now },
      { id: createId(), name: "نظافت", isDefault: true, createdAt: now, updatedAt: now },
    ];
  });
}

export function renderExpenses(container: HTMLElement): () => void {
  ensureDefaultExpenseCategories();
  closeModals();
  state.vehicleMenuOpen = false;
  state.typeMenuOpen = false;
  state.rangeMenuOpen = false;
  state.customOpen = false;
  const draw = (): void => {
    activeContainer = container;
    container.innerHTML = expensesViewHtml();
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

function expensesViewHtml(): string {
  const dataset = store.get();
  const vehicleId = resolveSelectedVehicleId(dataset);
  state.selectedVehicleId = vehicleId;
  const allExpenses = vehicleId ? extractExpenses(dataset, vehicleId) : [];
  const currency = currencyLabel(dataset.settings.currency);
  let body: string;
  if (dataset.vehicles.length === 0 || !vehicleId) {
    body = noVehicleHtml();
  } else if (state.activeTab === "trend") {
    body = trendPanelHtml(allExpenses, state.trendRange, state.trendSelectedStart, currency);
  } else if (state.activeTab === "category") {
    body = categoryPanelHtml(allExpenses, state.categoryRange, state.categorySelectedType, currency);
  } else {
    body = `
      <div class="services-toolbar-row">${expensesToolbarHtml(dataset)}</div>
      ${expensesBodyHtml(dataset, vehicleId, allExpenses)}
    `;
  }
  return `
    <div class="page-header expenses-header">
      <h1 class="view-title">${t("view.expenses.title")}</h1>
      ${vehicleMenuHtml(dataset, vehicleId)}
    </div>
    ${expensesTabsHtml()}
    <div class="expenses-panel ${state.activeTab === "table" ? "expenses-panel--fab" : ""}" role="tabpanel" id="expense-panel-${state.activeTab}" aria-labelledby="expense-tab-${state.activeTab}">
      ${body}
    </div>
    ${state.activeTab === "table" && vehicleId ? `<div class="fab-bar fab-bar--page"><button type="button" class="btn btn--filled js-add-expense" ${dataset.vehicles.length === 0 ? "disabled" : ""}><span data-icon="plus"></span> ثبت هزینه جدید</button></div>` : ""}
    ${state.customOpen ? customRangeModalHtml() : ""}
    ${state.expenseForm ? expenseModalHtml() : ""}
    ${state.categoryForm ? categoryModalHtml() : ""}
    ${state.expenseDeleteConfirm ? expenseDeleteConfirmModalHtml() : ""}
  `;
}

function expensesTabsHtml(): string {
  const tabs: Array<{ id: ExpenseTab; label: string; icon: string }> = [
    { id: "table", label: "جدول", icon: "table" },
    { id: "trend", label: "روند هزینه", icon: "chart-line" },
    { id: "category", label: "تفکیک هزینه", icon: "chart-pie" },
  ];
  return `<div class="tabs expenses-tabs" role="tablist" aria-label="بخش‌های هزینه‌ها">
    ${tabs
      .map((tab) => {
        const active = state.activeTab === tab.id;
        return `<button type="button" role="tab"
          class="tabs__tab expenses-tabs__tab js-expense-tab${active ? " is-active" : ""}"
          id="expense-tab-${tab.id}" data-tab="${tab.id}"
          aria-selected="${active}" aria-controls="expense-panel-${tab.id}"
          tabindex="${active ? "0" : "-1"}">
          <span class="expenses-tabs__icon" data-icon="${tab.icon}" aria-hidden="true"></span>
          <span>${tab.label}</span>
        </button>`;
      })
      .join("")}
  </div>`;
}

function setActiveTab(tab: ExpenseTab, focus = false): void {
  if (!EXPENSE_TABS.includes(tab)) return;
  if (state.activeTab === tab) {
    if (focus) activeContainer?.querySelector<HTMLElement>(`#expense-tab-${tab}`)?.focus();
    return;
  }
  state.activeTab = tab;
  writeSortPreference(TAB_KEY, tab);
  rerender();
  if (focus) activeContainer?.querySelector<HTMLElement>(`#expense-tab-${tab}`)?.focus();
}

function resolveSelectedVehicleId(dataset: ReturnType<typeof store.get>): string | null {
  if (state.selectedVehicleId && dataset.vehicles.some((v) => v.id === state.selectedVehicleId)) {
    return state.selectedVehicleId;
  }
  const defaultId = dataset.settings.defaultVehicleId;
  if (defaultId && dataset.vehicles.some((v) => v.id === defaultId)) return defaultId;
  return dataset.vehicles[0]?.id ?? null;
}

function expensesToolbarHtml(dataset: ReturnType<typeof store.get>): string {
  const noVehicles = dataset.vehicles.length === 0;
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
  const addButton = `<button type="button" class="btn btn--filled js-add-expense services-toolbar__add" ${noVehicles ? "disabled" : ""}><span data-icon="plus"></span> ثبت هزینه جدید</button>`;
  return `<div class="services-toolbar ${state.searchOpen ? "is-search-open" : ""}">
    <div class="services-toolbar__controls">
      ${typeFilterMenuHtml(noVehicles)}
      ${state.typeFilter === "other" ? categoryFilterMenuHtml(dataset, noVehicles) : ""}
      ${rangeMenuHtml(noVehicles)}
      ${searchToggle}
      ${searchField}
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      ${addButton}
    </div>
  </div>`;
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
        <span data-icon="car" aria-hidden="true"></span>
        <span class="vehicle-menu__label">${triggerLabel}</span>
        <span class="vehicle-menu__chevron" data-icon="chevron-right" aria-hidden="true"></span>
      </button>
      ${state.vehicleMenuOpen ? `<div class="card-menu__popover vehicle-menu__popover" role="menu">${items}</div>` : ""}
    </div>
  `;
}

function typeFilterMenuHtml(disabled = false): string {
  const labels: Record<TypeFilter, string> = { all: "همه هزینه‌ها", service: "سرویس", repair: "تعمیر", tire: "لاستیک", other: "سایر" };
  const icons: Partial<Record<TypeFilter, string>> = { service: "shield-check", repair: "wrench", tire: "tire", other: "shapes" };
  return `
    <div class="sort-menu${state.typeMenuOpen ? " sort-menu--open" : ""}">
      ${state.typeMenuOpen ? `<div class="card-menu__backdrop js-type-menu-close"></div>` : ""}
      <button type="button" class="btn btn--secondary sort-menu__trigger js-type-menu-toggle" aria-haspopup="true" aria-expanded="${state.typeMenuOpen}" ${disabled ? "disabled" : ""}>
        ${state.typeFilter === "all" ? "" : `<span data-icon="${icons[state.typeFilter]}" aria-hidden="true"></span>`}
        ${labels[state.typeFilter]}
      </button>
      ${state.typeMenuOpen
        ? `<div class="card-menu__popover sort-menu__popover" role="menu">
            ${TYPE_FILTERS.map((opt) => `
              <button type="button" class="card-menu__item js-type-option" data-type="${opt}" aria-pressed="${state.typeFilter === opt}">
                ${icons[opt] ? `<span data-icon="${icons[opt]}" aria-hidden="true"></span>` : ""}
                ${labels[opt]}
                ${state.typeFilter === opt ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>` : ""}
              </button>`).join("")}
          </div>`
        : ""}
    </div>
  `;
}

function categoryFilterMenuHtml(dataset: ReturnType<typeof store.get>, disabled = false): string {
  const categories = dataset.expenseCategories;
  const options = [
    `<option value="all" ${state.categoryFilter === "all" ? "selected" : ""}>همه دسته‌ها</option>`,
    `<option value="uncategorized" ${state.categoryFilter === "uncategorized" ? "selected" : ""}>بدون دسته‌بندی</option>`,
    ...categories.map((c) => `<option value="${escHtml(c.id)}" ${state.categoryFilter === c.id ? "selected" : ""}>${escHtml(c.name)}</option>`),
  ].join("");
  return `<select class="btn btn--secondary js-category-filter" ${disabled ? "disabled" : ""} style="min-width:140px;">${options}</select>`;
}

function rangeMenuHtml(disabled = false): string {
  const labels: Record<RangeMode, string> = {
    all: "همه تاریخ‌ها",
    "1m": "یک ماه اخیر",
    "3m": "سه ماه اخیر",
    "1y": "یک سال اخیر",
    custom: "بازه سفارشی",
  };
  return `
    <div class="sort-menu${state.rangeMenuOpen ? " sort-menu--open" : ""}">
      ${state.rangeMenuOpen ? `<div class="card-menu__backdrop js-range-menu-close"></div>` : ""}
      <button type="button" class="btn btn--secondary sort-menu__trigger js-range-menu-toggle" aria-haspopup="true" aria-expanded="${state.rangeMenuOpen}" ${disabled ? "disabled" : ""}>
        ${labels[state.rangeMode]}
      </button>
      ${state.rangeMenuOpen
        ? `<div class="card-menu__popover sort-menu__popover" role="menu">
            ${RANGE_MODES.map((opt) => `
              <button type="button" class="card-menu__item js-range-option" data-range="${opt}" aria-pressed="${state.rangeMode === opt}">
                ${labels[opt]}
                ${state.rangeMode === opt ? `<span class="card-menu__check" aria-hidden="true" data-icon="circle-check"></span>` : ""}
              </button>`).join("")}
          </div>`
        : ""}
    </div>
  `;
}

function expensesBodyHtml(dataset: ReturnType<typeof store.get>, vehicleId: string | null, all: Expense[]): string {
  if (!vehicleId) return noVehicleHtml();
  let filteredByType = state.typeFilter === "all" ? all : all.filter((e) => e.type === state.typeFilter);
  if (state.typeFilter === "other" && state.categoryFilter !== "all") {
    filteredByType = filteredByType.filter((e) => {
      const rec = dataset.expenses.find((x) => x.id === e.targetId);
      const cid = rec?.categoryId ?? null;
      if (state.categoryFilter === "uncategorized") return cid == null;
      return cid === state.categoryFilter;
    });
  }
  const ranged = filterByRange(filteredByType);
  const searched = state.searchQuery ? ranged.filter((e) => matchesTitle(e.title, state.searchQuery)) : ranged;
  const sorted = sortExpenses(searched);
  if (all.length === 0) return emptyHtml();
  if (sorted.length === 0) return `<p class="empty-note">موردی یافت نشد.</p>`;
  return tableHtml(sorted);
}

function filterByRange(items: Expense[]): Expense[] {
  const now = new Date();
  let start: string | null = null;
  let end: string | null = null;
  if (state.rangeMode === "1m") {
    const d = new Date(now);
    d.setMonth(d.getMonth() - 1);
    start = d.toISOString().slice(0, 10);
  } else if (state.rangeMode === "3m") {
    const d = new Date(now);
    d.setMonth(d.getMonth() - 3);
    start = d.toISOString().slice(0, 10);
  } else if (state.rangeMode === "1y") {
    const d = new Date(now);
    d.setFullYear(d.getFullYear() - 1);
    start = d.toISOString().slice(0, 10);
  } else if (state.rangeMode === "custom") {
    start = state.customStart || null;
    end = state.customEnd || null;
  }
  return items.filter((e) => {
    if (start && e.date < start) return false;
    if (end && e.date > end) return false;
    return true;
  });
}

function sortExpenses(items: Expense[]): Expense[] {
  const arr = [...items];
  const sort = state.sortState;
  if (!sort) {
    return arr.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));
  }
  const dir = sort.direction === "asc" ? 1 : -1;
  switch (sort.column) {
    case "title":
      return arr.sort((a, b) => dir * a.title.localeCompare(b.title, "fa"));
    case "type":
      return arr.sort((a, b) => dir * expenseTypeLabel(a.type).localeCompare(expenseTypeLabel(b.type), "fa"));
    case "category":
      return arr.sort((a, b) => {
        const catA = a.type === "other" ? categoryNameForExpense(a.targetId) : "";
        const catB = b.type === "other" ? categoryNameForExpense(b.targetId) : "";
        return dir * catA.localeCompare(catB, "fa");
      });
    case "date":
      return arr.sort((a, b) => dir * (a.date > b.date ? 1 : a.date < b.date ? -1 : 0));
    case "amount":
      return arr.sort((a, b) => dir * (a.amount - b.amount));
  }
}

function tableHtml(items: Expense[]): string {
  const currency = currencyLabel(store.get().settings.currency);
  const total = items.reduce((sum, e) => sum + e.amount, 0);
  const rows = items
    .map(
      (e) => `
      <tr>
        <td><button type="button" class="expenses-title-link js-expense-open" data-type="${e.type}" data-target-id="${escHtml(e.targetId)}">${escHtml(e.title)}</button></td>
        <td>${expenseTypeLabel(e.type)}</td>
        <td>${e.type === "other" ? escHtml(categoryNameForExpense(e.targetId)) : ""}</td>
        <td>${escHtml(formatDate(e.date))}</td>
        <td>${faNum(e.amount)} ${escHtml(currency)}</td>
      </tr>`,
    )
    .join("");
  const sort = state.sortState;
  const headerCell = (column: SortColumn, label: string): string => {
    const active = sort?.kind === "column" && sort.column === column;
    const dirClass = active ? (sort.direction === "asc" ? "expenses-sort--asc" : "expenses-sort--desc") : "";
    const icon = active ? `<span class="expenses-sort-icon ${dirClass}" data-icon="chevron-down" aria-hidden="true"></span>` : "";
    return `<th><button type="button" class="expenses-sort-header js-sort-header" data-column="${column}">${label}${icon}</button></th>`;
  };
  const typeHeader = headerCell("type", "نوع هزینه");
  return `
    <div class="expenses-table-wrap">
      <table class="expenses-table">
        <thead>
          <tr>
            ${headerCell("title", "عنوان هزینه")}
            ${typeHeader}
            ${headerCell("category", "دسته‌بندی")}
            ${headerCell("date", "تاریخ")}
            ${headerCell("amount", "مبلغ")}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr class="expenses-table__total">
            <td colspan="4">جمع کل</td>
            <td>${faNum(total)} ${escHtml(currency)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

function noVehicleHtml(): string {
  return `<section class="card services-empty"><span class="services-empty__icon" data-icon="car-front"></span><p class="services-empty__text">برای مشاهده هزینه‌ها، ابتدا یک خودرو اضافه کنید.</p><a class="btn btn--filled" href="#/vehicle">رفتن به خودروها</a></section>`;
}

function emptyHtml(): string {
  return `<section class="card services-empty"><span class="services-empty__icon" data-icon="banknote"></span><p class="services-empty__text">هنوز هزینه‌ای ثبت نشده است.</p></section>`;
}

function expenseModalHtml(): string {
  const form = state.expenseForm;
  if (!form) return "";
  const editing = form.mode === "edit";
  const title = editing ? "ویرایش هزینه" : "ثبت هزینه جدید";
  const submitLabel = editing ? "ثبت و بازگشت" : "ثبت";
  const titleVal = escHtml(state.expenseFormValues.title ?? "");
  const amountVal = escHtml(state.expenseFormValues.amount ?? "");
  const descVal = escHtml(state.expenseFormValues.description ?? "");
  const dateVal = state.expenseFormValues.date ?? new Date().toISOString().slice(0, 10);
  const categoryIdVal = state.expenseFormValues.categoryId ?? "";
  const actions = editing
    ? `
        <div class="form__actions" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;width:100%;gap:8px;">
          <button type="button" class="btn btn--danger-text js-expense-delete" aria-label="حذف"><span data-icon="trash-2"></span> حذف</button>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn--text js-expense-back">بازگشت</button>
            <button type="submit" class="btn btn--filled js-expense-save">ثبت</button>
          </div>
        </div>`
    : `
        <div class="form__actions">
          <button type="button" class="btn btn--text js-expense-cancel">لغو</button>
          <button type="submit" class="btn btn--filled">${submitLabel}</button>
        </div>`;
  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <form id="expense-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <div class="field">
            <label class="field__label" for="expense-title">عنوان</label>
            <input class="field__input" id="expense-title" name="title" type="text" value="${titleVal}" />
            <p class="field__error" id="expense-error-title" hidden></p>
          </div>
          <div class="field">
            <label class="field__label" for="expense-amount">مبلغ</label>
            <input class="field__input" id="expense-amount" name="amount" type="number" inputmode="decimal" min="0" step="any" value="${amountVal}" />
            <p class="field__error" id="expense-error-amount" hidden></p>
          </div>
          <div class="field">
            <label class="field__label" for="expense-description">توضیحات</label>
            <textarea class="field__input" id="expense-description" name="description">${descVal}</textarea>
          </div>
          <div class="field">
            <label class="field__label" for="expense-date">تاریخ هزینه</label>
            ${dateFieldHtml({ fieldId: "expense-date", name: "date", value: dateVal, label: "تاریخ هزینه" })}
            <p class="field__error" id="expense-error-date" hidden></p>
          </div>
          <div class="field">
            <label class="field__label" for="expense-category">دسته‌بندی</label>
            <select class="field__input" id="expense-category" name="categoryId">
              <option value="" ${categoryIdVal === "" ? "selected" : ""}>بدون دسته‌بندی</option>
              ${store.get().expenseCategories.map((c) => `<option value="${escHtml(c.id)}" ${categoryIdVal === c.id ? "selected" : ""}>${escHtml(c.name)}</option>`).join("")}
              <option value="__new__">ایجاد دسته‌بندی جدید</option>
            </select>
          </div>
          ${actions}
        </form>
      </div>
    </div>
  `;
}

function categoryModalHtml(): string {
  const editing = state.categoryForm?.mode === "edit";
  const title = editing ? "ویرایش دسته‌بندی" : "ایجاد دسته‌بندی جدید";
  const submitLabel = editing ? "ذخیره" : "ایجاد";
  const nameVal = escHtml(state.categoryFormValues.name ?? "");
  return `
    <div class="modal-overlay" style="z-index:1001">
      <div class="modal" role="dialog" aria-modal="true">
        <form id="category-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <div class="field">
            <label class="field__label" for="category-name">نام دسته‌بندی</label>
            <input class="field__input" id="category-name" name="name" type="text" value="${nameVal}" />
            <p class="field__error" id="category-error-name" hidden></p>
          </div>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-category-cancel">انصراف</button>
            <button type="submit" class="btn btn--filled">${submitLabel}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}


function expenseDeleteConfirmModalHtml(): string {
  const id = state.expenseDeleteConfirm;
  return `<div class="modal-overlay"><div class="modal" role="dialog" aria-modal="true"><p>آیا از حذف این هزینه مطمئن هستید؟</p><div class="form__actions"><button type="button" class="btn btn--text js-expense-delete-cancel">انصراف</button><button type="button" class="btn btn--filled btn--danger js-expense-delete-confirm" data-expense-id="${escHtml(id ?? "")}">حذف</button></div></div></div>`;
}

function customRangeModalHtml(): string {
  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="form__title">بازه سفارشی</div>
        <div class="field">
          <label class="field__label" for="exp-start">تاریخ شروع</label>
          ${dateFieldHtml({ fieldId: "exp-start", name: "start", value: state.customStart, label: "تاریخ شروع" })}
        </div>
        <div class="field">
          <label class="field__label" for="exp-end">تاریخ پایان</label>
          ${dateFieldHtml({ fieldId: "exp-end", name: "end", value: state.customEnd, label: "تاریخ پایان" })}
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-custom-cancel">لغو</button>
          <button type="button" class="btn btn--filled js-custom-confirm">تأیید</button>
        </div>
      </div>
    </div>
  `;
}

function registerGlobalKeys(): void {}

function bind(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".js-expense-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab as ExpenseTab | undefined;
      if (tab) setActiveTab(tab);
    });
    btn.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const current = EXPENSE_TABS.indexOf(state.activeTab);
      // RTL: ArrowLeft moves to the next tab, ArrowRight to the previous one.
      const delta = event.key === "ArrowLeft" ? 1 : -1;
      const next = EXPENSE_TABS[(current + delta + EXPENSE_TABS.length) % EXPENSE_TABS.length];
      setActiveTab(next, true);
    });
  });

  bindExpenseCharts(container, {
    onRangeChange: (kind, range) => {
      if (kind === "trend") {
        state.trendRange = range;
        state.trendSelectedStart = null;
        writeSortPreference(TREND_RANGE_KEY, range);
      } else {
        state.categoryRange = range;
        state.categorySelectedType = null;
        writeSortPreference(CATEGORY_RANGE_KEY, range);
      }
      rerender();
    },
    onTrendSelect: (start) => {
      state.trendSelectedStart = state.trendSelectedStart === start ? null : start;
      rerender();
    },
    onCategorySelect: (type) => {
      state.categorySelectedType = state.categorySelectedType === type ? null : type;
      rerender();
    },
  });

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
      state.selectedVehicleId = btn.dataset.vehicleId ?? null;
      state.vehicleMenuOpen = false;
      state.trendSelectedStart = null;
      state.categorySelectedType = null;
      rerender();
    });
  });

  // type filter menu
  container.querySelector(".js-type-menu-toggle")?.addEventListener("click", () => {
    state.typeMenuOpen = !state.typeMenuOpen;
    rerender();
  });
  container.querySelector(".js-type-menu-close")?.addEventListener("click", () => {
    state.typeMenuOpen = false;
    rerender();
  });
  container.querySelectorAll<HTMLButtonElement>(".js-type-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = btn.dataset.type as TypeFilter | undefined;
      if (v) {
        state.typeFilter = v;
        writeSortPreference(TYPE_KEY, v);
      }
      state.typeMenuOpen = false;
      rerender();
    });
  });

  // range menu
  container.querySelector(".js-range-menu-toggle")?.addEventListener("click", () => {
    state.rangeMenuOpen = !state.rangeMenuOpen;
    rerender();
  });
  container.querySelector(".js-range-menu-close")?.addEventListener("click", () => {
    state.rangeMenuOpen = false;
    rerender();
  });
  container.querySelectorAll<HTMLButtonElement>(".js-range-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = btn.dataset.range as RangeMode | undefined;
      if (v) {
        state.rangeMode = v;
        if (v === "custom") state.customOpen = true;
        writeSortPreference(RANGE_KEY, v);
      }
      state.rangeMenuOpen = false;
      rerender();
    });
  });

  // custom range
  container.querySelector(".js-custom-cancel")?.addEventListener("click", () => {
    state.customOpen = false;
    rerender();
  });
  container.querySelector(".js-custom-confirm")?.addEventListener("click", () => {
    const startInput = container.querySelector<HTMLInputElement>("#exp-start");
    const endInput = container.querySelector<HTMLInputElement>("#exp-end");
    const start = startInput?.value?.trim() ?? "";
    const end = endInput?.value?.trim() ?? "";
    if (start && end && start > end) return;
    state.customStart = start;
    state.customEnd = end;
    safeStorageSet(CUSTOM_START_KEY, start);
    safeStorageSet(CUSTOM_END_KEY, end);
    state.customOpen = false;
    rerender();
  });

  // search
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

  container.querySelectorAll<HTMLButtonElement>(".js-expense-open").forEach((btn) => {
    btn.addEventListener("click", () => {
      const type = btn.dataset.type;
      const id = btn.dataset.targetId;
      if (!id) return;
      if (type === "service") window.location.hash = maintenanceDetailHash(id);
      else if (type === "repair") window.location.hash = repairDetailHash(id);
      else if (type === "tire") window.location.hash = tireDetailHash(id);
      else if (type === "other") {
        state.expenseForm = { mode: "edit", id };
        const rec = findOtherExpense(id);
        state.expenseFormValues = {
          title: rec?.title ?? "",
          amount: rec?.amount != null ? String(rec.amount) : "",
          description: rec?.notes ?? rec?.description ?? "",
          categoryId: (store.get().expenses.find((e) => e.id === id)?.categoryId ?? "") ,
          date: (store.get().expenses.find((e) => e.id === id)?.date ?? new Date().toISOString().slice(0, 10)),
        };
        rerender();
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>(".js-sort-header").forEach((btn) => {
    btn.addEventListener("click", () => {
      const col = btn.dataset.column as SortColumn | undefined;
      if (!col) return;
      const current = state.sortState;
      if (current?.kind !== "column" || current.column !== col) {
        state.sortState = { kind: "column", column: col, direction: "asc" };
      } else if (current.direction === "asc") {
        state.sortState = { kind: "column", column: col, direction: "desc" };
      } else {
        state.sortState = null;
      }
      writeSortState(state.sortState);
      rerender();
    });
  });


  // add expense
  container.querySelectorAll(".js-add-expense").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.expenseForm = { mode: "add" };
      state.expenseFormValues = {};
      rerender();
    });
  });

  container.querySelector(".js-expense-cancel")?.addEventListener("click", () => {
    state.expenseForm = null;
    state.expenseFormValues = {};
    rerender();
  });
  container.querySelector(".js-expense-back")?.addEventListener("click", () => {
    state.expenseForm = null;
    state.expenseFormValues = {};
    rerender();
  });

  const expenseForm = container.querySelector<HTMLFormElement>("#expense-form");
  expenseForm?.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement | null;
    if (!target || !target.name) return;
    state.expenseFormValues[target.name] = target.value;
  });
  expenseForm?.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement | null;
    if (!target || !target.name) return;
    state.expenseFormValues[target.name] = target.value;
  });
  expenseForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(expenseForm);
    const title = String(fd.get("title") ?? "").trim();
    const amountRaw = String(fd.get("amount") ?? "").trim();
    const amount = amountRaw === "" ? NaN : Number(toLatinDigits(amountRaw));
    const description = String(fd.get("description") ?? "").trim();
    const dateRaw = String(fd.get("date") ?? "").trim();
    const date = dateRaw === "" ? new Date().toISOString().slice(0, 10) : dateRaw;
    const categoryIdRaw = String(fd.get("categoryId") ?? "").trim();
    const categoryId = categoryIdRaw === "" || categoryIdRaw === "__new__" ? null : categoryIdRaw;

    let hasError = false;
    if (!title) {
      const el = container.querySelector<HTMLElement>("#expense-error-title");
      if (el) { el.textContent = "عنوان را وارد کنید."; el.hidden = false; }
      hasError = true;
    }
    if (!Number.isFinite(amount) || amount < 0) {
      const el = container.querySelector<HTMLElement>("#expense-error-amount");
      if (el) { el.textContent = "مبلغ معتبر نیست."; el.hidden = false; }
      hasError = true;
    }
    // validate date
        if (!parseIso(date)) {
      const el = container.querySelector<HTMLElement>("#expense-error-date");
      if (el) { el.textContent = "تاریخ معتبر نیست."; el.hidden = false; }
      hasError = true;
    }
    if (hasError) return;

    const form = state.expenseForm;
    if (!form) return;
    const selectedVehicleId = state.selectedVehicleId ?? resolveSelectedVehicleId(store.get());
    const now = new Date().toISOString();
    if (form.mode === "add") {
      const recId = createId();
      const rec = {
        id: recId,
        vehicleId: selectedVehicleId,
        title,
        amount,
        notes: description,
        description,
        date,
        categoryId,
        createdAt: now,
        updatedAt: now,
      };
      store.update((draft) => {
        for (const key of OTHER_EXPENSE_KEYS) {
          const arr = (draft as unknown as Record<string, unknown>)[key];
          if (!Array.isArray(arr)) (draft as unknown as Record<string, unknown>)[key] = [];
          ((draft as unknown as Record<string, unknown>)[key] as unknown[]).push({ ...rec });
        }
      });
      state.expenseForm = null;
      state.expenseFormValues = {};
      rerender();
      return;
    }

    const id = form.id;
    store.update((draft) => {
      for (const key of OTHER_EXPENSE_KEYS) {
        const arr = (draft as unknown as Record<string, unknown>)[key];
        if (!Array.isArray(arr)) continue;
        const rec = (arr as any[]).find((x) => x?.id === id);
        if (rec) {
          rec.title = title;
          rec.amount = amount;
          rec.notes = description;
          rec.description = description;
          rec.categoryId = categoryId;
          rec.date = date;
          rec.updatedAt = new Date().toISOString();
        }
      }
    });
    state.expenseForm = null;
    state.expenseFormValues = {};
    rerender();
  });

  container.querySelector<HTMLSelectElement>("#expense-category")?.addEventListener("change", (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === "__new__") {
      state.categoryForm = { mode: "add" };
      state.categoryFormValues = {};
      rerender();
      return;
    }
    state.expenseFormValues.categoryId = value;
  });

  container.querySelector(".js-category-cancel")?.addEventListener("click", () => {
    state.categoryForm = null;
    state.categoryFormValues = {};
    rerender();
  });
  const categoryForm = container.querySelector<HTMLFormElement>("#category-form");
  categoryForm?.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | null;
    if (!target || !target.name) return;
    state.categoryFormValues[target.name] = target.value;
  });
  categoryForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const fd = new FormData(categoryForm);
    const name = String(fd.get("name") ?? "").trim();
    if (!name) {
      const el = container.querySelector<HTMLElement>("#category-error-name");
      if (el) { el.textContent = "نام را وارد کنید."; el.hidden = false; }
      return;
    }
    const editingId = state.categoryForm?.mode === "edit" ? state.categoryForm.id : null;
    let id: string;
    if (editingId) {
      id = editingId;
      store.update((draft) => {
        const cat = draft.expenseCategories.find((c) => c.id === id);
        if (cat) {
          cat.name = name;
          cat.updatedAt = new Date().toISOString();
        }
      });
    } else {
      const existing = store.get().expenseCategories.find((c) => c.name === name);
      id = existing ? existing.id : createId();
      if (!existing) {
        const now = new Date().toISOString();
        const category: ExpenseCategory = {
          id,
          name,
          isDefault: false,
          createdAt: now,
          updatedAt: now,
        };
        store.update((draft) => {
          draft.expenseCategories.push(category);
        });
      }
    }
    if (state.expenseForm) state.expenseFormValues.categoryId = id;
    state.categoryForm = null;
    state.categoryFormValues = {};
    rerender();
  });

  container.querySelector<HTMLSelectElement>(".js-category-filter")?.addEventListener("change", (event) => {
    state.categoryFilter = (event.target as HTMLSelectElement).value;
    rerender();
  });

  container.querySelector(".js-expense-delete")?.addEventListener("click", () => {
    if (state.expenseForm?.mode === "edit") {
      state.expenseDeleteConfirm = state.expenseForm.id;
      rerender();
    }
  });

  container.querySelector(".js-expense-delete-cancel")?.addEventListener("click", () => {
    state.expenseDeleteConfirm = null;
    rerender();
  });
  container.querySelector(".js-expense-delete-confirm")?.addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).dataset.expenseId;
    if (!id) return;
    store.update((draft) => {
      for (const key of OTHER_EXPENSE_KEYS) {
        const arr = (draft as unknown as Record<string, unknown>)[key];
        if (Array.isArray(arr)) {
          (draft as unknown as Record<string, unknown>)[key] = (arr as any[]).filter((x) => x?.id !== id);
        }
      }
    });
    state.expenseDeleteConfirm = null;
    state.expenseForm = null;
    state.expenseFormValues = {};
    rerender();
  });
}

function rerender(): void {
  if (!activeContainer) return;
  activeContainer.innerHTML = expensesViewHtml();
  bind(activeContainer);
  applyIcons();
  bindFloatingFields(activeContainer);
  bindDateFields(activeContainer);
  alignFabBar();
}

function closeModals(): void {
  state.customOpen = false;
  state.expenseForm = null;
  state.expenseFormValues = {};
  state.expenseDeleteConfirm = null;
  state.categoryForm = null;
  state.categoryFormValues = {};
}
