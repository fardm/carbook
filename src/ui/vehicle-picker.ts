import { t } from "../i18n";
import { store } from "../state/store";
import { escHtml } from "./escape";
import { applyIcons } from "./icons";
import { vehicleAvatarHtml } from "./vehicle-avatar";

let vehiclePickerOpen = false;

export function isVehiclePickerOpen(): boolean {
  return vehiclePickerOpen;
}

export function setVehiclePickerOpen(value: boolean): void {
  vehiclePickerOpen = value;
}

export function vehiclePickerHtml(): string {
  const dataset = store.get();
  const hasVehicles = dataset.vehicles.length > 0;
  const activeId = dataset.settings.defaultVehicleId;
  const active = hasVehicles
    ? dataset.vehicles.find((v) => v.id === activeId) ?? dataset.vehicles[0] ?? null
    : null;
  const label = active ? escHtml(active.name) : t("vehicle.selectVehicle");
  return `
    <div class="nav__vehicle-picker ${vehiclePickerOpen ? "is-open" : ""}">
      <button type="button" class="nav__vehicle-picker__trigger js-vehicle-picker-toggle"
        aria-expanded="${vehiclePickerOpen}" aria-haspopup="listbox">
        ${active ? vehicleAvatarHtml(active, { small: true }) : ""}
        <span class="nav__vehicle-picker__label">${label}</span>
        <span class="nav__vehicle-picker__chevron" data-icon="chevron-down" aria-hidden="true"></span>
      </button>
      <div class="nav__vehicle-picker__menu" role="listbox">
        ${hasVehicles
          ? dataset.vehicles
              .map(
                (v) => `
                <button type="button" class="nav__vehicle-picker__option ${v.id === active?.id ? "is-active" : ""}"
                  data-id="${escHtml(v.id)}" role="option" aria-selected="${v.id === active?.id}">
                  ${vehicleAvatarHtml(v, { small: true })}
                  <span class="nav__vehicle-picker__option-name">${escHtml(v.name)}</span>
                </button>`,
              )
              .join("")
          : `<div class="nav__vehicle-picker__empty">${t("vehicle.noVehiclesShort")}</div>`}
        <a class="nav__vehicle-picker__option nav__vehicle-picker__add" href="#/vehicle">
          ${t("vehicle.manageVehicles")}
        </a>
      </div>
    </div>
  `;
}

let documentListenerBound = false;

export function bindVehiclePicker(): void {
  document.querySelectorAll<HTMLButtonElement>(".js-vehicle-picker-toggle").forEach((button) => {
    if (button.dataset.vpBound === "1") return;
    button.dataset.vpBound = "1";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      vehiclePickerOpen = !vehiclePickerOpen;
      const picker = button.closest<HTMLElement>(".nav__vehicle-picker");
      if (picker) {
        picker.classList.toggle("is-open", vehiclePickerOpen);
        button.setAttribute("aria-expanded", String(vehiclePickerOpen));
      }
    });
  });
  document.querySelectorAll<HTMLAnchorElement>(".nav__vehicle-picker__add").forEach((link) => {
    link.addEventListener("click", () => {
      vehiclePickerOpen = false;
      const container = document.getElementById("app-bar-vehicle-picker");
      if (container) {
        container.innerHTML = vehiclePickerHtml();
        applyIcons();
        bindVehiclePicker();
      }
    }, { capture: true });
  });

  document.querySelectorAll<HTMLButtonElement>(".nav__vehicle-picker__option[data-id]").forEach((button) => {
    if (button.dataset.vpBound === "1") return;
    button.dataset.vpBound = "1";
    button.addEventListener("click", () => {
      const id = button.dataset.id ?? null;
      if (id) {
        store.update((draft) => {
          draft.settings.defaultVehicleId = id;
        });
      }
      vehiclePickerOpen = false;
      const picker = button.closest<HTMLElement>(".nav__vehicle-picker");
      picker?.classList.remove("is-open");
    });
  });
  if (!documentListenerBound) {
    documentListenerBound = true;
    document.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".nav__vehicle-picker__add")) {
        vehiclePickerOpen = false;
        const picker = target.closest<HTMLElement>(".nav__vehicle-picker");
        picker?.classList.remove("is-open");
        document.querySelectorAll<HTMLElement>(".nav__vehicle-picker").forEach((p) => p.classList.remove("is-open"));
        return;
      }
      if (!target?.closest(".nav__vehicle-picker")) {
        if (vehiclePickerOpen) {
          vehiclePickerOpen = false;
          document.querySelectorAll<HTMLElement>(".nav__vehicle-picker").forEach((p) => p.classList.remove("is-open"));
        }
      }
    });
  }
}

export function renderVehiclePickerInto(container: HTMLElement): void {
  // helper not needed
  void container;
  void applyIcons;
}