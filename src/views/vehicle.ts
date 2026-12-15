import { createId } from "../domain/ids";
import { validateMileage, type OdometerValueError } from "../domain/odometer";
import type { Vehicle } from "../domain/types";
import { validateVehicle, type VehicleError } from "../domain/vehicle";
import { t, type MessageKey } from "../i18n";
import { store } from "../state/store";
import { auth } from "../supabase/auth";
import { openAccountModal } from "../ui/account";
import { escHtml } from "../ui/escape";
import { alignFabBar } from "../ui/fab";
import { bindFloatingFields } from "../ui/floating-field";
import { faNum, toLatinDigits } from "../ui/format";
import { applyIcons } from "../ui/icons";
import { vehicleAvatarHtml } from "../ui/vehicle-avatar";

/**
 * Vehicle view — the multi-vehicle garage ("خودروها", the default page).
 *
 * - Each vehicle is a full-width single-row card: icon + name on the start
 *   (right) side, the current mileage column on the end (left) side with a
 *   "last mileage update" date underneath and a بروزرسانی کیلومتر action,
 *   and a three-dot menu opening a proper dropdown (ویرایش /
 *   انتخاب به عنوان پیشفرض / حذف).
 * - The default vehicle gets a subtle primary outline; the Services page
 *   auto-selects it.
 * - The افزودن خودرو action lives in a floating bottom action bar so it is
 *   always reachable without scrolling (empty garage included).
 * - Add/Edit modal (ویرایش → انصراف / ثبت تغییرات / حذف خودرو) and a
 *   dedicated delete-confirm modal. Deleting a vehicle permanently removes
 *   the vehicle AND all of its maintenance items / service
 *   history (cascade delete) and clears the default preference.
 */

interface VehicleViewState {
  /** Open modal; null = none. */
  modal:
    | { kind: "add" }
    | { kind: "edit"; vehicleId: string }
    | { kind: "delete"; vehicleId: string }
    | { kind: "mileage"; vehicleId: string }
    | null;
  /** Vehicle whose three-dot menu is open; null = none. */
  menuVehicleId: string | null;
  /** Typed form values keyed by input name (survive re-renders). */
  formValues: Record<string, string>;
}

const state: VehicleViewState = { modal: null, menuVehicleId: null, formValues: {} };

const ERROR_KEYS: Record<VehicleError | OdometerValueError, MessageKey> = {
  nameRequired: "vehicle.errorNameRequired",
  yearInvalid: "vehicle.errorYearInvalid",
  averageInvalid: "vehicle.errorAverageInvalid",
  missingOdometer: "vehicle.errorMissingOdometer",
  invalidOdometer: "vehicle.errorInvalidOdometer",
};

const VEHICLE_ERROR_FIELD: Record<VehicleError, string> = {
  nameRequired: "vehicle-error-name",
  yearInvalid: "vehicle-error-year",
  averageInvalid: "vehicle-error-average",
};

export function renderVehicle(container: HTMLElement): () => void {
  const draw = (): void => {
    container.innerHTML = vehicleViewHtml();
    bind(container);
    applyIcons();
    bindFloatingFields(container);
    alignFabBar();
  };
  draw();
  return store.subscribe(draw);
}

/* --- Layout --- */

function vehicleViewHtml(): string {
  const dataset = store.get();
  const vehicles = dataset.vehicles;
  const isAuthenticated = !!auth.getUser();
  const body =
    vehicles.length === 0
      ? emptyStateHtml()
      : `<div class="vehicle-list">${vehicles.map((v) => vehicleRowHtml(v, dataset.settings.defaultVehicleId)).join("")}</div>`;
  return `
    <div class="view-stack view-stack--fab">
      <div class="page-header">
        <h1 class="view-title">${t("view.vehicle.title")}</h1>
        <div class="page-header__actions">
          <button type="button" class="btn btn--filled js-add-vehicle" ${isAuthenticated ? "" : "disabled"}>
            <span data-icon="plus"></span>
            ${t("vehicle.addVehicle")}
          </button>
        </div>
      </div>
      ${!isAuthenticated ? `
      <section class="card vehicles-guest">
        <p class="vehicles-guest__text">برای وارد کردن خودرو ابتدا وارد حساب کاربری خود شوید.</p>
        <button type="button" class="btn btn--filled js-vehicle-login">ورود به حساب کاربری</button>
      </section>` : ""}
      ${body}
      <div class="fab-bar fab-bar--page">
        <button type="button" class="btn btn--filled js-add-vehicle" ${isAuthenticated ? "" : "disabled"}>
          <span data-icon="plus"></span>
          ${t("vehicle.addVehicle")}
        </button>
      </div>
      ${modalHtml()}
    </div>
  `;
}

