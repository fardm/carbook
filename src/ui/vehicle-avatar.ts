import type { Vehicle } from "../domain/types";
import { escHtml } from "./escape";

export function vehicleAvatarHtml(
  vehicle: Vehicle | null | undefined,
  options: { row?: boolean; small?: boolean } = {},
): string {
  const sizeClass = options.row ? "vehicle-avatar--row" : options.small ? "vehicle-avatar--sm" : "";
  const url = vehicle?.imageUrl?.trim() ?? "";
  if (url !== "") {
    return `
      <span class="vehicle-avatar ${sizeClass} vehicle-avatar--image">
        <img class="vehicle-avatar__img" src="${escHtml(url)}" alt="" loading="lazy"
          onerror="this.style.display='none'; this.parentElement?.classList.add('is-fallback');" />
        <span class="vehicle-avatar__fallback" data-icon="car" aria-hidden="true"></span>
      </span>
    `;
  }
  return `
    <span class="vehicle-avatar ${sizeClass} vehicle-avatar--icon">
      <span data-icon="car" aria-hidden="true"></span>
    </span>
  `;
}