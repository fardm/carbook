import type { CalendarPreference, Currency, Dataset, ThemePreference } from "../domain/types";
import {
  notificationPermission,
  requestNotificationPermission,
  runReminderCheck,
} from "../domain/reminder-checker";
import { t, type MessageKey } from "../i18n";
import {
  backupFilename,
  buildExport,
  serializeExport,
  validateImportText,
  type ImportIssue,
  type ImportIssueKind,
} from "../persistence/import-export";
import { commitImport } from "../services/import-service";
import { store } from "../state/store";
import { createId } from "../domain/ids";
import { ensureDefaultExpenseCategories } from "./expenses";
import { escHtml } from "../ui/escape";
import { faNum, formatDateTime } from "../ui/format";
import { bindFloatingFields } from "../ui/floating-field";
import { applyIcons } from "../ui/icons";

/**
 * Settings view — JSON backup & restore (§41–§43).
 *
 * Export downloads the whole dataset as a pretty JSON file and stamps
 * `exportedAt` (§41). Import is defensive end to end: parse → FULL strict
 * structural validation (decision 13 — loading is defensive, import is
 * fail-closed) → preview with counts → explicit confirm → atomic
 * `store.replace` (§40 step 5–6, §42). Overwrite confirmation is shown in
 * the import preview before replacing data.
 */

interface SettingsViewState {
  /** Validated file awaiting the user's overwrite confirmation. */
  pending: { fileName: string; dataset: Dataset } | null;
  /** Validation issues of the last rejected file; null when no error shown. */
  issues: ImportIssue[] | null;
  /** True right after a successful import (dismissible). */
  imported: boolean;
  /** Real backend error shown when saving an import failed; null otherwise. */
  saveError: string | null;
  /** True while the replaced dataset is being persisted. */
  importing: boolean;
  /** Expense category create/edit form. */
  categoryForm: { mode: "add" } | { mode: "edit"; id: string } | null;
  categoryFormValues: Record<string, string>;
}

const state: SettingsViewState = { pending: null, issues: null, imported: false, saveError: null, importing: false, categoryForm: null, categoryFormValues: {} };

const THEME_KEYS: Record<ThemePreference, MessageKey> = {
  system: "settings.themeSystem",
  light: "settings.themeLight",
  dark: "settings.themeDark",
};

const THEME_OPTIONS: ThemePreference[] = ["system", "light", "dark"];

const CALENDAR_KEYS: Record<CalendarPreference, MessageKey> = {
  jalali: "settings.calendarJalali",
  gregorian: "settings.calendarGregorian",
};

const CALENDAR_OPTIONS: CalendarPreference[] = ["jalali", "gregorian"];

const CURRENCY_KEYS: Record<Currency, MessageKey> = {
  IRR: "settings.currencyIrr",
  USD: "settings.currencyUsd",
  EUR: "settings.currencyEur",
};

const CURRENCY_OPTIONS: Currency[] = ["IRR", "USD", "EUR"];

const ISSUE_KEYS: Record<ImportIssueKind, MessageKey> = {
  notJson: "settings.issue.notJson",
  notObject: "settings.issue.notObject",
  missingField: "settings.issue.missingField",
  wrongType: "settings.issue.wrongType",
  invalidValue: "settings.issue.invalidValue",
  unsupportedVersion: "settings.issue.unsupportedVersion",
  duplicateId: "settings.issue.duplicateId",
  unknownReference: "settings.issue.unknownReference",
  duplicateName: "settings.issue.duplicateName",
  conflictingDuplicate: "settings.issue.conflictingDuplicate",
};

/** Show at most this many issues in the error list. */
const MAX_SHOWN_ISSUES = 15;

export function renderSettings(container: HTMLElement): () => void {
  ensureDefaultExpenseCategories();
  const draw = (): void => {
    container.innerHTML = settingsViewHtml();
    bind(container);
    applyIcons();
    bindFloatingFields(container);
  };
  draw();
  return store.subscribe(draw);
}