function emptyStateHtml(): string {
  return `
    <section class="card vehicles-empty">
      <span class="vehicles-empty__icon" data-icon="car-front"></span>
      <p class="vehicles-empty__text">${t("vehicle.noVehicles")}</p>
    </section>
  `;
}

/** The short metadata line under the name: make — model — production year. */
function vehicleMeta(vehicle: Vehicle): string {
  return [vehicle.make, vehicle.model, vehicle.year != null ? String(vehicle.year) : ""]
    .filter((part) => part !== "")
    .join(" — ");
}

function vehicleRowHtml(vehicle: Vehicle, defaultVehicleId: string | null): string {
  const meta = vehicleMeta(vehicle);
  const isDefault = vehicle.id === defaultVehicleId;
  const mileage = vehicle.currentOdometer;
  const menuOpen = state.menuVehicleId === vehicle.id;

  return `
    <section class="card vehicle-row${isDefault ? " vehicle-row--default" : ""}">
      <div class="vehicle-row__main">
        ${vehicleAvatarHtml(vehicle, { row: true })}
        <div class="vehicle-row__info">
          <div class="vehicle-row__name">${escHtml(vehicle.name)}</div>
          ${meta ? `<div class="vehicle-row__meta">${escHtml(meta)}</div>` : ""}
        </div>
      </div>

      <div class="vehicle-row__mileage">
        <div class="vehicle-row__mileage-value">
          <span data-icon="gauge"></span>
          <span>${mileage != null ? `${faNum(mileage)} ${t("common.kmUnit")}` : t("vehicle.notRecorded")}</span>
        </div>
        <button type="button" class="btn btn--text vehicle-row__update js-update-mileage" data-id="${escHtml(vehicle.id)}">
          <span data-icon="refresh-cw"></span>
          ${t("vehicle.updateMileage")}
        </button>
      </div>

      <div class="card-menu">
        <button type="button" class="icon-btn js-menu-toggle" data-id="${escHtml(vehicle.id)}"
          aria-haspopup="menu" aria-expanded="${menuOpen}" aria-label="${t("vehicle.menuLabel")}">
          <span data-icon="more-vertical"></span>
        </button>
                 ${menuOpen ? cardMenuPopoverHtml(vehicle.id) : ""}
      </div>
    </section>
  `;
}

/** Dropdown popover + full-screen click-away backdrop for the three-dot menu.
 * The default toggle is contextual: انتخاب به عنوان پیشفرض on non-default
 * cars, برداشتن از پیشفرض on the current default (there is always at most
 * one default vehicle). */
function cardMenuPopoverHtml(vehicleId: string): string {
  return `
    <div class="card-menu__backdrop js-menu-backdrop"></div>
    <div class="card-menu__popover" role="menu" aria-label="${t("vehicle.menuLabel")}">
      <button type="button" class="card-menu__item js-menu-edit" role="menuitem" data-id="${escHtml(vehicleId)}">
        <span data-icon="pencil"></span>
        ${t("vehicle.edit")}
      </button>
      <div class="card-menu__divider" role="separator"></div>
      <button type="button" class="card-menu__item card-menu__item--danger js-menu-delete" role="menuitem" data-id="${escHtml(vehicleId)}">
        <span data-icon="trash-2"></span>
        ${t("vehicle.deleteVehicle")}
      </button>
    </div>
  `;
}

/* --- Modal --- */

