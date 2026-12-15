/**
 * Rendering + interaction for the two expense analysis tabs:
 *  - «روند هزینه»: interactive line chart (SVG, no chart dependency)
 *  - «تفکیک هزینه»: interactive donut chart + category details
 */

import type { Expense, ExpenseType } from "../domain/expenses";
import {
  CHART_RANGES,
  buildCategoryBreakdown,
  buildTrendSeries,
  filterExpensesByChartRange,
  type ChartRange,
  type TrendBucket,
  type TrendGranularity,
} from "../domain/expense-charts";
import { todayIso } from "../domain/calendar/dates";
import { escHtml } from "../ui/escape";
import { faNum, formatDate } from "../ui/format";

const RANGE_LABELS: Record<ChartRange, string> = {
  "1m": "یک ماه",
  "3m": "سه ماه",
  "6m": "شش ماه",
  "1y": "یک سال",
  all: "همه",
};

function faPercent(percent: number): string {
  return `${faNum(Math.round(percent * 10) / 10)}٪`;
}

const faAxisNumber = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 4 });

/** Display-only conversion of an amount (toman) to millions for the y axis.
 * The real values and chart calculations stay untouched. */
function formatAxisMillion(value: number): string {
  return faAxisNumber.format(value / 1_000_000);
}

function rangeControlHtml(kind: "trend" | "category", current: ChartRange): string {
  return `<div class="segmented expenses-range" role="group" aria-label="بازه زمانی">
    ${CHART_RANGES.map(
      (range) => `<button type="button"
        class="segmented__option js-chart-range${range === current ? " segmented__option--active" : ""}"
        data-kind="${kind}" data-range="${range}" aria-pressed="${range === current}">${RANGE_LABELS[range]}</button>`,
    ).join("")}
  </div>`;
}

function bucketDateText(bucket: TrendBucket, granularity: TrendGranularity): string {
  if (granularity === "week") return `${formatDate(bucket.start)} تا ${formatDate(bucket.end)}`;
  return formatDate(bucket.start);
}

function niceCeil(value: number): number {
  if (!(value > 0)) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(value)));
  const scaled = value / power;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * power;
}

function emptyChartHtml(icon: string): string {
  return `<section class="card services-empty expenses-chart__empty">
    <span class="services-empty__icon" data-icon="${icon}"></span>
    <p class="services-empty__text">در این بازه زمانی هزینه‌ای ثبت نشده است.</p>
  </section>`;
}

const TREND_W = 640;
const TREND_H = 280;