function settingsViewHtml(): string {
  const dataset = store.get();
  return `
    <div class="view-stack">
      <h1 class="view-title">${t("view.settings.title")}</h1>
      ${calendarCardHtml(dataset)}
      ${currencyCardHtml(dataset)}
      ${appearanceCardHtml(dataset)}
      ${notificationsCardHtml()}
      ${expenseCategoriesCardHtml(dataset)}
      ${backupCardHtml(dataset)}
      ${restoreCardHtml()}
      ${state.categoryForm ? categoryModalHtml() : ""}
    </div>
  `;
}

/* --- Calendar (date system) card --- */

function calendarCardHtml(dataset: Dataset): string {
  const current = dataset.settings.calendar;
  const options = CALENDAR_OPTIONS.map(
    (value) => `
      <button type="button" class="segmented__option js-calendar-option
        ${current === value ? "segmented__option--active" : ""}"
        data-calendar-value="${value}" role="radio" aria-checked="${current === value}">
        ${t(CALENDAR_KEYS[value])}
      </button>
    `,
  ).join("");
  return `
    <section class="card">
      <h2 class="card__title">${t("settings.calendarTitle")}</h2>
      <p class="card__text">${t("settings.calendarHint")}</p>
      <div class="settings-theme segmented" role="radiogroup" aria-label="${t("settings.calendarTitle")}">
        ${options}
      </div>
    </section>
  `;
}

/* --- Currency (service cost unit) card --- */

function currencyCardHtml(dataset: Dataset): string {
  const current = dataset.settings.currency;
  const options = CURRENCY_OPTIONS.map(
    (value) => `
      <button type="button" class="segmented__option js-currency-option
        ${current === value ? "segmented__option--active" : ""}"
        data-currency-value="${value}" role="radio" aria-checked="${current === value}">
        ${t(CURRENCY_KEYS[value])}
      </button>
    `,
  ).join("");
  return `
    <section class="card">
      <h2 class="card__title">${t("settings.currencyTitle")}</h2>
      <p class="card__text">${t("settings.currencyHint")}</p>
      <div class="settings-theme segmented" role="radiogroup" aria-label="${t("settings.currencyTitle")}">
        ${options}
      </div>
    </section>
  `;
}

/* --- Appearance (colour theme) card --- */

function appearanceCardHtml(dataset: Dataset): string {
  const current = dataset.settings.theme;
  const options = THEME_OPTIONS.map(
    (value) => `
      <button type="button" class="segmented__option js-theme-option
        ${current === value ? "segmented__option--active" : ""}"
        data-theme-value="${value}" role="radio" aria-checked="${current === value}">
        ${t(THEME_KEYS[value])}
      </button>
    `,
  ).join("");
  return `
    <section class="card">
      <h2 class="card__title">${t("settings.appearanceTitle")}</h2>
      <p class="card__text">${t("settings.appearanceHint")}</p>
      <div class="settings-theme segmented" role="radiogroup" aria-label="${t("settings.appearanceTitle")}">
        ${options}
      </div>
    </section>
  `;
}

/* --- Notifications (browser permission) card --- */

function notificationsCardHtml(): string {
  // Both the pill and the action derive from the LIVE browser state every
  // render — never from a cached flag — so the card can never claim a
  // permission state the browser disagrees with.
  const permission = notificationPermission();
  const enabled = permission === "granted";
  const statusText = enabled
    ? t("notifications.stateEnabled")
    : t("notifications.stateDefault");
  // Undecided only: request the browser permission from this explicit
  // gesture. When granted there is no button — browsers have no
  // programmatic revoke, so the guide text below explains the manual way.
  const actionHtml =
    permission === "default"
      ? `
        <button type="button" class="btn btn--filled js-enable-notifications">
          <span data-icon="bell"></span>
          ${t("notifications.enableButton")}
        </button>`
      : "";
  return `
    <section class="card">
      <h2 class="card__title">${t("notifications.settingsTitle")}</h2>
      <p class="card__text">${t("notifications.settingsHint")}</p>
      <div class="settings-status">
        <span class="settings-status__indicator${enabled ? " settings-status__indicator--on" : ""}" role="status">
          <span class="settings-status__dot" aria-hidden="true"></span>
          <span>${statusText}</span>
        </span>
        ${actionHtml}
      </div>
      ${notificationGuideHtml()}
    </section>
  `;
}