function modalHtml(): string {
  const modal = state.modal;
  if (!modal) return "";
  if (modal.kind === "add" || modal.kind === "edit") {
    const vehicle = modal.kind === "edit"
      ? (store.get().vehicles.find((v) => v.id === modal.vehicleId) ?? null)
      : null;
    return `<div class="modal-overlay">${vehicleFormModalHtml(vehicle)}</div>`;
  }
  const vehicle = store.get().vehicles.find((v) => v.id === modal.vehicleId) ?? null;
  if (modal.kind === "delete") {
    return `<div class="modal-overlay">${deleteModalHtml(vehicle)}</div>`;
  }
  return `<div class="modal-overlay">${mileageModalHtml(vehicle)}</div>`;
}

/** Form value helper (survives re-renders, same pattern as the item form). */
function formValue(field: string, fallback: string = ""): string {
  return state.formValues[field] ?? fallback;
}

function vehicleFormModalHtml(vehicle: Vehicle | null): string {
  const editing = vehicle != null;
  const field = (name: string, get: () => string | null): string =>
    formValue(name, editing && vehicle ? get() ?? "" : "");

  return `
    <div class="modal" role="dialog" aria-modal="true" aria-label="${editing ? t("vehicle.editTitle") : t("vehicle.setupTitle")}">
      <form id="vehicle-modal-form" class="form" novalidate>
        <div class="form__title">${editing ? t("vehicle.editTitle") : t("vehicle.setupTitle")}</div>
                <div class="field">
          <label class="field__label" for="vehicle-name">${t("vehicle.name")}</label>
          <input class="field__input" id="vehicle-name" name="name" type="text"
            value="${escHtml(field("name", () => vehicle?.name ?? null))}"
            placeholder="${t("vehicle.namePlaceholder")}" />
          <p class="field__error" id="vehicle-error-name" hidden></p>
        </div>
        <div class="field">
          <label class="field__label" for="vehicle-image-url">${t("vehicle.imageUrl")}</label>
          <input class="field__input" id="vehicle-image-url" name="imageUrl" type="url"
            value="${escHtml(field("imageUrl", () => vehicle?.imageUrl ?? null))}"
            placeholder="${t("vehicle.imageUrlPlaceholder")}" />
          <div class="vehicle-image-preview" id="vehicle-image-preview">
            <img class="vehicle-image-preview__img" id="vehicle-image-preview-img" alt="" />
            <span class="vehicle-image-preview__fallback" data-icon="car" aria-hidden="true"></span>
            <span class="vehicle-image-preview__status" id="vehicle-image-preview-status"></span>
          </div>
          <div class="vehicle-image-preview__actions">
            <button type="button" class="btn btn--text js-clear-vehicle-image">${t("vehicle.removeImage")}</button>
          </div>
          <p class="field__hint">${t("vehicle.imageUrlHint")}</p>
        </div>
        <div class="field">
          <label class="field__label" for="vehicle-year">${t("vehicle.year")}</label>
          <input class="field__input" id="vehicle-year" name="year" type="number"
            inputmode="numeric" min="1300" max="2100" step="1"
            value="${escHtml(field("year", () => (vehicle?.year != null ? String(vehicle.year) : null)))}" />
          <p class="field__error" id="vehicle-error-year" hidden></p>
        </div>
        <div class="field">
          <label class="field__label" for="vehicle-average">${t("vehicle.averageAnnual")}</label>
          <input class="field__input" id="vehicle-average" name="averageAnnual" type="number"
            inputmode="decimal" min="0" step="any"
            value="${escHtml(field("averageAnnual", () => (vehicle?.averageAnnualDistance != null ? String(vehicle.averageAnnualDistance) : null)))}" />
          <p class="field__hint">${t("vehicle.averageHint")}</p>
          <p class="field__error" id="vehicle-error-average" hidden></p>
        </div>
        <div class="field">
          <label class="field__label" for="vehicle-mileage">${t("vehicle.mileageLabel")}</label>
          <input class="field__input" id="vehicle-mileage" name="mileage" type="number"
            inputmode="numeric" min="0" step="1"
            value="${escHtml(field("mileage", () => (vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : null)))}" />
          <p class="field__hint">${t("vehicle.mileageHint")}</p>
          <p class="field__error" id="vehicle-error-mileage" hidden></p>
        </div>
        <div class="form__actions vehicle-modal-actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${editing ? t("vehicle.saveChanges") : t("vehicle.saveVehicle")}</button>
        </div>
      </form>
    </div>
  `;
}