export function trendPanelHtml(
  allItems: Expense[],
  range: ChartRange,
  selectedStart: string | null,
  currency: string,
): string {
  const series = buildTrendSeries(allItems, range, todayIso());
  const control = `<div class="expenses-chart__toolbar">${rangeControlHtml("trend", range)}</div>`;

  if (series.total <= 0 || series.buckets.length === 0) {
    return `<div class="expenses-chart">${control}${emptyChartHtml("chart-line")}</div>`;
  }

  const { buckets, granularity } = series;
  const left = 16;
  const top = 24;
  const bottom = 40;
  const n = buckets.length;
  const maxValue = Math.max(...buckets.map((b) => b.total), 0);

  // Y axis ticks in million tomans (display only), with a whole-million step
  // so labels are round numbers (e.g. 12, not 12.5). Data stays untouched.
  const ticks = 4;
  const tickStepMillion = Math.max(1, niceCeil(maxValue / 1_000_000 / ticks));
  const yMax = tickStepMillion * ticks * 1_000_000;
  const tickValues = Array.from({ length: ticks + 1 }, (_, i) => tickStepMillion * 1_000_000 * i);
  const tickLabels = tickValues.map((value) => formatAxisMillion(value));
  const labelChars = Math.max(...tickLabels.map((label) => label.length), 1);
  const right = Math.max(30, Math.ceil(labelChars * 6.2) + 10);
  const plotW = TREND_W - left - right;
  const plotH = TREND_H - top - bottom;
  const baseY = top + plotH;
  const xAt = (index: number): number =>
    n === 1 ? left + plotW / 2 : left + (index / (n - 1)) * plotW;
  const yAt = (value: number): number => top + plotH - (value / yMax) * plotH;

  const points = buckets.map((bucket, index) => ({
    bucket,
    x: xAt(index),
    y: yAt(bucket.total),
  }));

  // Horizontal grid + value labels, flush with the right edge of the card.
  const gridHtml = tickValues.map((value, i) => {
    const y = yAt(value);
    return `<line class="expense-trend__grid" x1="${left}" y1="${y.toFixed(1)}" x2="${(TREND_W - right).toFixed(1)}" y2="${y.toFixed(1)}" />
      <text class="expense-trend__axis-label" x="${TREND_W - 2}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${tickLabels[i]}</text>`;
  }).join("");
  const axisUnitHtml = `<text class="expense-trend__axis-unit" x="${TREND_W - 2}" y="11" text-anchor="end">میلیون تومان</text>`;

  // Sparse x labels so the axis never crowds.
  const labelCount = Math.min(5, n);
  const labelIndices: number[] = [];
  for (let i = 0; i < labelCount; i += 1) {
    const index = labelCount === 1 ? 0 : Math.round((i * (n - 1)) / (labelCount - 1));
    if (!labelIndices.includes(index)) labelIndices.push(index);
  }
  const xLabelsHtml = labelIndices
    .map((index) => {
      const p = points[index];
      const anchor = index === 0 && n > 1 ? "start" : index === n - 1 && n > 1 ? "end" : "middle";
      return `<text class="expense-trend__axis-label" x="${p.x.toFixed(1)}" y="${TREND_H - 14}" text-anchor="${anchor}">${escHtml(formatDate(p.bucket.start))}</text>`;
    })
    .join("");

  const linePath = points
    .map((p, index) => `${index === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    n > 1
      ? `M ${points[0].x.toFixed(1)} ${baseY.toFixed(1)} ${points
          .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
          .join(" ")} L ${points[n - 1].x.toFixed(1)} ${baseY.toFixed(1)} Z`
      : "";

  const selected = selectedStart
    ? buckets.find((b) => b.key === selectedStart && b.total > 0) ?? null
    : null;
  const selectedIndex = selected ? buckets.indexOf(selected) : -1;

  const markersHtml = points
    .filter((p) => p.bucket.total > 0)
    .map((p) => {
      const isSelected = p === points[selectedIndex];
      const dateText = bucketDateText(p.bucket, granularity);
      const amountText = `${faNum(p.bucket.total)} ${currency}`;
      return `<g class="expense-trend__point js-trend-point${isSelected ? " is-selected" : ""}"
          tabindex="0" role="button"
          data-start="${escHtml(p.bucket.key)}"
          data-x="${p.x.toFixed(1)}" data-y="${p.y.toFixed(1)}"
          data-date="${escHtml(dateText)}" data-amount="${escHtml(amountText)}"
          aria-label="${escHtml(dateText)}: ${escHtml(amountText)}">
          ${isSelected ? `<circle class="expense-trend__halo" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="10" />` : ""}
          <circle class="expense-trend__dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isSelected ? 6 : 4.5}" />
          <circle class="expense-trend__hit" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="14" />
        </g>`;
    })
    .join("");

  let tooltipHtml = `<div class="expense-trend__tooltip js-trend-tooltip" hidden>
      <span class="expense-trend__tooltip-date"></span>
      <span class="expense-trend__tooltip-amount"></span>
    </div>`;
  if (selected && selectedIndex >= 0) {
    const p = points[selectedIndex];
    const leftPct = Math.min(84, Math.max(16, (p.x / TREND_W) * 100));
    const topPct = (p.y / TREND_H) * 100;
    const below = p.y < 68;
    tooltipHtml = `<div class="expense-trend__tooltip js-trend-tooltip${below ? " expense-trend__tooltip--below" : ""}"
        style="left:${leftPct.toFixed(1)}%;top:${topPct.toFixed(1)}%">
        <span class="expense-trend__tooltip-date">${escHtml(bucketDateText(selected, granularity))}</span>
        <span class="expense-trend__tooltip-amount">${escHtml(faNum(selected.total))} ${escHtml(currency)}</span>
      </div>`;
  }

  const detailHtml = selected
    ? `<div class="expenses-chart__detail" role="status">
        <div class="expenses-chart__detail-item">
          <span class="expenses-chart__detail-label">${granularity === "week" ? "بازه" : "تاریخ"}</span>
          <strong>${escHtml(bucketDateText(selected, granularity))}</strong>
        </div>
        <div class="expenses-chart__detail-item">
          <span class="expenses-chart__detail-label">مبلغ</span>
          <strong>${faNum(selected.total)} ${escHtml(currency)}</strong>
        </div>
        <div class="expenses-chart__detail-item">
          <span class="expenses-chart__detail-label">تعداد</span>
          <strong>${faNum(selected.items.length)} مورد</strong>
        </div>
      </div>`
    : `<p class="expenses-chart__hint">برای دیدن جزئیات، روی نقاط نمودار بزنید.</p>`;

  return `<div class="expenses-chart">
    ${control}
    <section class="card expenses-chart__card">
      <div class="expenses-chart__summary">
        <span>مجموع هزینه‌های بازه</span>
        <strong>${faNum(series.total)} ${escHtml(currency)}</strong>
      </div>
      <div class="expense-trend">
        <svg class="expense-trend__svg" viewBox="0 0 ${TREND_W} ${TREND_H}" role="img" aria-label="نمودار روند هزینه‌ها در طول زمان">
          ${axisUnitHtml}
          ${gridHtml}
          ${areaPath ? `<path class="expense-trend__area" d="${areaPath}" />` : ""}
          ${n > 1 ? `<path class="expense-trend__line" d="${linePath}" />` : ""}
          ${xLabelsHtml}
          ${markersHtml}
        </svg>
        ${tooltipHtml}
      </div>
      ${detailHtml}
    </section>
  </div>`;
}

const DONUT_RADIUS = 68;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

export function categoryPanelHtml(
  allItems: Expense[],
  range: ChartRange,
  selectedType: ExpenseType | null,
  currency: string,
): string {
  const filtered = filterExpensesByChartRange(allItems, range, todayIso());
  const slices = buildCategoryBreakdown(filtered);
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  const control = `<div class="expenses-chart__toolbar">${rangeControlHtml("category", range)}</div>`;

  if (total <= 0) {
    return `<div class="expenses-chart">${control}${emptyChartHtml("chart-pie")}</div>`;
  }

  const selected = slices.find((slice) => slice.type === selectedType && slice.amount > 0) ?? null;

  let offset = 0;
  const segmentsHtml = slices
    .filter((slice) => slice.amount > 0)
    .map((slice) => {
      const length = (slice.amount / total) * DONUT_CIRCUMFERENCE;
      const gap = Math.max(0.001, DONUT_CIRCUMFERENCE - length);
      const active = selected?.type === slice.type;
      const circle = `<circle class="expenses-donut__seg expenses-cat--${slice.type} js-category-select${active ? " is-selected" : ""}"
        cx="100" cy="100" r="${DONUT_RADIUS}" fill="none"
        stroke-dasharray="${length.toFixed(2)} ${gap.toFixed(2)}"
        stroke-dashoffset="${(-offset).toFixed(2)}"
        transform="rotate(-90 100 100)"
        tabindex="0" role="button" data-type="${slice.type}"
        aria-label="${escHtml(slice.label)}: ${escHtml(faPercent(slice.percent))}، ${escHtml(faNum(slice.amount))} ${escHtml(currency)}" />`;
      offset += length;
      return circle;
    })
    .join("");

  const centerHtml = selected
    ? `<strong>${faPercent(selected.percent)}</strong><span>${escHtml(selected.label)}</span>`
    : `<strong>${faNum(total)}</strong><span>${escHtml(currency)}</span>`;

  const legendHtml = slices
    .map((slice) => {
      const active = selected?.type === slice.type;
      const canSelect = slice.amount > 0;
      return `<button type="button"
        class="expenses-legend__row expenses-cat--${slice.type}${canSelect ? " js-category-select" : ""}${active ? " is-selected" : ""}"
        data-type="${slice.type}" aria-pressed="${active}" ${canSelect ? "" : "disabled"}>
        <span class="expenses-legend__icon" data-icon="${slice.icon}" aria-hidden="true"></span>
        <span class="expenses-legend__main">
          <span class="expenses-legend__label">${escHtml(slice.label)}</span>
          <span class="expenses-legend__meta">${faPercent(slice.percent)} · ${faNum(slice.count)} مورد</span>
        </span>
        <span class="expenses-legend__amount">${faNum(slice.amount)} ${escHtml(currency)}</span>
      </button>`;
    })
    .join("");

  const detailsHtml = selected
    ? `<section class="expenses-category-details expenses-cat--${selected.type}">
        <div class="expenses-chart__detail">
          <div class="expenses-chart__detail-item">
            <span class="expenses-chart__detail-label">مبلغ</span>
            <strong>${faNum(selected.amount)} ${escHtml(currency)}</strong>
          </div>
          <div class="expenses-chart__detail-item">
            <span class="expenses-chart__detail-label">درصد از کل</span>
            <strong>${faPercent(selected.percent)}</strong>
          </div>
          <div class="expenses-chart__detail-item">
            <span class="expenses-chart__detail-label">تعداد</span>
            <strong>${faNum(selected.count)} مورد</strong>
          </div>
        </div>
        ${
          selected.items.length > 0
            ? `<ul class="expenses-category-list">
                ${selected.items
                  .map(
                    (item) => `<li class="expenses-category-list__row">
                      <button type="button" class="expenses-title-link js-expense-open"
                        data-type="${item.type}" data-target-id="${escHtml(item.targetId)}">${escHtml(item.title)}</button>
                      <span class="expenses-category-list__date">${escHtml(formatDate(item.date))}</span>
                      <span class="expenses-category-list__amount">${faNum(item.amount)} ${escHtml(currency)}</span>
                    </li>`,
                  )
                  .join("")}
              </ul>`
            : ""
        }
      </section>`
    : `<p class="expenses-chart__hint">برای دیدن جزئیات، یک بخش از نمودار یا یکی از دسته‌ها را انتخاب کنید.</p>`;

  return `<div class="expenses-chart">
    ${control}
    <section class="card expenses-chart__card expenses-donut-card">
      <div class="expenses-chart__summary">
        <span>مجموع هزینه‌های بازه</span>
        <strong>${faNum(total)} ${escHtml(currency)}</strong>
      </div>
      <div class="expenses-donut">
        <div class="expenses-donut__chart">
          <svg class="expenses-donut__svg" viewBox="0 0 200 200" role="img" aria-label="نمودار تفکیک هزینه‌ها بر اساس نوع">
            <circle class="expenses-donut__track" cx="100" cy="100" r="${DONUT_RADIUS}" fill="none" />
            ${segmentsHtml}
          </svg>
          <div class="expenses-donut__center" aria-live="polite">${centerHtml}</div>
        </div>
        <div class="expenses-legend">${legendHtml}</div>
      </div>
      ${detailsHtml}
    </section>
  </div>`;
}

export interface ExpenseChartActions {
  onRangeChange(kind: "trend" | "category", range: ChartRange): void;
  onTrendSelect(start: string | null): void;
  onCategorySelect(type: ExpenseType | null): void;
}

export function bindExpenseCharts(container: HTMLElement, actions: ExpenseChartActions): void {
  container.querySelectorAll<HTMLButtonElement>(".js-chart-range").forEach((button) => {
    button.addEventListener("click", () => {
      const range = button.dataset.range as ChartRange | undefined;
      const kind = button.dataset.kind as "trend" | "category" | undefined;
      if (!range || !kind || !CHART_RANGES.includes(range)) return;
      actions.onRangeChange(kind, range);
    });
  });

  // Trend chart: hover / focus tooltip + tap / click to pin details.
  const tooltip = container.querySelector<HTMLElement>(".js-trend-tooltip");
  const showTooltip = (point: Element): void => {
    if (!tooltip) return;
    const x = Number(point.getAttribute("data-x") ?? "0");
    const y = Number(point.getAttribute("data-y") ?? "0");
    const leftPct = Math.min(84, Math.max(16, (x / TREND_W) * 100));
    tooltip.style.left = `${leftPct.toFixed(1)}%`;
    tooltip.style.top = `${((y / TREND_H) * 100).toFixed(1)}%`;
    tooltip.classList.toggle("expense-trend__tooltip--below", y < 68);
    const dateEl = tooltip.querySelector<HTMLElement>(".expense-trend__tooltip-date");
    const amountEl = tooltip.querySelector<HTMLElement>(".expense-trend__tooltip-amount");
    if (dateEl) dateEl.textContent = point.getAttribute("data-date") ?? "";
    if (amountEl) amountEl.textContent = point.getAttribute("data-amount") ?? "";
    tooltip.hidden = false;
  };
  const hideTooltip = (): void => {
    if (tooltip) tooltip.hidden = true;
  };

  container.querySelectorAll<SVGGElement>(".js-trend-point").forEach((point) => {
    point.addEventListener("mouseenter", () => showTooltip(point));
    point.addEventListener("focus", () => showTooltip(point));
    point.addEventListener("mouseleave", hideTooltip);
    point.addEventListener("blur", hideTooltip);
    const select = (): void => {
      const start = point.getAttribute("data-start");
      if (start) actions.onTrendSelect(start);
    };
    point.addEventListener("click", select);
    point.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select();
      }
    });
  });

  // Donut segments + legend rows select their category.
  container.querySelectorAll<Element>(".js-category-select").forEach((element) => {
    const select = (): void => {
      const type = element.getAttribute("data-type") as ExpenseType | null;
      if (type) actions.onCategorySelect(type);
    };
    element.addEventListener("click", select);
    element.addEventListener("keydown", (event: Event) => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.key === "Enter" || keyEvent.key === " ") {
        keyEvent.preventDefault();
        select();
      }
    });
  });
}
