import { t } from "./i18n";
import { applyIcons } from "./ui/icons";
import {
  navRoutes,
  parseHash,
  type RouteId,
} from "./ui/router";
import { registerThemeSync } from "./ui/theme";
import {
  navAccountItemHtml,
  onNavAccountClicked,
  closeAccountModal,
} from "./ui/account";
import { mountNavDrawer, openNavDrawer } from "./ui/nav-drawer";
import { mountMoreSheet, openMoreSheet } from "./ui/nav-more-sheet";
import { auth } from "./supabase/auth";
import { initializeDataSource } from "./supabase/data-source";
import { renderView } from "./views";
import {
  advanceRecurringReminders,
  ensureServiceWorkerRegistered,
  runReminderCheck,
} from "./domain/reminder-checker";
import { store } from "./state/store";
import {
  WRITE_ERROR_EVENT,
  isAuthRequiredError,
  isSessionExpiredError,
} from "./persistence/write-errors";

import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/components.css";

import { vehiclePickerHtml, bindVehiclePicker } from "./ui/vehicle-picker";

function renderNav(): void {
  const nav = document.getElementById("app-nav");
  if (!nav) return;
  const vehicleRoutes = navRoutes.filter((r) =>
    ["maintenance", "repairs", "tires", "reminders", "expenses"].includes(r.id),
  );
  const generalRoutes = navRoutes.filter((r) => ["settings"].includes(r.id));
  const routeItem = (route: (typeof navRoutes)[number]) => `
    <a class="nav__item" href="#${route.hash}" data-route="${route.id}">
      <span data-icon="${route.icon}"></span>
      <span>${t(`nav.${route.id}` as const)}</span>
    </a>`;
  nav.innerHTML = `
    <div class="nav__sections">
      <section class="nav__section">
        <div class="nav__list nav__list--desktop">
          ${vehicleRoutes.map(routeItem).join("")}
        </div>
      </section>
      <section class="nav__section nav__section--general">
        <div class="nav__list nav__list--desktop">
          ${generalRoutes.map(routeItem).join("")}
          ${navAccountItemHtml()}
        </div>
      </section>
    </div>
    <div class="nav__list nav__list--mobile nav__list">
      ${navRoutes
        .map(
          (route) => `
            <a class="nav__item" href="#${route.hash}" data-route="${route.id}">
              <span data-icon="${route.icon}"></span>
              <span>${t(`nav.${route.id}` as const)}</span>
            </a>
          `,
        )
        .join("")}
      ${navAccountItemHtml()}
      <button type="button" class="nav__item nav__item--more js-nav-more"
        aria-label="${t("nav.more")}">
        <span data-icon="more-horizontal"></span>
        <span>${t("nav.more")}</span>
      </button>
    </div>
  `;
  applyIcons();
  bindVehiclePicker();
  // Keep the desktop vehicle picker in sync with store changes (add/delete/active).
  store.subscribe(() => {
    const pickers = Array.from(document.querySelectorAll<HTMLElement>(".nav__vehicle-picker"));
    if (pickers.length > 0) {
      pickers.forEach((picker) => {
        picker.outerHTML = vehiclePickerHtml();
      });
      applyIcons();
      bindVehiclePicker();
    }
  });
  // Mobile-only slide-in menu with the full navigation list (no-op on desktop,
  // where CSS hides it).
  mountNavDrawer();
  // Vehicle picker in the desktop header (hidden on mobile).
  const headerPicker = document.getElementById("app-bar-vehicle-picker");
  if (headerPicker) {
    headerPicker.innerHTML = vehiclePickerHtml();
    applyIcons();
    bindVehiclePicker();
  }
  // Bottom sheet for the mobile «بیشتر» menu.
  mountMoreSheet();
}

/** Fills the mobile header and desktop sidebar brand (main title +
 * subtitle) from the shared catalog. */
function setAppTitles(): void {
  const pairs: Array<[string | null, string | null]> = [
    ["app-title", "app-subtitle"],
    ["nav-brand-title", "nav-brand-subtitle"],
  ];
  for (const [titleId, subtitleId] of pairs) {
    const titleEl = titleId ? document.getElementById(titleId) : null;
    const subtitleEl = subtitleId ? document.getElementById(subtitleId) : null;
    if (titleEl) titleEl.textContent = t("app.title");
    if (subtitleEl) subtitleEl.textContent = t("app.subtitle");
  }
}

/**
 * Routes that moved into the mobile «بیشتر» drawer. On the bottom bar their
 * entry is hidden, so the بیشتر button carries the active state instead.
 */
const DRAWER_ONLY_ROUTES: readonly RouteId[] = ["tires", "settings", "expenses", "account"];