/** Guidance under the status row: why enabling is blocked (denied /
 * unsupported), or — while granted — how to turn notifications off
 * manually (browsers never let a page revoke permission itself). */
function notificationGuideHtml(): string {
  const permission = notificationPermission();
  let text: string | null = null;
  if (permission === "denied") {
    text = t("notifications.stateDenied");
  } else if (permission === "unsupported") {
    text = t("notifications.stateUnsupported");
  } else if (permission === "granted") {
    text = t("notifications.revokeHint");
  }
  if (text == null) return "";
  return `
    <div class="settings-status__guide">
      <p class="settings-note">${text}</p>
    </div>
  `;
}

/* --- Backup (export) card --- */

function backupCardHtml(dataset: Dataset): string {
  const lastExport = dataset.exportedAt
    ? `${t("settings.lastExport")}: <b>${escHtml(formatDateTime(dataset.exportedAt))}</b>`
    : t("settings.neverExported");
  return `
    <section class="card">
      <h2 class="card__title">${t("settings.backupTitle")}</h2>
      <p class="card__text">${t("settings.backupIntro")}</p>
      <div class="settings-action-row">
        <button type="button" class="btn btn--filled js-export">
          <span data-icon="download"></span>
          ${t("settings.exportButton")}
        </button>
        <p class="settings-note js-last-export">${lastExport}</p>
      </div>
    </section>
  `;
}

/* --- Restore (import) card --- */

function restoreCardHtml(): string {
  return `
    <section class="card">
      <h2 class="card__title">${t("settings.restoreTitle")}</h2>
      <p class="card__text">${t("settings.restoreIntro")}</p>
      <div class="settings-dropzone js-import-dropzone">
        <input type="file" id="import-file" class="visually-hidden"
          accept=".json,application/json" />
        <label for="import-file" class="settings-dropzone__label">
          <span class="settings-dropzone__icon" data-icon="upload" aria-hidden="true"></span>
          <span class="settings-dropzone__title">${t("settings.chooseFile")}</span>
          <span class="settings-dropzone__hint">${t("settings.dropzoneHint")}</span>
        </label>
      </div>
      ${state.imported ? successBoxHtml() : ""}
      ${state.saveError ? saveErrorBoxHtml(state.saveError) : ""}
      ${state.issues ? errorBoxHtml(state.issues) : ""}
      ${state.pending ? previewHtml(state.pending) : ""}
    </section>
  `;
}

function successBoxHtml(): string {
  return `
    <div class="box box--success settings-success" role="status">
      <span data-icon="circle-check"></span>
      <span>${t("settings.restoreSuccess")}</span>
      <button type="button" class="btn btn--text js-dismiss-success">${t("settings.dismiss")}</button>
    </div>
  `;
}

function saveErrorBoxHtml(message: string): string {
  return `
    <div class="box box--error settings-errors" role="alert">
      <div class="settings-errors__title">${t("settings.restoreFailedTitle")}</div>
      <p>${t("settings.restoreFailedLead")}</p>
      <p dir="ltr"><code>${escHtml(message)}</code></p>
    </div>
  `;
}

function errorBoxHtml(issues: ImportIssue[]): string {
  const shown = issues.slice(0, MAX_SHOWN_ISSUES);
  const rest = issues.length - shown.length;
  const items = shown
    .map((issue) => {
      const label = t(ISSUE_KEYS[issue.kind]);
      const location = issue.path
        ? `«<span dir="ltr">${escHtml(issue.path)}</span>» — `
        : "";
      return `<li>${location}${label}</li>`;
    })
    .join("");
  return `
    <div class="box box--error settings-errors" role="alert">
      <div class="settings-errors__title">${t("settings.invalidTitle")}</div>
      <p>${t("settings.invalidLead")}</p>
      <ul class="settings-errors__list">
        ${items}
        ${rest > 0 ? `<li>${faNum(rest)} ${t("settings.issueMore")}</li>` : ""}
      </ul>
    </div>
  `;
}

