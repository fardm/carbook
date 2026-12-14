import { REPAIR_CATALOG, catalogEntry, serviceName } from "../catalog";
import { createId } from "../domain/ids";
import type { Repair, RepairRecord } from "../domain/types";
import { t } from "../i18n";
import { store } from "../state/store";
import { dateFieldHtml } from "../ui/date-field";
import { currencyLabel } from "../ui/currency";
import { escHtml } from "../ui/escape";
import { alignFabBar } from "../ui/fab";
import { faNum, formatDate } from "../ui/format";
import { bindFloatingFields } from "../ui/floating-field";
import { applyIcons } from "../ui/icons";
import { repairDetailHash, repairIdFromHash } from "../ui/router";

interface RepairsViewState {
  selectedVehicleId: string | null;
  pickerOpen: boolean;
  typeQuery: string;
  form: { mode: "add"; catalogId: string | null } | { mode: "edit"; repairId: string } | null;
  icon: string;
  iconPickerOpen: boolean;
  formValues: Record<string, string>;
  recordForm: { recordId: string | null; repairId: string } | null;
  recordDeleteConfirm: { recordId: string } | null;
  deleteConfirmId: string | null;
  vehicleMenuOpen: boolean;
}

const state: RepairsViewState = {
  selectedVehicleId: null,
  pickerOpen: false,
  typeQuery: "",
  form: null,
  icon: "wrench",
  iconPickerOpen: false,
  formValues: {},
  recordForm: null,
  recordDeleteConfirm: null,
  deleteConfirmId: null,
  vehicleMenuOpen: false,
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

export function renderRepairs(container: HTMLElement): () => void {
  closeModals();
  state.vehicleMenuOpen = false;
  const draw = (): void => {
    activeContainer = container;
    container.innerHTML = repairsViewHtml();
    bind(container);
    applyIcons();
    bindFloatingFields(container);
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
  return `<div class="view-stack">${detail}${overlay}</div>`;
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
  const toolbar = repairsToolbarHtml(dataset, vehicleId);
  const body =
    dataset.vehicles.length === 0
      ? noVehicleHtml()
      : repairs.length === 0
        ? emptyHtml()
        : `<div class="services-grid">${repairs.map((r) => repairCardHtml(r)).join("")}</div>`;
  return `
    <div class="page-header"><h1 class="view-title">${t("view.repairs.title")}</h1></div>
    <div class="services-toolbar-row">${toolbar}</div>
    ${body}
    <div class="fab-bar fab-bar--page">
      <button type="button" class="btn btn--filled js-add-repair" ${dataset.vehicles.length === 0 ? "disabled" : ""}>
        <span data-icon="plus"></span> ثبت تعمیر جدید
      </button>
    </div>
  `;
}

function repairsToolbarHtml(dataset: ReturnType<typeof store.get>, selectedId: string | null): string {
  const noVehicles = dataset.vehicles.length === 0;
  const addButton = `<button type="button" class="btn btn--filled js-add-repair services-toolbar__add" ${noVehicles ? "disabled" : ""}><span data-icon="plus"></span> ثبت تعمیر جدید</button>`;
  return `<div class="services-toolbar"><div class="services-toolbar__controls">${vehicleMenuHtml(dataset, selectedId)}</div>${addButton}</div>`;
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

function repairCardHtml(repair: Repair): string {
  return `
    <article class="card service-card">
      <a class="service-card__link" href="${repairDetailHash(repair.id)}">
        <div class="service-card__head">
          <span class="service-card__icon" data-icon="${repair.icon}"></span>
          <div class="service-card__info">
            <div class="service-card__name">${escHtml(repair.name)}</div>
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
  const last = records[0] ?? null;
  const backLink = `<a class="btn btn--text detail-back" href="${back}"><span data-icon="arrow-right" aria-hidden="true"></span><span>بازگشت به تعمیرات</span></a>`;
  return `
    <div class="detail-topbar">${backLink}</div>
    <section class="card service-detail-card">
      <div class="service-detail-card__sections">
        <section class="service-detail-card__header">
          <div class="service-detail-card__header-row">
            <div class="service-info">
              <span class="service-info__icon" data-icon="${repair.icon}"></span>
              <div class="service-info__main">
                <div class="service-info__name">${escHtml(repair.name)}</div>
                ${last ? `<div class="service-info__lifetime">آخرین تعمیر: ${escHtml(formatDate(last.date))} — ${faNum(last.odometer ?? 0)} کیلومتر</div>` : ""}
              </div>
            </div>
            <div>
              <button type="button" class="btn btn--text js-edit-repair" data-repair-id="${escHtml(repair.id)}">ویرایش</button>
              <button type="button" class="btn btn--text js-arm-delete-repair" data-repair-id="${escHtml(repair.id)}">حذف</button>
            </div>
          </div>
        </section>
        ${last ? lastRepairHtml(last) : ""}
        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h2 class="card__title">سوابق تعمیر</h2>
            <button type="button" class="btn btn--filled js-add-repair-record" data-repair-id="${escHtml(repair.id)}">ثبت تعمیر جدید</button>
          </div>
          ${records.length === 0 ? `<p class="empty-note">سابقه‌ای ثبت نشده است.</p>` : records.map((r) => recordRowHtml(r)).join("")}
        </section>
      </div>
    </section>
  `;
}

function lastRepairHtml(record: RepairRecord): string {
  const parts = [record.cost != null ? `هزینه: ${faNum(record.cost)} ${currencyLabel(store.get().settings.currency)}` : null, record.parts ? `قطعات: ${escHtml(record.parts)}` : null, record.shop ? `تعمیرگاه: ${escHtml(record.shop)}` : null, record.notes ? `توضیحات: ${escHtml(record.notes)}` : null].filter(Boolean);
  if (parts.length === 0) return "";
  return `<section class="card"><h2 class="card__title">آخرین تعمیر</h2><ul class="item-list">${parts.map((p) => `<li class="item-list__row">${p}</li>`).join("")}</ul></section>`;
}

function recordRowHtml(record: RepairRecord): string {
  return `
    <div class="item-list__row" style="display:flex;justify-content:space-between;align-items:center;">
      <div>
        <div class="item-list__name">${escHtml(formatDate(record.date))}</div>
        <div class="item-list__meta">${record.odometer != null ? faNum(record.odometer) + " کیلومتر" : ""} ${record.cost != null ? "— " + faNum(record.cost) : ""}</div>
        ${record.notes ? `<div class="item-list__meta">${escHtml(record.notes)}</div>` : ""}
      </div>
      <div class="item-list__actions">
        <button type="button" class="btn btn--text js-edit-repair-record" data-record-id="${escHtml(record.id)}">ویرایش</button>
        <button type="button" class="btn btn--text js-delete-repair-record" data-record-id="${escHtml(record.id)}">حذف</button>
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
  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <form id="repair-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <input type="hidden" name="vehicleId" value="${escHtml(vehicleId ?? "")}" />
          <div class="field">
            <label class="field__label" for="repair-name">عنوان تعمیر</label>
            <input class="field__input" id="repair-name" name="name" type="text" value="${escHtml(fieldValue("name", prefillName))}" placeholder="مثلاً رادیاتور" />
          </div>
          ${isCustom ? `
          <div class="field">
            <label class="field__label">آیکون</label>
            <button type="button" class="icon-btn js-icon-toggle" aria-haspopup="dialog"><span data-icon="${state.icon}"></span></button>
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

function iconPickerModalHtml(): string {
  const icons = ["wrench", "radiator", "clutch-disc", "exhaust", "wire", "car-filter", "oil", "battery"];
  const grid = icons.map((icon) => `<button type="button" class="icon-choice js-form-icon-choice ${state.icon === icon ? "icon-choice--active" : ""}" data-form-icon="${icon}" aria-pressed="${state.icon === icon}"><span data-icon="${icon}"></span></button>`).join("");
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
            <input class="field__input" id="rr-odometer" name="odometer" type="number" inputmode="numeric" min="0" value="${escHtml(fieldValue("odometer", record?.odometer != null ? String(record.odometer) : ""))}" />
          </div>
          <div class="field">
            <label class="field__label" for="rr-cost">هزینه</label>
            <input class="field__input" id="rr-cost" name="cost" type="number" inputmode="decimal" min="0" value="${escHtml(fieldValue("cost", record?.cost != null ? String(record.cost) : ""))}" />
          </div>
          <div class="field">
            <label class="field__label" for="rr-parts">قطعات تعویض‌شده</label>
            <input class="field__input" id="rr-parts" name="parts" type="text" value="${escHtml(fieldValue("parts", record?.parts ?? ""))}" />
          </div>
          <div class="field">
            <label class="field__label" for="rr-shop">تعمیرگاه</label>
            <input class="field__input" id="rr-shop" name="shop" type="text" value="${escHtml(fieldValue("shop", record?.shop ?? ""))}" />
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
      state.selectedVehicleId = btn.dataset.vehicleId ?? null;
      state.vehicleMenuOpen = false;
      rerender();
    });
  });

  // add repair
  container.querySelectorAll(".js-add-repair").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.form = { mode: "add", catalogId: null };
      state.pickerOpen = true;
      state.formValues = {};
      state.icon = "wrench";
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
        state.icon = entry?.icon ?? "wrench";
      } else {
        state.icon = "wrench";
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
    if (!name) return;
    const dataset = store.get();
    const form = state.form;
    if (!form) return;
    if (form.mode === "edit") {
      const repair = dataset.repairs.find((r) => r.id === form.repairId);
      if (repair) {
        store.update((draft) => {
          const r = draft.repairs.find((x) => x.id === form.repairId);
          if (r) {
            r.name = name;
            r.icon = state.icon;
            r.updatedAt = new Date().toISOString();
          }
        });
      }
    } else {
      const catalogId = form.catalogId;
      const icon = catalogId ? (catalogEntry(catalogId)?.icon ?? state.icon) : state.icon;
      const newRepair: Repair = {
        id: createId(),
        vehicleId,
        catalogId,
        name,
        icon,
        active: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      store.update((draft) => {
        draft.repairs.push(newRepair);
      });
    }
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
      state.icon = repair.icon;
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
    const parts = String(fd.get("parts") ?? "").trim() || null;
    const shop = String(fd.get("shop") ?? "").trim() || null;
    const notes = String(fd.get("notes") ?? "").trim();
    const vehicleId = store.get().repairs.find((r) => r.id === rf.repairId)?.vehicleId ?? null;
    if (rf.recordId) {
      store.update((draft) => {
        const rec = draft.repairHistory.find((r) => r.id === rf.recordId);
        if (rec) {
          rec.date = date;
          rec.odometer = odometer;
          rec.cost = cost;
          rec.parts = parts;
          rec.shop = shop;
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
        parts,
        shop,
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
  alignFabBar();
}
