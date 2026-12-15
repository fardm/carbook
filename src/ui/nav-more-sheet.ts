import { t } from "../i18n";
import { applyIcons } from "./icons";
import { navRoutes } from "./router";
import { navAccountItemHtml, onNavAccountClicked } from "./account";

const SHEET_ID = "nav-more-sheet";

function sheetContentHtml(): string {
  const routeIds = ["reminders", "expenses", "settings"] as const;
  const routes = navRoutes.filter((r) => routeIds.includes(r.id as any));
  const routeItem = (route: (typeof navRoutes)[number]) => `
    <a class="nav-more-sheet__item" href="#${route.hash}" data-route="${route.id}">
      <span data-icon="${route.icon}"></span>
      <span>${t(`nav.${route.id}` as const)}</span>
    </a>`;
  return `
    <div class="nav-more-sheet__scrim js-sheet-close" aria-hidden="true"></div>
    <div class="nav-more-sheet__panel" role="dialog" aria-modal="true" aria-label="${t("nav.more")}">
      <div class="nav-more-sheet__handle" aria-hidden="true"></div>
      <div class="nav-more-sheet__list">
        ${routes.map(routeItem).join("")}
        ${navAccountItemHtml()}
      </div>
    </div>
  `;
}

function ensureSheet(): HTMLElement {
  let sheet = document.getElementById(SHEET_ID);
  if (sheet) return sheet;
  sheet = document.createElement("div");
  sheet.id = SHEET_ID;
  sheet.className = "nav-more-sheet";
  sheet.innerHTML = sheetContentHtml();
  sheet.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest(".js-sheet-close")) {
      closeMoreSheet();
      return;
    }
    if (target.closest(".js-nav-account")) {
      closeMoreSheet();
      onNavAccountClicked();
      return;
    }
    if (target.closest("a.nav-more-sheet__item")) closeMoreSheet();
  });
  document.body.appendChild(sheet);
  return sheet;
}

export function mountMoreSheet(): void {
  const sheet = ensureSheet();
  sheet.innerHTML = sheetContentHtml();
  applyIcons();
}

export function openMoreSheet(): void {
  const sheet = ensureSheet();
  sheet.classList.add("nav-more-sheet--open");
  document.body.classList.add("nav-more-sheet-open");
}

export function closeMoreSheet(): void {
  const sheet = document.getElementById(SHEET_ID);
  if (!sheet) return;
  sheet.classList.remove("nav-more-sheet--open");
  document.body.classList.remove("nav-more-sheet-open");
}