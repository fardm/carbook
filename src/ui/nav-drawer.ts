import { t } from "../i18n";
import { applyIcons } from "./icons";
import { navRoutes } from "./router";
import { navAccountItemHtml, onNavAccountClicked } from "./account";
import { vehiclePickerHtml, bindVehiclePicker } from "./vehicle-picker";

const DRAWER_ID = "nav-drawer";

function drawerContentHtml(): string {
  const vehicleRoutes = navRoutes.filter((r) =>
    ["maintenance", "repairs", "tires", "reminders", "expenses"].includes(r.id),
  );
  const generalRoutes = navRoutes.filter((r) => ["settings"].includes(r.id));
  const routeItem = (route: (typeof navRoutes)[number]) => `
    <a class="nav__item" href="#${route.hash}" data-route="${route.id}">
      <span data-icon="${route.icon}"></span>
      <span>${t(`nav.${route.id}` as const)}</span>
    </a>`;
  return `
    <div class="nav-drawer__scrim js-drawer-close" aria-hidden="true"></div>
    <aside class="nav-drawer__panel" role="dialog" aria-modal="true" aria-label="منو">
      <div class="nav-drawer__head nav-drawer__head--minimal">
        <button type="button" class="icon-btn js-drawer-close" aria-label="${t("common.close")}">
          <span data-icon="x"></span>
        </button>
      </div>
      <div class="nav-drawer__picker">
        ${vehiclePickerHtml()}
      </div>
      <div class="nav-drawer__sections-scroll">
        <div class="nav__sections">
          <section class="nav__section">
            <div class="nav__list nav__list--drawer">
              ${vehicleRoutes.map(routeItem).join("")}
            </div>
          </section>
          <section class="nav__section nav__section--general">
            <div class="nav__list nav__list--drawer">
              ${generalRoutes.map(routeItem).join("")}
              ${navAccountItemHtml()}
            </div>
          </section>
        </div>
      </div>
    </aside>
  `;
}

function ensureDrawer(): HTMLElement {
  let drawer = document.getElementById(DRAWER_ID);
  if (drawer) return drawer;

  drawer = document.createElement("div");
  drawer.id = DRAWER_ID;
  drawer.className = "nav-drawer";
  drawer.innerHTML = drawerContentHtml();
  drawer.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest(".js-drawer-close")) {
      closeNavDrawer();
      return;
    }
    if (target.closest(".js-nav-account")) {
      closeNavDrawer();
      onNavAccountClicked();
      return;
    }
    if (target.closest("a.nav__item")) closeNavDrawer();
    // keep picker open/close handling via bindVehiclePicker
  });
  drawer.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeNavDrawer();
  });
  document.body.appendChild(drawer);
  return drawer;
}

export function mountNavDrawer(): void {
  const drawer = ensureDrawer();
  drawer.innerHTML = drawerContentHtml();
  applyIcons();
  bindVehiclePicker();
}

export function openNavDrawer(): void {
  const drawer = document.getElementById(DRAWER_ID);
  if (!drawer) return;
  drawer.classList.add("nav-drawer--open");
  document.body.classList.add("nav-drawer-open");
}

export function closeNavDrawer(): void {
  const drawer = document.getElementById(DRAWER_ID);
  if (!drawer) return;
  drawer.classList.remove("nav-drawer--open");
  document.body.classList.remove("nav-drawer-open");
}