/** Standalone delete confirmation (from the card menu's حذف item). */
function deleteModalHtml(vehicle: Vehicle | null): string {
  const name = vehicle ? escHtml(vehicle.name) : "";
  return `
    <div class="modal" role="alertdialog" aria-modal="true" aria-label="${t("vehicle.deleteVehicle")}">
      <div class="form">
        <div class="form__title">${t("vehicle.deleteVehicle")}</div>
        <div class="box box--danger" role="alert">
          <span data-icon="triangle-alert"></span>
          <span>${t("vehicle.deleteConfirm")}${name ? ` «${name}»` : ""}</span>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="button" class="btn btn--danger js-confirm-delete-vehicle">${t("vehicle.confirmDelete")}</button>
        </div>
      </div>
    </div>
  `;
}

function mileageModalHtml(vehicle: Vehicle | null): string {
  return `
    <div class="modal" role="dialog" aria-modal="true" aria-label="${t("vehicle.updateMileage")}">
      <form id="mileage-form" class="form" novalidate>
        <div class="form__title">${t("vehicle.updateMileage")}</div>
        <div class="field">
          <label class="field__label" for="mileage-value">${t("vehicle.mileageLabel")}</label>
          <input class="field__input" id="mileage-value" name="mileage" type="number"
            inputmode="numeric" min="0" step="1" autofocus
            value="${escHtml(formValue("mileage", vehicle?.currentOdometer != null ? String(vehicle.currentOdometer) : ""))}" />
          <p class="field__hint">${t("vehicle.mileageHint")}</p>
          <p class="field__error" id="mileage-error" hidden></p>
        </div>
        <div class="form__actions">
          <button type="button" class="btn btn--text js-cancel-modal">${t("common.cancel")}</button>
          <button type="submit" class="btn btn--filled">${t("common.save")}</button>
        </div>
      </form>
    </div>
  `;
}

/* --- Events --- */