function setActiveNav(routeId: RouteId): void {
  document.querySelectorAll<HTMLElement>(".nav__item").forEach((item) => {
    if (item.dataset.route === routeId) {
      item.setAttribute("aria-current", "page");
    } else {
      item.removeAttribute("aria-current");
    }
  });
  // The بیشتر button stands in for the routes that live in the drawer.
  document.querySelectorAll<HTMLElement>(".js-nav-more").forEach((item) => {
    if (DRAWER_ONLY_ROUTES.includes(routeId)) {
      item.setAttribute("aria-current", "page");
    } else {
      item.removeAttribute("aria-current");
    }
  });
}

let disposeView: (() => void) | undefined;

function render(): void {
  const routeId = parseHash(window.location.hash);
  const container = document.getElementById("app-content");
  if (!container) return;
  // Leave the previous view: unsubscribe it from the store before swapping.
  disposeView?.();
  disposeView = renderView(routeId, container) ?? undefined;
  setActiveNav(routeId);
  applyIcons();
}


/** Re-renders ONLY the navigation (auth state changes the account item;
 * routes never change). Cheaper than renderNav + keeps the current page
 * intact. */
function refreshNavAccountItem(): void {
  const nav = document.getElementById("app-nav");
  if (!nav) return;
  const accountItems = nav.querySelectorAll(".nav__item--account");
  if (accountItems.length === 0) return;
  accountItems.forEach((accountItem) => {
    accountItem.outerHTML = navAccountItemHtml();
  });
  applyIcons();
  // The drawer shows the same account entry; refresh its label too.
  mountNavDrawer();
  mountMoreSheet();
}

/** Wires the hamburger button (mobile) to open the nav drawer. */
function bindHamburger(): void {
  document.querySelectorAll<HTMLElement>(".js-hamburger").forEach((button) => {
    button.addEventListener("click", () => openNavDrawer());
  });
}

/** Wires the account nav button: authenticated → Account page, guest →
 * login/signup modal (see ui/account.ts). */
function bindNavAccount(): void {
  const nav = document.getElementById("app-nav");
  if (!nav) return;
  nav.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest(".js-nav-account")) {
      onNavAccountClicked();
    }
    if (target.closest(".js-nav-more")) {
      openMoreSheet();
    }
  });
}

/** Runs `fn` now if the document already finished loading; otherwise on load.
 * Installed Android PWAs often restore with readyState already "complete",
 * so a bare window "load" listener would never fire. */
function onDocumentLoad(fn: () => void): void {
  if (document.readyState === "complete") {
    fn();
  } else {
    window.addEventListener("load", fn, { once: true });
  }
}

/** Shows the shared toast; a failed background write must never be silent. */
function showToast(message: string): void {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4000);
}

function boot(): void {
  // A data write that the backend rejected (network, RLS, constraint, expired
  // session, or guest mode) reaches the user here instead of being swallowed.
  window.addEventListener(WRITE_ERROR_EVENT, (event) => {
    const error = (event as CustomEvent).detail;
    if (isAuthRequiredError(error)) {
      // Guest writes are blocked by disabled controls; never pop the login
      // modal or a toast automatically.
      return;
    }
    showToast(
      t(isSessionExpiredError(error) ? "account.errors.sessionExpired" : "common.saveFailed"),
    );
  });
  registerThemeSync();
  renderNav();
  setAppTitles();
  bindNavAccount();
  bindHamburger();
  render();
  window.addEventListener("hashchange", render);
  registerServiceWorker();

  // Account boot: restore the session, route the data layer to Supabase (or
  // the read-only guest repository when signed out), and keep the nav's
  // account item in sync. The initial render above painted the guest view;
  // once the data layer is ready the views re-render from the Supabase dataset.
  void initializeDataSource().then(() => {
    refreshNavAccountItem();
    // Reminder checks WRITE through the store, so they must only run after
    // the active backend has hydrated (authenticated users only).
    registerReminderChecks();
    // Any later login/logout also updates the nav entry immediately, and a
    // logout while the Account page is open closes any modal remnants.
    auth.subscribe((user) => {
      refreshNavAccountItem();
      if (!user) closeAccountModal();
    });
    // Re-render the active view with the settled backend data.
    render();
  });
}

/**
 * Runs the reminder checker when the app becomes active. Never requests
 * notification permission — that only happens from an explicit user gesture
 * (permission modal Enable / Settings enable button).
 */
function registerReminderChecks(): void {
  const run = (): void => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      void store
        .commit((draft) => {
          advanceRecurringReminders(draft, today);
        })
        .then(() => runReminderCheck(store.get(), today))
        .catch(() => undefined);
    } catch {
      /* a failed check must never break boot / resume */
    }
  };
  onDocumentLoad(run);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") run();
  });
}

/**
 * Registers the offline service worker (§44). Production builds only — the
 * Vite dev server serves source modules and must never be cached. Must also
 * run when the document is already complete (installed PWA warm start),
 * otherwise Android never gets a worker and cannot show notifications.
 */
function registerServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  if (!("serviceWorker" in navigator)) return;
  onDocumentLoad(() => {
    void ensureServiceWorkerRegistered().catch(() => {
      console.warn("[pwa] Service worker registration failed.");
    });
  });
}

boot();