function previewHtml(pending: { fileName: string; dataset: Dataset }): string {
  const { dataset } = pending;
  const rows = [
    dataset.exportedAt
      ? `<div class="info-list__row"><dt>${t("settings.exportedOn")}</dt><dd>${escHtml(formatDateTime(dataset.exportedAt))}</dd></div>`
      : "",
    `<div class="info-list__row"><dt>${t("settings.rowVehicles")}</dt><dd>${faNum(dataset.vehicles.length)}</dd></div>`,
    `<div class="info-list__row"><dt>${t("settings.rowOdometer")}</dt><dd>${faNum(dataset.vehicles.filter((v) => v.currentOdometer != null).length)}</dd></div>`,
    `<div class="info-list__row"><dt>${t("settings.rowItems")}</dt><dd>${faNum(dataset.maintenanceItems.length)}</dd></div>`,
    `<div class="info-list__row"><dt>${t("settings.rowServices")}</dt><dd>${faNum(dataset.serviceHistory.length)}</dd></div>`,
  ].join("");
  return `
    <div class="settings-preview">
      <h3 class="settings-preview__title">${t("settings.previewTitle")}
        <code dir="ltr">${escHtml(pending.fileName)}</code></h3>
      <dl class="info-list">${rows}</dl>
      <div class="box box--danger" role="alert">${t("settings.overwriteWarning")}</div>
      <div class="settings-preview__actions">
        <button type="button" class="btn btn--text js-cancel-import">${t("common.cancel")}</button>
        <button type="button" class="btn btn--filled js-confirm-import">
          ${t("settings.confirmReplace")}
        </button>
      </div>
    </div>
  `;
}

/* --- Expense categories card --- */

const OTHER_EXPENSE_KEYS = ["expenses", "otherExpenses", "expenseHistory", "otherExpenseHistory", "customExpenses", "manualExpenses"] as const;

function expenseCategoriesCardHtml(dataset: Dataset): string {
  const defaults = dataset.expenseCategories.filter((c) => c.isDefault);
  const custom = dataset.expenseCategories.filter((c) => !c.isDefault);
  const defaultRows = defaults
    .map(
      (c) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--md-sys-color-outline-variant);">
          <span>${escHtml(c.name)}</span>
          <span style="font-size:12px;color:var(--md-sys-color-on-surface-variant);">پیش‌فرض</span>
        </div>`,
    )
    .join("");
  const customRows = custom
    .map(
      (c) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--md-sys-color-outline-variant);">
          <span>${escHtml(c.name)}</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn--text js-settings-category-edit" data-category-id="${escHtml(c.id)}" aria-label="ویرایش"><span data-icon="pencil"></span></button>
            <button type="button" class="btn btn--text btn--danger js-settings-category-delete" data-category-id="${escHtml(c.id)}" aria-label="حذف"><span data-icon="trash-2"></span></button>
          </div>
        </div>`,
    )
    .join("");
  return `
    <section class="card">
      <h2 class="card__title">مدیریت دسته‌بندی‌های هزینه</h2>
      <div style="display:flex;justify-content:flex-end;margin-bottom:8px;">
        <button type="button" class="btn btn--secondary js-settings-category-add">افزودن دسته‌بندی</button>
      </div>
      ${defaults.length > 0 ? `<div style="margin-bottom:8px;"><div style="font-size:12px;color:var(--md-sys-color-on-surface-variant);margin-bottom:4px;">پیش‌فرض</div>${defaultRows}</div>` : ""}
      <div><div style="font-size:12px;color:var(--md-sys-color-on-surface-variant);margin-bottom:4px;">اختصاصی</div>${customRows || "<p style=\"font-size:13px;color:var(--md-sys-color-on-surface-variant);\">دسته‌بندی اختصاصی‌ای وجود ندارد.</p>"}</div>
    </section>
  `;
}

