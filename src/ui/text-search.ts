/** Shared helpers for minimal title-based search. */

export function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("fa");
}

export function matchesTitle(title: unknown, query: unknown): boolean {
  const q = normalizeSearchText(query);
  if (q === "") return true;
  return normalizeSearchText(title).includes(q);
}
