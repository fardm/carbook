import { t } from "../i18n";
import { store } from "../state/store";
import { escHtml } from "../ui/escape";
import { applyIcons } from "../ui/icons";
import { bindFloatingFields } from "../ui/floating-field";
import { alignFabBar } from "../ui/fab";
import { faNum, formatDate } from "../ui/format";
import { currencyLabel } from "../ui/currency";
import { bindDateFields, dateFieldHtml } from "../ui/date-field";
import { extractExpenses, expenseTypeLabel, type Expense } from "../domain/expenses";
import { createId } from "../domain/ids";
import { toLatinDigits } from "../ui/format";
import { readSortPreference, writeSortPreference } from "../ui/sort-preference";
import { matchesTitle } from "../ui/text-search";
import { maintenanceDetailHash, repairDetailHash, tireDetailHash } from "../ui/router";

type TypeFilter = "all" | "service" | "repair" | "tire" | "other";
type RangeMode = "all" | "1m" | "3m" | "1y" | "custom";
type SortColumn = "title" | "date" | "amount";
type SortDirection = "asc" | "desc";
type TypePriority = "service" | "repair" | "tire" | "other";
type SortState =
  | { kind: "column"; column: SortColumn; direction: SortDirection }
  | { kind: "typePriority"; type: TypePriority }
  | null;

interface ExpensesViewState {
  selectedVehicleId: string | null;
  vehicleMenuOpen: boolean;
  typeFilter: TypeFilter;
  typeMenuOpen: boolean;
  sortState: SortState;
  rangeMode: RangeMode;
  rangeMenuOpen: boolean;
  customStart: string;
  customEnd: string;
  customOpen: boolean;
  searchQuery: string;
  expenseForm: { mode: "add" } | { mode: "edit"; id: string } | null;
  expenseFormValues: Record<string, string>;
  expenseDeleteConfirm: string | null;
}

const TYPE_FILTERS: readonly TypeFilter[] = ["all", "service", "repair", "tire", "other"];
const RANGE_MODES: readonly RangeMode[] = ["all", "1m", "3m", "1y", "custom"];
const SORT_COLUMNS: readonly SortColumn[] = ["title", "date", "amount"];

const TYPE_KEY = "carbook:expenses:typeFilter";
const OTHER_EXPENSE_KEYS = ["expenses", "otherExpenses", "expenseHistory", "otherExpenseHistory", "customExpenses", "manualExpenses"] as const;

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
  typeFilter: readSortPreference(TYPE_KEY, TYPE_FILTERS, "all") as TypeFilter,
  typeMenuOpen: false,
  sortState: readSortState(),
  rangeMode: readSortPreference(RANGE_KEY, RANGE_MODES, "1m") as RangeMode,
  rangeMenuOpen: false,
  customStart: safeStorageGet(CUSTOM_START_KEY),
  customEnd: safeStorageGet(CUSTOM_END_KEY),
  customOpen: false,
  searchQuery: "",
  expenseForm: null,
  expenseFormValues: {},
  expenseDeleteConfirm: null,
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
  if (raw.startsWith("type:")) {
    const type = raw.slice(5) as TypePriority;
    if (type === "service" || type === "repair" || type === "tire" || type === "other") {
      return { kind: "typePriority", type };
    }
    return null;
  }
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
  if (value.kind === "typePriority") {
    safeStorageSet(SORT_STATE_KEY, `type:${value.type}`);
    return;
  }
  safeStorageSet(SORT_STATE_KEY, `col:${value.column}:${value.direction}`);
}

export function renderExpenses(container: HTMLElement): () => void {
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
  const toolbar = expensesToolbarHtml(dataset, vehicleId);
  const body =
    dataset.vehicles.length === 0
      ? noVehicleHtml()
      : expensesBodyHtml(dataset, vehicleId);
  return `
    <div class="page-header"><h1 class="view-title">${t("view.expenses.title")}</h1></div>
    <div class="services-toolbar-row">${toolbar}</div>
    ${body}
    ${state.customOpen ? customRangeModalHtml() : ""}
    ${state.expenseForm ? expenseModalHtml() : ""}
    ${state.expenseDeleteConfirm ? expenseDeleteConfirmModalHtml() : ""}
  `;
}

function resolveSelectedVehicleId(dataset: ReturnType<typeof store.get>): string | null {
  if (state.selectedVehicleId && dataset.vehicles.some((v) => v.id === state.selectedVehicleId)) {
    return state.selectedVehicleId;
  }
  const defaultId = dataset.settings.defaultVehicleId;
  if (defaultId && dataset.vehicles.some((v) => v.id === defaultId)) return defaultId;
  return dataset.vehicles[0]?.id ?? null;
}

