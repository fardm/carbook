/**
 * Mobile "بیشتر" drawer.
 *
 * The mobile bottom bar keeps four entries: خودروها، سرویس‌ها، یادآوری‌ها and
 * بیشتر. The بیشتر button slides a panel in from the physical LEFT side with
 * every navigation entry in the same order as the desktop dashboard:
 * خودروها، سرویس‌ها، لاستیک‌ها، یادآوری‌ها، تنظیمات، ورود / ثبت‌نام.
 *
 * The panel reuses the shared .nav__item markup, so labels, icons, active
 * state (set by main.ts setActiveNav) and the account click behaviour stay in
 * one place. Desktop never shows it (CSS hides the whole drawer at >=900px).
 */

import { t } from "../i18n";
import { applyIcons } from "./icons";
import { navRoutes } from "./router";
import { navAccountItemHtml, onNavAccountClicked } from "./account";

const DRAWER_ID = "nav-drawer";

function drawerContentHtml(): string {
  const items = navRoutes
    .map(
      (route) => `
        <a class="nav__item" href="#${route.hash}" data-route="${route.id}">
          <span data-icon="${route.icon}"></span>
          <span>${t(`nav.${route.id}` as const)}</span>
        </a>
      `,
    )
    .join("");
  return `
    <div class="nav-drawer__scrim js-drawer-close" aria-hidden="true"></div>
    <aside class="nav-drawer__panel" role="dialog" aria-modal="true" aria-label="${t("nav.more")}">
      <div class="nav-drawer__head">
        <span class="nav-drawer__title">${t("nav.more")}</span>
        <button type="button" class="icon-btn js-drawer-close" aria-label="${t("common.close")}">
          <span data-icon="x"></span>
        </button>
      </div>
      <nav class="nav-drawer__list">
        ${items}
        ${navAccountItemHtml()}
      </nav>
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
    // Outside click (scrim) and the × button both dismiss the panel.
    if (target.closest(".js-drawer-close")) {
      closeNavDrawer();
      return;
    }
    if (target.closest(".js-nav-account")) {
      closeNavDrawer();
      onNavAccountClicked();
      return;
    }
    // Choosing a route closes the panel; the anchor does the navigation.
    if (target.closest("a.nav__item")) closeNavDrawer();
  });
  drawer.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeNavDrawer();
  });
  document.body.appendChild(drawer);
  return drawer;
}

/** Renders (or re-renders) the drawer content; call after auth changes. */
export function mountNavDrawer(): void {
  const drawer = ensureDrawer();
  drawer.innerHTML = drawerContentHtml();
  applyIcons();
}

export function openNavDrawer(): void {
  const drawer = document.getElementById(DRAWER_ID);
  if (!drawer) return;
  // CSS handles visibility + the slide transition; no display switch, so the
  // open state is applied synchronously (works even in a throttled tab).
  drawer.classList.add("nav-drawer--open");
  drawer.querySelector<HTMLElement>(".js-drawer-close")?.focus();
}

export function closeNavDrawer(): void {
  const drawer = document.getElementById(DRAWER_ID);
  if (!drawer) return;
  drawer.classList.remove("nav-drawer--open");
}
