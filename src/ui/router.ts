/**
 * Minimal hash-based router.
 *
 * URLs look like `#/vehicle`, `#/services`, … which keeps the app hostable
 * on any static server (including GitHub Pages) with zero server-side
 * configuration.
 *
 * - Detail hashes `#/maintenance/<itemId>` keep the "maintenance" route so
 *   the bottom nav stays on سرویس ها; the item id is read separately via
 *   `maintenanceItemIdFromHash`.
 * - The services page accepts `#/maintenance?vehicle=<id>` to pre-select a
 *   vehicle (used by سرویس ها buttons on vehicle cards); read via
 *   `servicesVehicleIdFromHash`.
 *
 * Note: the hash path for the services page stays "/maintenance" (historic
 * route id) so old detail links keep working; only the visible label and
 * page title are "سرویس ها".
 */

/** Matches `#/maintenance/<id>` (single path segment after the view). */
const MAINTENANCE_DETAIL_RE = /^\/maintenance\/([^/]+)$/;
const REPAIR_DETAIL_RE = /^\/repairs\/([^/]+)$/;
const TIRE_DETAIL_RE = /^\/tires\/([^/]+)$/;

export type RouteId =
  | "home"
  | "maintenance"
  | "repairs"
  | "vehicle"
  | "tires"
  | "reminders"
  | "expenses"
  | "settings"
  | "account";

export interface RouteDef {
  id: RouteId;
  /** Hash fragment without the leading "#", e.g. "/vehicle". */
  hash: string;
  /** Lucide icon name for the navigation item. */
  icon: string;
}

/**
 * The four bottom-nav routes plus the Account page. The account route is a
 * REAL route (deep-linkable, survives refresh) but never appears in the
 * bottom nav — it is reached through the account nav entry (see main.ts),
 * which is a button, not a route link.
 */
export const routes: readonly RouteDef[] = [
  { id: "home", hash: "/home", icon: "home" },
  { id: "vehicle", hash: "/vehicle", icon: "car-front" },
  { id: "maintenance", hash: "/maintenance", icon: "shield-check" },
  { id: "repairs", hash: "/repairs", icon: "wrench" },
  { id: "tires", hash: "/tires", icon: "tire" },
  { id: "reminders", hash: "/reminders", icon: "bell" },
  { id: "expenses", hash: "/expenses", icon: "banknote" },
  { id: "settings", hash: "/settings", icon: "settings" },
  { id: "account", hash: "/account", icon: "circle-user-round" },
];

/**
 * The routes listed in the bottom navigation (mobile) / sidebar (desktop).
 * The Account page is a real route but is NOT listed here: its nav entry is
 * the always-visible account button (see ui/account.ts), which either opens
 * the login/signup modal (guest) or navigates here (authenticated).
 */
export const navRoutes: readonly RouteDef[] = routes.filter((route) => route.id !== "account");

/** The Vehicles page is the first/default page after login. */
export const DEFAULT_ROUTE: RouteId = "vehicle";

/** The path portion of a hash (query string stripped), e.g. "/maintenance". */
function pathOf(hash: string): string {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  return cleaned.split("?")[0];
}

/** Parses a location.hash value into a route id, falling back to the default. */
export function parseHash(hash: string): RouteId {
  const path = pathOf(hash);
  const match = routes.find((route) => route.hash === path);
  if (match) return match.id;
  // Detail sub-hash of a view: same route (nav stays highlighted).
  if (MAINTENANCE_DETAIL_RE.test(path)) return "maintenance";
  if (REPAIR_DETAIL_RE.test(path)) return "repairs";
  if (TIRE_DETAIL_RE.test(path)) return "tires";
  return DEFAULT_ROUTE;
}

/** The tire id from `#/tires/<id>`; null for every other hash. */
export function tireIdFromHash(hash: string): string | null {
  const match = TIRE_DETAIL_RE.exec(pathOf(hash));
  return match ? decodeURIComponent(match[1]) : null;
}

/** Detail hash for one tire: `#/tires/<id>`. */
export function tireDetailHash(tireId: string): string {
  return `#/tires/${encodeURIComponent(tireId)}`;
}