function bind(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".js-add-vehicle").forEach((button) => {
    button.addEventListener("click", () => {
      if (!auth.getUser()) return;
      state.modal = { kind: "add" };
      state.menuVehicleId = null;
      state.formValues = {};
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-vehicle-login").forEach((button) => {
    button.addEventListener("click", () => {
      openAccountModal();
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-update-mileage").forEach((button) => {
    button.addEventListener("click", () => {
      state.modal = { kind: "mileage", vehicleId: button.dataset.id ?? "" };
      state.menuVehicleId = null;
      state.formValues = {};
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-cancel-modal").forEach((button) => {
    button.addEventListener("click", () => {
      state.modal = null;
      state.formValues = {};
      redraw(container);
    });
  });
  container.querySelector<HTMLButtonElement>(".js-confirm-delete-vehicle")?.addEventListener("click", () => {
    const modal = state.modal;
    if (modal?.kind !== "delete") return;
    deleteVehicle(modal.vehicleId);
    state.modal = null;
    state.formValues = {};
    redraw(container);
  });

  /* Three-dot menu: toggle + click-away backdrop + items. */
  container.querySelectorAll<HTMLButtonElement>(".js-menu-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.id ?? null;
      state.menuVehicleId = state.menuVehicleId === id ? null : id;
      redraw(container);
    });
  });
  container.querySelector<HTMLElement>(".js-menu-backdrop")?.addEventListener("click", () => {
    state.menuVehicleId = null;
    redraw(container);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-menu-edit").forEach((button) => {
    button.addEventListener("click", () => {
      state.modal = { kind: "edit", vehicleId: button.dataset.id ?? "" };
      state.menuVehicleId = null;
      state.formValues = {};
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-menu-delete").forEach((button) => {
    button.addEventListener("click", () => {
      state.modal = { kind: "delete", vehicleId: button.dataset.id ?? "" };
      state.menuVehicleId = null;
      redraw(container);
    });
  });

  // Re-render-safe value capture (decision 31 pattern).
    const modalForm = container.querySelector<HTMLFormElement>("#vehicle-modal-form");
  modalForm?.addEventListener("input", captureValue);
  modalForm?.addEventListener("change", captureValue);

  // Live preview for the optional vehicle image URL.
  const imageInput = container.querySelector<HTMLInputElement>("#vehicle-image-url");
  const previewBox = container.querySelector<HTMLElement>("#vehicle-image-preview");
  const previewImg = container.querySelector<HTMLImageElement>("#vehicle-image-preview-img");
  const previewStatus = container.querySelector<HTMLElement>("#vehicle-image-preview-status");
  const clearImageBtn = container.querySelector<HTMLButtonElement>(".js-clear-vehicle-image");
  const updateImagePreview = (rawUrl: string): void => {
    const url = rawUrl.trim();
    if (url === "") {
      if (previewImg) {
        previewImg.hidden = true;
        previewImg.removeAttribute("src");
      }
      previewBox?.classList.remove("has-image", "is-error");
      if (previewStatus) {
        previewStatus.textContent = t("vehicle.imageUrlPreviewEmpty");
        previewStatus.hidden = false;
      }
      return;
    }
    if (previewImg) {
      previewImg.hidden = false;
      previewImg.src = url;
      previewImg.onload = () => {
        previewBox?.classList.add("has-image");
        previewBox?.classList.remove("is-error");
        if (previewStatus) previewStatus.hidden = true;
      };
      previewImg.onerror = () => {
        previewImg.hidden = true;
        previewBox?.classList.remove("has-image");
        previewBox?.classList.add("is-error");
        if (previewStatus) {
          previewStatus.textContent = t("vehicle.imageUrlPreviewInvalid");
          previewStatus.hidden = false;
        }
      };
    }
  };
  imageInput?.addEventListener("input", () => updateImagePreview(imageInput.value));
  clearImageBtn?.addEventListener("click", () => {
    if (imageInput) {
      imageInput.value = "";
      state.formValues.imageUrl = "";
      updateImagePreview("");
    }
  });
  if (imageInput) updateImagePreview(imageInput.value);
  modalForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitVehicleForm(container, event.currentTarget as HTMLFormElement);
  });
  const mileageForm = container.querySelector<HTMLFormElement>("#mileage-form");
  mileageForm?.addEventListener("input", captureValue);
  mileageForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitMileageForm(container, event.currentTarget as HTMLFormElement);
  });
}

function captureValue(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLSelectElement | null;
  if (!target || !target.name) return;
  state.formValues[target.name] = target.value;
}

/** Permanently removes the vehicle and ALL of its data (cascade). Also
 * clears the default-vehicle preference when it pointed at this car. */
function deleteVehicle(vehicleId: string): void {
  store.update((draft) => {
    draft.vehicles = draft.vehicles.filter((v) => v.id !== vehicleId);
    draft.maintenanceItems = draft.maintenanceItems.filter((item) => item.vehicleId !== vehicleId);
    draft.serviceHistory = draft.serviceHistory.filter((record) => record.vehicleId !== vehicleId);
    draft.reminders = draft.reminders.filter((reminder) => reminder.vehicleId !== vehicleId);
    // Tire data is vehicle-scoped too: remove the tires, their shared events
    // and the per-tire event rows in the same cascade.
    draft.tires = draft.tires.filter((tire) => tire.vehicleId !== vehicleId);
    const eventIds = new Set(
      draft.tireEvents.filter((event) => event.vehicleId === vehicleId).map((event) => event.id),
    );
    draft.tireEvents = draft.tireEvents.filter((event) => event.vehicleId !== vehicleId);
    draft.tireEventItems = draft.tireEventItems.filter((item) => !eventIds.has(item.tireEventId));
    if (draft.settings.defaultVehicleId === vehicleId) {
      const remaining = draft.vehicles.filter((v) => v.id !== vehicleId);
      draft.settings.defaultVehicleId = remaining[0]?.id ?? null;
    }
  });
}

