/**
 * Pure data processing for the expense analysis charts.
 *
 * All inputs come from `extractExpenses()` (the same source the table uses),
 * so the charts cover every recorded expense type: service, repair, tire and
 * other. No I/O and no DOM here — only filtering, time bucketing, and
 * category aggregation, which keeps the charts independent and testable.
 */

import type { Expense, ExpenseType } from "./expenses";
import { addDays, addMonths, parseIso, toIso, todayIso } from "./calendar/dates";

export type ChartRange = "1m" | "3m" | "6m" | "1y" | "all";

export const CHART_RANGES: readonly ChartRange[] = ["1m", "3m", "6m", "1y", "all"];

export type TrendGranularity = "day" | "week" | "month" | "year";

export interface TrendBucket {
  /** Stable key (bucket start date). */
  key: string;
  start: string;
  end: string;
  total: number;
  items: Expense[];
}

export interface TrendSeries {
  granularity: TrendGranularity;
  buckets: TrendBucket[];
  total: number;
  itemCount: number;
}

export interface CategoryDefinition {
  type: ExpenseType;
  label: string;
  icon: string;
}

export interface CategorySlice extends CategoryDefinition {
  amount: number;
  percent: number;
  count: number;
  items: Expense[];
}

export const EXPENSE_CATEGORIES: readonly CategoryDefinition[] = [
  { type: "service", label: "سرویس", icon: "shield-check" },
  { type: "repair", label: "تعمیر", icon: "wrench" },
  { type: "tire", label: "لاستیک", icon: "tire" },
  { type: "other", label: "سایر هزینه‌ها", icon: "shapes" },
];

function earliestAndLatest(items: Expense[]): { earliest: string | null; latest: string | null } {
  let earliest: string | null = null;
  let latest: string | null = null;
  for (const item of items) {
    if (!earliest || item.date < earliest) earliest = item.date;
    if (!latest || item.date > latest) latest = item.date;
  }
  return { earliest, latest };
}

function rangeStart(range: ChartRange, today: string, earliest: string | null): string {
  switch (range) {
    case "1m":
      return addMonths(today, -1);
    case "3m":
      return addMonths(today, -3);
    case "6m":
      return addMonths(today, -6);
    case "1y":
      return addMonths(today, -12);
    case "all":
      return earliest && earliest < today ? earliest : today;
  }
}

/** Expenses inside the selected chart range (start bound matches the table
 * range logic; future-dated expenses stay visible). */
export function filterExpensesByChartRange(
  items: Expense[],
  range: ChartRange,
  today: string = todayIso(),
): Expense[] {
  if (items.length === 0) return [];
  const { earliest, latest } = earliestAndLatest(items);
  const start = rangeStart(range, today, earliest);
  const end = latest && latest > today ? latest : today;
  return items.filter((item) => item.date >= start && item.date <= end);
}

function monthIndex(iso: string): number {
  const parts = parseIso(iso);
  if (!parts) return 0;
  return parts.year * 12 + (parts.month - 1);
}

function granularityFor(range: ChartRange, start: string, end: string): TrendGranularity {
  if (range === "1m") return "day";
  if (range === "3m") return "week";
  if (range === "6m" || range === "1y") return "month";
  const spanMonths = monthIndex(end) - monthIndex(start) + 1;
  return spanMonths > 36 ? "year" : "month";
}

function buildBuckets(
  range: ChartRange,
  start: string,
  end: string,
): { granularity: TrendGranularity; buckets: TrendBucket[] } {
  const granularity = granularityFor(range, start, end);
  const buckets: TrendBucket[] = [];
  const push = (key: string, bucketStart: string, bucketEnd: string): void => {
    buckets.push({ key, start: bucketStart, end: bucketEnd, total: 0, items: [] });
  };

  if (granularity === "day") {
    let cursor = start;
    let guard = 0;
    while (cursor <= end && guard < 400) {
      push(cursor, cursor, cursor);
      cursor = addDays(cursor, 1);
      guard += 1;
    }
  } else if (granularity === "week") {
    let cursor = start;
    let guard = 0;
    while (cursor <= end && guard < 200) {
      let bucketEnd = addDays(cursor, 6);
      if (bucketEnd > end) bucketEnd = end;
      push(cursor, cursor, bucketEnd);
      cursor = addDays(bucketEnd, 1);
      guard += 1;
    }
  } else if (granularity === "month") {
    const first = monthIndex(start);
    const last = monthIndex(end);
    for (let m = first; m <= last; m += 1) {
      const year = Math.floor(m / 12);
      const month = (m % 12) + 1;
      const monthStart = toIso(year, month, 1);
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const monthEnd = toIso(year, month, lastDay);
      const bucketStart = monthStart < start ? start : monthStart;
      const bucketEnd = monthEnd > end ? end : monthEnd;
      push(monthStart, bucketStart, bucketEnd);
    }
  } else {
    const startYear = parseIso(start)?.year ?? 0;
    const endYear = parseIso(end)?.year ?? 0;
    for (let year = startYear; year <= endYear; year += 1) {
      const yearStart = toIso(year, 1, 1);
      const yearEnd = toIso(year, 12, 31);
      const bucketStart = yearStart < start ? start : yearStart;
      const bucketEnd = yearEnd > end ? end : yearEnd;
      push(yearStart, bucketStart, bucketEnd);
    }
  }

  return { granularity, buckets };
}

/** Builds the time series for the trend chart. Buckets cover the whole
 * selected range (including periods with no expense, which stay at 0). */
export function buildTrendSeries(
  items: Expense[],
  range: ChartRange,
  today: string = todayIso(),
): TrendSeries {
  const filtered = filterExpensesByChartRange(items, range, today);
  const { earliest, latest } = earliestAndLatest(items);
  const start = rangeStart(range, today, earliest);
  const end = latest && latest > today ? latest : today;

  if (filtered.length === 0) {
    return {
      granularity: granularityFor(range, start, start),
      buckets: [],
      total: 0,
      itemCount: 0,
    };
  }

  const { granularity, buckets } = buildBuckets(range, start, end);
  let total = 0;
  for (const item of filtered) {
    const bucket = buckets.find((b) => item.date >= b.start && item.date <= b.end);
    if (!bucket) continue;
    bucket.items.push(item);
    bucket.total += Math.max(0, item.amount);
    total += Math.max(0, item.amount);
  }

  return { granularity, buckets, total, itemCount: filtered.length };
}

/** Splits the filtered expenses into the four fixed categories, with amounts,
 * counts and percentages computed only from those real expenses. */
export function buildCategoryBreakdown(items: Expense[]): CategorySlice[] {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.amount), 0);
  return EXPENSE_CATEGORIES.map((definition) => {
    const list = items.filter((item) => item.type === definition.type);
    const amount = list.reduce((sum, item) => sum + Math.max(0, item.amount), 0);
    return {
      ...definition,
      amount,
      percent: total > 0 ? (amount / total) * 100 : 0,
      count: list.length,
      items: [...list].sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0)),
    };
  });
}