/**
 * Extracts the item id from a maintenance detail hash like
 * `#/maintenance/<itemId>`; returns null for non-detail hashes.
 */
export function maintenanceItemIdFromHash(hash: string): string | null {
  const match = MAINTENANCE_DETAIL_RE.exec(pathOf(hash));
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Extracts the vehicle id from `#/maintenance?vehicle=<id>`; null when the
 * hash is not a services-page hash with a vehicle param.
 */
export function servicesVehicleIdFromHash(hash: string): string | null {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const [path, query] = cleaned.split("?");
  if (path !== "/maintenance") return null;
  const id = query != null ? new URLSearchParams(query).get("vehicle") : null;
  return id ? decodeURIComponent(id) : null;
}

/** Generic query-param reader for view hashes like `#/reminders?vehicle=…`. */
function hashQueryParam(hash: string, path: string, param: string): string | null {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const [hashPath, query] = cleaned.split("?");
  if (hashPath !== path) return null;
  const value = query != null ? new URLSearchParams(query).get(param) : null;
  return value ? decodeURIComponent(value) : null;
}

/**
 * Extracts the vehicle id from `#/reminders?vehicle=<id>` (used by the
 * service → reminder flow); null when absent.
 */
export function remindersVehicleIdFromHash(hash: string): string | null {
  return hashQueryParam(hash, "/reminders", "vehicle");
}

/**
 * Extracts the service (maintenance item) id from
 * `#/reminders?service=<id>` — the service page's یادآوری action. The
 * reminders view opens the service-synchronized add form for that service
 * (or its existing synced reminder's edit form).
 */
export function remindersServiceIdFromHash(hash: string): string | null {
  return hashQueryParam(hash, "/reminders", "service");
}

/**
 * Extracts a reminder id from `#/reminders?edit=<id>` — opens that
 * reminder's edit form (used by the service page's یادآوری action for
 * reminders that already exist).
 */
export function remindersEditIdFromHash(hash: string): string | null {
  return hashQueryParam(hash, "/reminders", "edit");
}

/**
 * Extracts a reminder id from `#/reminders?focus=<id>` — the reminders
 * index opens scrolled to that reminder's card with a temporary highlight
 * (service page status label / "View" action). No form is opened.
 */
export function remindersFocusIdFromHash(hash: string): string | null {
  return hashQueryParam(hash, "/reminders", "focus");
}

/**
 * Extracts the tire id from `#/reminders?tire=<id>` — the tire page's
 * یادآوری action. The general reminder form opens prefilled and the saved
 * reminder keeps its link to that tire.
 */
export function remindersTireIdFromHash(hash: string): string | null {
  return hashQueryParam(hash, "/reminders", "tire");
}

/** The reminders-page hash with query params (skips null/empty values). */
export function remindersHash(params: {
  vehicle?: string | null;
  service?: string | null;
  edit?: string | null;
  focus?: string | null;
  tire?: string | null;
}): string {
  const query = new URLSearchParams();
  if (params.vehicle) query.set("vehicle", params.vehicle);
  if (params.service) query.set("service", params.service);
  if (params.edit) query.set("edit", params.edit);
  if (params.focus) query.set("focus", params.focus);
  if (params.tire) query.set("tire", params.tire);
  const qs = query.toString();
  return qs ? `#/reminders?${qs}` : "#/reminders";
}

export function routeFor(id: RouteId): RouteDef {
  const route = routes.find((r) => r.id === id);
  if (!route) throw new Error(`Unknown route: ${id}`);
  return route;
}

export function hashFor(id: RouteId): string {
  return `#${routeFor(id).hash}`;
}

/** The detail hash for an item: `#/maintenance/<itemId>`. */
export function maintenanceDetailHash(itemId: string): string {
  return `#/maintenance/${encodeURIComponent(itemId)}`;
}

export function repairIdFromHash(hash: string): string | null {
  const match = REPAIR_DETAIL_RE.exec(pathOf(hash));
  return match ? decodeURIComponent(match[1]) : null;
}

export function repairDetailHash(repairId: string): string {
  return `#/repairs/${encodeURIComponent(repairId)}`;
}