function categoryModalHtml(): string {
  const editing = state.categoryForm?.mode === "edit";
  const title = editing ? "ویرایش دسته‌بندی" : "ایجاد دسته‌بندی جدید";
  const submitLabel = editing ? "ذخیره" : "ایجاد";
  const nameVal = escHtml(state.categoryFormValues.name ?? "");
  return `
    <div class="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <form id="settings-category-form" class="form" novalidate>
          <div class="form__title">${escHtml(title)}</div>
          <div class="field">
            <label class="field__label" for="settings-category-name">نام دسته‌بندی</label>
            <input class="field__input" id="settings-category-name" name="name" type="text" value="${nameVal}" />
            <p class="field__error" id="settings-category-error-name" hidden></p>
          </div>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-settings-category-cancel">انصراف</button>
            <button type="submit" class="btn btn--filled">${submitLabel}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

/* --- Events --- */

function bind(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".js-calendar-option").forEach((button) => {
    button.addEventListener("click", () => {
      const calendar = (button.dataset.calendarValue as CalendarPreference) ?? "jalali";
      store.update((draft) => {
        draft.settings.calendar = calendar;
      });
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-theme-option").forEach((button) => {
    button.addEventListener("click", () => {
      const theme = (button.dataset.themeValue as ThemePreference) ?? "system";
      store.update((draft) => {
        draft.settings.theme = theme;
      });
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-currency-option").forEach((button) => {
    button.addEventListener("click", () => {
      const currency = (button.dataset.currencyValue as Currency) ?? "IRR";
      store.update((draft) => {
        draft.settings.currency = currency;
      });
    });
  });
  /* Enable notifications — only requests the browser prompt from this
   * explicit gesture, and only while permission is still "default". Must
   * not await anything before requestPermission (Android user activation). */
  container.querySelector<HTMLButtonElement>(".js-enable-notifications")?.addEventListener("click", () => {
    const permissionPromise = requestNotificationPermission();
    void permissionPromise.then((permission) => {
      if (permission === "granted") {
        try {
          runReminderCheck(store.get());
        } catch {
          /* a failed check must not break settings */
        }
      }
      redraw(container);
    });
  });
  container.querySelector<HTMLButtonElement>(".js-export")?.addEventListener("click", onExport);
  const fileInput = container.querySelector<HTMLInputElement>("#import-file");
  fileInput?.addEventListener("change", (event) => {
    onFileChosen(container, event.currentTarget as HTMLInputElement);
  });
  bindImportDropzone(container, fileInput);
  container.querySelector<HTMLButtonElement>(".js-confirm-import")?.addEventListener("click", () => {
    void confirmImport(container);
  });
  container.querySelector<HTMLButtonElement>(".js-cancel-import")?.addEventListener("click", () => {
    state.pending = null;
    redraw(container);
  });
  container.querySelector<HTMLButtonElement>(".js-dismiss-success")?.addEventListener("click", () => {
    state.imported = false;
    redraw(container);
  });

  // expense category management
  container.querySelector(".js-settings-category-add")?.addEventListener("click", () => {
    state.categoryForm = { mode: "add" };
    state.categoryFormValues = {};
    redraw(container);
  });
  container.querySelector(".js-settings-category-cancel")?.addEventListener("click", () => {
    state.categoryForm = null;
    state.categoryFormValues = {};
    redraw(container);
  });
  container.querySelectorAll<HTMLButtonElement>(".js-settings-category-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.categoryId;
      if (!id) return;
      const category = store.get().expenseCategories.find((c) => c.id === id);
      if (!category) return;
      state.categoryForm = { mode: "edit", id };
      state.categoryFormValues = { name: category.name };
      redraw(container);
    });
  });
  container.querySelectorAll<HTMLButtonElement>(".js-settings-category-delete").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.categoryId;
      if (!id) return;
      if (!window.confirm("آیا از حذف این دسته‌بندی مطمئن هستید؟")) return;
      store.update((draft) => {
        draft.expenseCategories = draft.expenseCategories.filter((c) => c.id !== id);
        for (const key of OTHER_EXPENSE_KEYS) {
          const arr = (draft as unknown as Record<string, unknown>)[key];
          if (!Array.isArray(arr)) continue;
          for (const rec of arr as any[]) {
            if (rec?.categoryId === id) rec.categoryId = null;
          }
        }
      });
      redraw(container);
    });
  });
  const categoryForm = container.querySelector<HTMLFormElement>("#settings-category-form");
  categoryForm?.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | null;
    if (!target || !target.name) return;
    state.categoryFormValues[target.name] = target.value;
  });
  categoryForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const fd = new FormData(categoryForm);
    const name = String(fd.get("name") ?? "").trim();
    if (!name) {
      const el = container.querySelector<HTMLElement>("#settings-category-error-name");
      if (el) { el.textContent = "نام را وارد کنید."; el.hidden = false; }
      return;
    }
    const editingId = state.categoryForm?.mode === "edit" ? state.categoryForm.id : null;
    if (editingId) {
      store.update((draft) => {
        const cat = draft.expenseCategories.find((c) => c.id === editingId);
        if (cat) {
          cat.name = name;
          cat.updatedAt = new Date().toISOString();
        }
      });
    } else {
      const existing = store.get().expenseCategories.find((c) => c.name === name);
      if (!existing) {
        const now = new Date().toISOString();
        const category = { id: createId(), name, isDefault: false, createdAt: now, updatedAt: now };
        store.update((draft) => {
          draft.expenseCategories.push(category);
        });
      }
    }
    state.categoryForm = null;
    state.categoryFormValues = {};
    redraw(container);
  });
}

/** Stamps exportedAt, persists it, then downloads the JSON file (§41). */
function onExport(): void {
  const exportedAt = new Date().toISOString();
  store.update((draft) => {
    draft.exportedAt = exportedAt;
  });
  const dataset = store.get();
  const content = serializeExport(buildExport(dataset, dataset.exportedAt ?? exportedAt));
  downloadBlob(content, backupFilename(exportedAt.slice(0, 10)), "application/json");
}

function onFileChosen(container: HTMLElement, input: HTMLInputElement): void {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  processImportFile(container, file);
}

/** Wires drag-and-drop onto the import dropzone; click still uses the
 * native file input via the label. */
function bindImportDropzone(container: HTMLElement, fileInput: HTMLInputElement | null): void {
  const dropzone = container.querySelector<HTMLElement>(".js-import-dropzone");
  if (!dropzone) return;

  const setActive = (active: boolean): void => {
    dropzone.classList.toggle("settings-dropzone--active", active);
  };

  dropzone.addEventListener("dragenter", (event) => {
    event.preventDefault();
    setActive(true);
  });
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setActive(true);
  });
  dropzone.addEventListener("dragleave", (event) => {
    event.preventDefault();
    // Ignore leave events that stay inside the dropzone (child → parent).
    if (event.relatedTarget instanceof Node && dropzone.contains(event.relatedTarget)) return;
    setActive(false);
  });
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    setActive(false);
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (fileInput) fileInput.value = "";
    processImportFile(container, file);
  });
}

function processImportFile(container: HTMLElement, file: File): void {
  state.imported = false;
  state.saveError = null;
  state.issues = null;
  state.pending = null;
  void file
    .text()
    .then((text) => {
      const result = validateImportText(text);
      if (result.ok) {
        state.pending = { fileName: file.name, dataset: result.dataset };
      } else {
        state.issues = result.issues;
      }
      redraw(container);
    })
    .catch(() => {
      state.issues = [{ path: "", kind: "notJson" }];
      redraw(container);
    });
}

/** Replaces the whole dataset only after explicit confirmation (§42).
 * Success is reported only after storage confirms the write; a failed write
 * rolls memory back and shows the real backend error. */
async function confirmImport(container: HTMLElement): Promise<void> {
  const pending = state.pending;
  if (!pending || state.importing) return;
  state.pending = null;
  state.imported = false;
  state.saveError = null;
  state.importing = true;
  try {
    // Fresh ids, awaited storage, and rollback on failure live in the service.
    await commitImport(store, pending.dataset);
  } catch (error) {
    state.importing = false;
    state.imported = false;
    state.saveError = backendErrorMessage(error) ?? t("settings.restoreFailed");
    redraw(container);
    return;
  }
  state.importing = false;
  state.imported = true;
  redraw(container);
}

/** Real backend message when the error has one, else null. */
function backendErrorMessage(error: unknown): string | null {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim() !== "") return message;
  }
  return error instanceof Error && error.message.trim() !== "" ? error.message : null;
}

/** Re-renders without notifying the store (pure view-local transitions). */
function redraw(container: HTMLElement): void {
  container.innerHTML = settingsViewHtml();
  bind(container);
  applyIcons();
  bindFloatingFields(container);
}

function downloadBlob(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
