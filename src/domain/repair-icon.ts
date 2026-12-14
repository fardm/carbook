import { catalogEntry } from "../catalog/catalog";
import type { Repair } from "./types";

/** Canonical icon resolution for repair titles. Mirrors service-icon.ts. */
export function canonicalIconForRepairCatalogId(catalogId: string | null | undefined): string | null {
  if (catalogId == null) return null;
  return catalogEntry(catalogId)?.icon ?? null;
}

export function resolveRepairIcon(repair: Pick<Repair, "catalogId" | "icon">): string {
  const canonical = canonicalIconForRepairCatalogId(repair.catalogId);
  return canonical ?? repair.icon;
}