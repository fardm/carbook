import { t } from "../i18n";
import { hashFor } from "../ui/router";
import { applyIcons } from "../ui/icons";

const homeCards: { route: Parameters<typeof hashFor>[0]; icon: string; labelKey: string }[] = [
  { route: "vehicle", icon: "car-front", labelKey: "nav.vehicle" },
  { route: "maintenance", icon: "shield-check", labelKey: "nav.maintenance" },
  { route: "repairs", icon: "wrench", labelKey: "nav.repairs" },
  { route: "tires", icon: "tire", labelKey: "nav.tires" },
  { route: "reminders", icon: "bell", labelKey: "nav.reminders" },
  { route: "expenses", icon: "banknote", labelKey: "nav.expenses" },
  { route: "settings", icon: "settings", labelKey: "nav.settings" },
  { route: "account", icon: "circle-user-round", labelKey: "nav.account" },
];

export function renderHome(container: HTMLElement): () => void {
  const cards = homeCards
    .map(
      (card) => `
        <a class="home-card" href="${hashFor(card.route)}">
          <span class="home-card__icon" data-icon="${card.icon}"></span>
          <span class="home-card__title">${t(card.labelKey as any)}</span>
        </a>`,
    )
    .join("");

  container.innerHTML = `
    <section class="home-view">
      <h1 class="view-title">${t("view.home.title")}</h1>
      <div class="home-grid">${cards}</div>
    </section>
  `;
  applyIcons();
  return () => {};
}