function submitVehicleForm(container: HTMLElement, form: HTMLFormElement): void {
  const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
  const yearRaw = String(data.get("year") ?? "").trim();
  const averageRaw = String(data.get("averageAnnual") ?? "").trim();
  const mileageRaw = String(data.get("mileage") ?? "").trim();
  const imageUrlRaw = String(data.get("imageUrl") ?? "").trim();
  const imageUrl = imageUrlRaw === "" ? null : imageUrlRaw;

  const year = yearRaw === "" ? null : Number(toLatinDigits(yearRaw));
  const average = averageRaw === "" ? null : Number(toLatinDigits(averageRaw));
  // Initial/current mileage: optional — empty keeps it unknown (null).
  const mileage = mileageRaw === "" ? null : Number(toLatinDigits(mileageRaw));

  const errors = validateVehicle({
    name,
    make: "",
    model: "",
    year,
    fuelType: null,
    averageAnnualDistance: average,
    imageUrl,
  });
  const mileageErrors = mileage != null ? validateMileage(mileage) : [];
  if (errors.length > 0 || mileageErrors.length > 0) {
    showFieldErrors(container, [
      ...errors.map((error): [string, string] => [VEHICLE_ERROR_FIELD[error], t(ERROR_KEYS[error])]),
      ...mileageErrors.map((error): [string, string] => ["vehicle-error-mileage", t(ERROR_KEYS[error])]),
    ]);
    return;
  }

  const modal = state.modal;
  const now = new Date().toISOString();
  if (modal?.kind === "edit") {
    const vehicleId = modal.vehicleId;
    state.modal = null;
    state.formValues = {};
    store.update((draft) => {
      const vehicle = draft.vehicles.find((v) => v.id === vehicleId);
      if (!vehicle) return;
      vehicle.name = name;
      vehicle.year = year;
      vehicle.averageAnnualDistance = average;
      vehicle.imageUrl = imageUrl;
      vehicle.updatedAt = now;
      // Only treat the mileage as a new reading when it actually changed.
      if (mileage != null && mileage !== vehicle.currentOdometer) {
        vehicle.currentOdometer = mileage;
        vehicle.odometerUpdatedAt = now;
      }
    });
    return;
  }

  const vehicleId = createId();
  state.modal = null;
  state.formValues = {};
  store.update((draft) => {
    draft.vehicles.push({
      id: vehicleId,
      name,
      make: "",
      model: "",
      year,
      fuelType: null,
      averageAnnualDistance: average,
      imageUrl,
      currentOdometer: mileage,
      odometerUpdatedAt: mileage != null ? now : null,
      createdAt: now,
      updatedAt: now,
    });
    // First/only vehicle becomes the active vehicle automatically.
    if (draft.settings.defaultVehicleId == null || !draft.vehicles.some((v) => v.id === draft.settings.defaultVehicleId)) {
      draft.settings.defaultVehicleId = vehicleId;
    }
  });
}

function submitMileageForm(container: HTMLElement, form: HTMLFormElement): void {
  const modal = state.modal;
  if (modal?.kind !== "mileage") return;
  const data = new FormData(form);
  const raw = String(data.get("mileage") ?? "").trim();
  const value = raw === "" ? null : Number(toLatinDigits(raw));

  const errors = validateMileage(value);
  if (errors.length > 0) {
    const element = container.querySelector<HTMLElement>("#mileage-error");
    if (element) {
      element.textContent = t(ERROR_KEYS[errors[0]]);
      element.hidden = false;
    }
    return;
  }

  const vehicleId = modal.vehicleId;
  state.modal = null;
  state.formValues = {};
  store.update((draft) => {
    const vehicle = draft.vehicles.find((v) => v.id === vehicleId);
    if (!vehicle || value == null) return;
    const now = new Date().toISOString();
    vehicle.currentOdometer = value;
    vehicle.odometerUpdatedAt = now;
    vehicle.updatedAt = now;
  });
}

function showFieldErrors(container: HTMLElement, errors: [string, string][]): void {
  for (const [id, message] of errors) {
    const element = container.querySelector<HTMLElement>(`#${id}`);
    if (element) {
      element.textContent = message;
      element.hidden = false;
    }
  }
}

/** Re-renders without notifying the store (pure view-local transitions). */
function redraw(container: HTMLElement): void {
  container.innerHTML = vehicleViewHtml();
  bind(container);
  applyIcons();
  bindFloatingFields(container);
  alignFabBar();
}