function expensesToolbarHtml(dataset: ReturnType<typeof store.get>, selectedId: string | null): string {
  const noVehicles = dataset.vehicles.length === 0;
  const searchField = `
    <div class="list-search list-search--compact">
      <span class="list-search__icon" data-icon="search" aria-hidden="true"></span>
      <input class="list-search__input js-search-input" type="search"
        placeholder="جستجو..." value="${escHtml(state.searchQuery)}" />
    </div>`;
  const addButton = `<button type="button" class="btn btn--filled js-add-expense services-toolbar__add" ${noVehicles ? "disabled" : ""}><span data-icon="plus"></span> ثبت هزینه جدید</button>`;
  return `<div class="services-toolbar">
    <div class="services-toolbar__controls">
      ${vehicleMenuHtml(dataset, selectedId)}
      ${typeFilterMenuHtml(noVehicles)}
      ${rangeMenuHtml(noVehicles)}
      ${searchField}
    </div>
    ${addButton}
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
        <span data-icon="car" aria-hidden="true"></span> ${triggerLabel}
        <span class="vehicle-menu__chevron" data-icon="chevron-right" aria-hidden="true"></span>
      </button>
      ${state.vehicleMenuOpen ? `<div class="card-menu__popover vehicle-menu__popover" role="menu">${items}</div>` : ""}
    </div>
  `;
}

function typeFilterMenuHtml(disabled = false): string {
  const labels: Record<TypeFilter, string> = { all: "همه", service: "سرویس", repair: "تعمیر", tire: "لاستیک", other: "سایر" };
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

function expensesBodyHtml(dataset: ReturnType<typeof store.get>, vehicleId: string | null): string {
  if (!vehicleId) return noVehicleHtml();
  const all = extractExpenses(dataset, vehicleId);
  const filteredByType = state.typeFilter === "all" ? all : all.filter((e) => e.type === state.typeFilter);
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
  if (sort.kind === "typePriority") {
    const chosen = sort.type;
    return arr.sort((a, b) => {
      const aChosen = a.type === chosen ? 0 : 1;
      const bChosen = b.type === chosen ? 0 : 1;
      if (aChosen !== bChosen) return aChosen - bChosen;
      return b.date > a.date ? 1 : b.date < a.date ? -1 : 0;
    });
  }
  const dir = sort.direction === "asc" ? 1 : -1;
  switch (sort.column) {
    case "title":
      return arr.sort((a, b) => dir * a.title.localeCompare(b.title, "fa"));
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
  const typeIcons: Partial<Record<TypePriority, string>> = { service: "shield-check", repair: "wrench", tire: "tire", other: "shapes" };
  const typeHeaderActive = sort?.kind === "typePriority";
  const typeHeaderIcon = typeHeaderActive ? `<span class="expenses-type-filter-icon" data-icon="${typeIcons[(sort as { type: TypePriority }).type]}" aria-hidden="true"></span>` : "";
  const typeHeader = `<th><button type="button" class="expenses-sort-header js-type-sort-header ${typeHeaderActive ? "expenses-type-filter--active" : ""}">نوع هزینه${typeHeaderActive ? ` (${typeHeaderIcon})` : ""}</button></th>`;
  return `
    <div class="expenses-table-wrap">
      <table class="expenses-table">
        <thead>
          <tr>
            ${headerCell("title", "عنوان هزینه")}
            ${typeHeader}
            ${headerCell("date", "تاریخ")}
            ${headerCell("amount", "مبلغ")}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr class="expenses-table__total">
            <td colspan="3">جمع کل</td>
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
  const actions = editing
    ? `
        <div class="form__actions" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;width:100%;gap:8px;">
          <button type="button" class="btn btn--text btn--danger js-expense-delete" aria-label="حذف"><span data-icon="trash-2"></span> حذف</button>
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
          ${actions}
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

  container.querySelector<HTMLButtonElement>(".js-type-sort-header")?.addEventListener("click", () => {
    const current = state.sortState;
    let next: SortState;
    if (current?.kind === "typePriority") {
      if (current.type === "service") next = { kind: "typePriority", type: "repair" };
      else if (current.type === "repair") next = { kind: "typePriority", type: "tire" };
      else if (current.type === "tire") next = { kind: "typePriority", type: "other" };
      else next = null;
    } else {
      next = { kind: "typePriority", type: "service" };
    }
    state.sortState = next;
    writeSortState(next);
    rerender();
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
  expenseForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(expenseForm);
    const title = String(fd.get("title") ?? "").trim();
    const amountRaw = String(fd.get("amount") ?? "").trim();
    const amount = amountRaw === "" ? NaN : Number(toLatinDigits(amountRaw));
    const description = String(fd.get("description") ?? "").trim();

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
        date: now.slice(0, 10),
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
          rec.updatedAt = new Date().toISOString();
        }
      }
    });
    state.expenseForm = null;
    state.expenseFormValues = {};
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
}
