import { DEFAULT_ROUTE, hashFor } from "../ui/router";
import { t } from "../i18n";
import { escHtml } from "../ui/escape";
import { applyIcons } from "../ui/icons";
import { bindFloatingFields } from "../ui/floating-field";
import { store } from "../state/store";
import { auth } from "../supabase/auth";
import { getSupabase } from "../supabase/client";
import {
  mapAuthError,
  passwordsMatch,
  validatePassword,
} from "../supabase/errors";
import {
  applyAuthState,
  currentGuestRepository,
  reloadActiveRepository,
} from "../supabase/data-source";
import { hasMeaningfulData, countDataset, type DatasetCounts } from "../supabase/cloud-dataset";
import { cloudAccountHasData, migrateGuestDataToCloud } from "../supabase/migration";
import { loadDisplayName, saveDisplayName } from "../supabase/profile";
import { deleteAccount } from "../supabase/delete-account";

/**
 * Account page — the dedicated account route (#/account): one centered card
 * with three divided rows, and logout outside the card.
 *
 *   # حساب کاربری
 *   ┌ نام        <display name>   ✎  ← inline editor, saved in profiles
 *   │ ایمیل      <user email>        (read-only, from auth.users)
 *   │ رمز عبور   وضعیت             ✎  ← opens the change-password modal
 *   │ 🗑 حذف حساب کاربری             ← confirm modal → server-side delete
 *   └
 *   خروج از حساب                  ← the existing auth.signOut() flow
 *
 * No explanatory text anywhere. The password form lives in the modal (the
 * project's .modal component, like add/edit/delete vehicle); the update
 * itself goes through Supabase Auth (`auth.updateUser({ password })`) — no
 * password is ever stored or managed by this app.
 *
 * Guest→cloud migration: when the user signs in while the local guest
 * dataset holds meaningful data, the one-time offer is shown here (the same
 * offer that used to live inside the account modal). The local data is
 * NEVER deleted — only read for the upload.
 */

/* ------------------------------------------------------------------ */
/* State (module-local, like the other views)                          */
/* ------------------------------------------------------------------ */

type MigrationChoice = "pending" | "accepted" | "declined";
type Modal = null | "password" | "logout" | "delete";

interface AccountViewState {
  /** Which modal is open: the change-password dialog or the logout
   * confirmation (only one at a time). */
  modal: Modal;
  busy: boolean;
  /** New/confirm password fields (client-side validation errors). */
  newPasswordErrorKey: string | null;
  confirmErrorKey: string | null;
  /** Supabase update failure (mapped key); null = hidden. */
  changeErrorKey: string | null;
  /** Half-typed modal fields, preserved across re-renders (the same seam
   * the vehicle/item forms use). Keyed by input id. */
  formValues: Record<string, string>;
  /** Migration offer state after a fresh sign-in. */
  migration: (MigrationChoice | "offer") | null;
  migrationCounts: DatasetCounts | null;
  migrationErrorKey: string | null;
  /** Display name from public.profiles; null = not loaded yet. */
  name: string | null;
  nameLoaded: boolean;
  /** Inline name editor is open. */
  editingName: boolean;
  nameErrorKey: string | null;
  /** Delete-account failure (mapped key); null = hidden. */
  deleteErrorKey: string | null;
}

const state: AccountViewState = {
  modal: null,
  busy: false,
  newPasswordErrorKey: null,
  confirmErrorKey: null,
  changeErrorKey: null,
  formValues: {},
  migration: null,
  migrationCounts: null,
  migrationErrorKey: null,
  name: null,
  nameLoaded: false,
  editingName: false,
  nameErrorKey: null,
  deleteErrorKey: null,
};

/** Incremented on every mount; an async name load that finishes after the
 * user left the page must not redraw it. */
let accountViewToken = 0;

/** Clears the view-local state when the user navigates away from the page. */
export function leaveAccountView(): void {
  accountViewToken += 1;
  state.modal = null;
  state.busy = false;
  state.newPasswordErrorKey = null;
  state.confirmErrorKey = null;
  state.changeErrorKey = null;
  state.formValues = {};
  state.editingName = false;
  state.nameErrorKey = null;
  state.deleteErrorKey = null;
  state.nameLoaded = false;
  state.name = null;
  // Migration state survives navigation on purpose: it is a ONE-TIME offer
  // after sign-in, not page-local form state. It is consumed by showing the
  // offer (accepted / declined) or by the next auth transition.
}

/* ------------------------------------------------------------------ */
/* Render                                                              */
/* ------------------------------------------------------------------ */

export function renderAccount(container: HTMLElement): (() => void) | void {
  // Boot race: main.ts renders the active route BEFORE the Supabase session
  // has been restored (initializeDataSource is still in flight). The auth
  // decision is not final yet — render a quiet placeholder and let main.ts
  // re-render once the data layer settles (a restored session then shows
  // this page, a guest is sent away below). Refreshing on #/account must
  // stay on the Account page, never bounce to the default route.
  if (!auth.isInitialized()) {
    container.innerHTML = "";
    return;
  }

  const user = auth.getUser();

  // Definitive guest: the page needs a session. A guest can only end up
  // here through a hand-edited URL (or a logout racing the render); send
  // them to the default route like any other link, without touching history.
  if (!user) {
    window.location.hash = hashFor(DEFAULT_ROUTE);
    return;
  }

  accountViewToken += 1;
  const token = accountViewToken;
  const draw = (): void => {
    container.innerHTML = accountViewHtml();
    bind(container);
    applyIcons();
    bindFloatingFields(container);
  };
  draw();
  void loadNameOnce(container, token);
  // The modal's half-typed fields and the offer must NOT be redrawn (and
  // their input wiped) by unrelated store updates — the view subscribes
  // only to the auth controller while mounted.
  return auth.subscribe((next) => {
    if (!next) {
      // Logged out while the page was open: the data layer has already
      // swapped to guest mode; leave the page for the normal app.
      window.location.hash = hashFor(DEFAULT_ROUTE);
      return;
    }
    draw();
  });
}

/** Reads the display name once per mount, then redraws with it. */
async function loadNameOnce(container: HTMLElement, token: number): Promise<void> {
  if (state.nameLoaded) return;
  const client = getSupabase();
  const user = auth.getUser();
  if (!client || !user) {
    state.nameLoaded = true;
    return;
  }
  try {
    state.name = await loadDisplayName(client, user.id);
  } catch {
    // No row yet (or offline): the empty state is shown instead of an error;
    // saving still works and creates the row.
    state.name = "";
  }
  state.nameLoaded = true;
  if (token !== accountViewToken) return;
  redraw(container);
}

function accountViewHtml(): string {
  const user = auth.getUser();
  if (!user) return "";
  return `
    <div class="view-stack account-view">
      <h1 class="view-title">${t("view.account.title")}</h1>
      <section class="card account-card">
        ${nameRowHtml()}
        <div class="account-row">
          <div class="account-row__main">
            <span class="account-row__label">${t("account.emailLabel")}</span>
            <span class="account-row__value" dir="ltr">${escHtml(user.email)}</span>
          </div>
        </div>
        <div class="account-row">
          <div class="account-row__main">
            <span class="account-row__label">${t("account.passwordLabel")}</span>
            <span class="account-row__value">******</span>
          </div>
          <button type="button" class="icon-btn js-open-password"
            aria-label="${t("account.editPassword")}">
            <span data-icon="pencil"></span>
          </button>
        </div>
        <div class="account-row account-row--danger">
          <button type="button" class="btn btn--text account-delete js-delete-start">
            <span data-icon="trash-2" aria-hidden="true"></span>
            ${t("account.deleteAccount")}
          </button>
        </div>
      </section>
      <div class="account-footer">
        <button type="button" class="btn btn--danger-outline js-logout-start">
          <span data-icon="log-out" aria-hidden="true"></span>
          ${t("account.logoutButton")}
        </button>
      </div>
    </div>
    ${passwordModalHtml()}
    ${logoutConfirmModalHtml()}
    ${deleteModalHtml()}
    ${migrationModalHtml()}
  `;
}

/** Row 1: the name, or its inline editor while the pencil is active. */
function nameRowHtml(): string {
  if (state.editingName) {
    return `
      <div class="account-row account-row--editing">
        <form class="account-name-form" novalidate>
          <div class="field">
            <label class="field__label" for="account-name">${t("account.nameLabel")}</label>
            <input class="field__input" id="account-name" name="displayName" type="text"
              maxlength="60" autocomplete="name"
              value="${escHtml(state.formValues["account-name"] ?? state.name ?? "")}" />
            ${fieldErrorHtml(state.nameErrorKey)}
          </div>
          <button type="submit" class="btn btn--filled" ${state.busy ? "disabled" : ""}>
            ${state.busy ? t("account.working") : t("account.saveName")}
          </button>
        </form>
      </div>
    `;
  }
  return `
    <div class="account-row">
      <div class="account-row__main">
        <span class="account-row__label">${t("account.nameLabel")}</span>
        <span class="account-row__value">${
          state.name ? escHtml(state.name) : t("account.nameEmpty")
        }</span>
      </div>
      <button type="button" class="icon-btn js-edit-name" aria-label="${t("account.editName")}">
        <span data-icon="pencil"></span>
      </button>
    </div>
  `;
}

/** Last row of the card: account deletion with its confirm modal. */
function deleteModalHtml(): string {
  if (state.modal !== "delete") return "";
  const errorHtml = state.deleteErrorKey
    ? `<div class="box box--error" role="alert"><span data-icon="circle-alert"></span><span>${escHtml(
        t(state.deleteErrorKey as never),
      )}</span></div>`
    : "";
  return `
    <div class="modal-overlay account-overlay">
      <div class="modal account-modal" role="alertdialog" aria-modal="true"
        aria-label="${t("account.deleteAccount")}">
        <div class="form">
          <div class="form__title">${t("account.deleteAccount")}</div>
          <div class="box box--danger">
            <span data-icon="circle-alert"></span>
            <span>${t("account.deleteWarning")}</span>
          </div>
          ${errorHtml}
          <div class="form__actions">
            <button type="button" class="btn btn--text js-delete-cancel">${t("common.cancel")}</button>
            <button type="button" class="btn btn--danger js-delete-confirm" ${
              state.busy ? "disabled" : ""
            }>${state.busy ? t("account.working") : t("account.deleteConfirm")}</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* --- Change-password modal (the project's .modal component) --- */

function passwordModalHtml(): string {
  if (state.modal !== "password") return "";
  const errorHtml = state.changeErrorKey
    ? `<div class="box box--error" role="alert"><span data-icon="circle-alert"></span><span>${escHtml(t(state.changeErrorKey as never))}</span></div>`
    : "";
  const submitLabel = state.busy
    ? `<span class="account-spinner" data-icon="loader-circle"></span>${t("account.working")}`
    : t("account.setPasswordChangeButton");

  return `
    <div class="modal-overlay account-overlay">
      <div class="modal account-modal" role="dialog" aria-modal="true" aria-label="${t("account.setPasswordChangeTitle")}">
        <div class="modal__head">
          <div class="form__title">${t("account.setPasswordChangeTitle")}</div>
          <button type="button" class="icon-btn js-password-close" aria-label="${t("common.close")}">
            <span data-icon="x"></span>
          </button>
        </div>
        <form class="form account-form" novalidate>
          <div class="field">
            <label class="field__label" for="account-new-password">${t("account.newPasswordLabel")}</label>
            <input class="field__input" id="account-new-password" name="newPassword" type="password"
              dir="ltr" autocomplete="new-password"
              value="${escHtml(state.formValues["account-new-password"] ?? "")}"
              placeholder="${t("account.passwordPlaceholder")}" />
            ${fieldErrorHtml(state.newPasswordErrorKey)}
          </div>
          <div class="field">
            <label class="field__label" for="account-confirm-password">${t("account.confirmPasswordLabel")}</label>
            <input class="field__input" id="account-confirm-password" name="confirmPassword" type="password"
              dir="ltr" autocomplete="new-password"
              value="${escHtml(state.formValues["account-confirm-password"] ?? "")}"
              placeholder="${t("account.confirmPasswordPlaceholder")}" />
            ${fieldErrorHtml(state.confirmErrorKey)}
          </div>
          ${errorHtml}
          <div class="form__actions">
            <button type="button" class="btn btn--text js-password-close">${t("common.cancel")}</button>
            <button type="submit" class="btn btn--filled js-change-password" ${state.busy ? "disabled" : ""}>
              ${submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}

/** One inline validation error under a field; null = nothing rendered. */
function fieldErrorHtml(key: string | null): string {
  return key ? `<p class="field__error">${escHtml(t(key as never))}</p>` : "";
}

/* --- Logout confirmation (asks before signing out) --- */

/** Same alertdialog shape as the delete confirms (services/reminders), but
 * the question is plain neutral text — no warning box or colors. */
function logoutConfirmModalHtml(): string {
  if (state.modal !== "logout") return "";
  return `
    <div class="modal-overlay account-overlay">
      <div class="modal account-modal" role="alertdialog" aria-modal="true"
        aria-label="${t("account.logoutButton")}">
        <div class="form">
          <p>${t("account.logoutConfirmText")}</p>
          <div class="form__actions">
            <button type="button" class="btn btn--text js-logout-cancel">${t("common.cancel")}</button>
            <button type="button" class="btn btn--danger js-logout-confirm">${t("account.logoutConfirmButton")}</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* --- One-time guest→account transfer modal (after a fresh sign-in) --- */

/**
 * The transfer offer, shown as a MODAL (the project's .modal component) and
 * ONLY in the one case that needs a decision: the user just signed in, this
 * browser holds local CarBook data, and the account is still empty (the
 * offer state is resolved in afterAuthenticated — never set blindly).
 *
 * Clicking outside does not dismiss it (project modal rule); the user must
 * pick one of the two explicit actions.
 */
function migrationModalHtml(): string {
  if (state.migration !== "offer" || !state.migrationCounts) return "";
  const counts = state.migrationCounts;
  const countsText = t("account.migrationCounts")
    .replace("{vehicles}", String(counts.vehicles))
    .replace("{items}", String(counts.items))
    .replace("{services}", String(counts.services))
    .replace("{reminders}", String(counts.reminders))
    .replace("{tires}", String(counts.tires))
    .replace("{tireEvents}", String(counts.tireEvents))
    .replace("{tireEventItems}", String(counts.tireEventItems))
    .replace("{repairs}", String(counts.repairs))
    .replace("{repairHistory}", String(counts.repairHistory))
    .replace("{expenses}", String(counts.expenses))
    .replace("{expenseCategories}", String(counts.expenseCategories));
  const errorHtml = state.migrationErrorKey
    ? `<div class="box box--error" role="alert"><span>${escHtml(t(state.migrationErrorKey as never))}</span></div>`
    : "";
  return `
    <div class="modal-overlay account-overlay">
      <div class="modal account-modal" role="dialog" aria-modal="true" aria-label="${t("account.migrationTitle")}">
        <div class="modal__head">
          <div class="form__title">${t("account.migrationTitle")}</div>
        </div>
        <div class="form">
          <p class="card__text">${t("account.migrationIntro")}</p>
          <p class="account-migration__counts">${escHtml(countsText)}</p>
          ${errorHtml}
          <div class="form__actions">
            <button type="button" class="btn btn--text js-migration-decline" ${state.busy ? "disabled" : ""}>
              ${t("account.migrationDecline")}
            </button>
            <button type="button" class="btn btn--filled js-migration-accept" ${state.busy ? "disabled" : ""}>
              ${state.busy ? `<span class="account-spinner" data-icon="loader-circle"></span>${t("account.working")}` : t("account.migrationButton")}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function bind(container: HTMLElement): void {
  // Capture half-typed modal fields before any redraw (the same seam the
  // vehicle/item forms use so re-renders never wipe user input).
  container.addEventListener("input", onModalInput);

  container.querySelector(".js-edit-name")?.addEventListener("click", () => {
    state.editingName = true;
    state.nameErrorKey = null;
    state.formValues["account-name"] = state.name ?? "";
    redraw(container);
    container.querySelector<HTMLInputElement>("#account-name")?.focus();
  });

  const nameForm = container.querySelector<HTMLFormElement>(".account-name-form");
  nameForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitName(container, nameForm);
  });

  container.querySelector(".js-open-password")?.addEventListener("click", () => {
    state.modal = "password";
    state.changeErrorKey = null;
    state.newPasswordErrorKey = null;
    state.confirmErrorKey = null;
    redraw(container);
    document.getElementById("account-new-password")?.focus();
  });

  const closeModal = (): void => {
    state.modal = null;
    state.formValues = {};
    state.changeErrorKey = null;
    state.newPasswordErrorKey = null;
    state.confirmErrorKey = null;
    redraw(container);
  };
  container.querySelectorAll(".js-password-close").forEach((button) => {
    button.addEventListener("click", closeModal);
  });

  // Clicking outside a modal intentionally does NOT close it (project-wide
  // modal rule); only انصراف / × / خروج dismiss a dialog.

  const form = container.querySelector<HTMLFormElement>(".account-form");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitPasswordChange(container, form);
  });

  container.querySelector(".js-delete-start")?.addEventListener("click", () => {
    state.modal = "delete";
    state.deleteErrorKey = null;
    redraw(container);
  });
  container.querySelector(".js-delete-cancel")?.addEventListener("click", () => {
    closeModal();
  });
  container.querySelector(".js-delete-confirm")?.addEventListener("click", () => {
    void performDeleteAccount(container);
  });
  container.querySelector(".js-logout-start")?.addEventListener("click", () => {
    // Ask first: only the confirm button signs out.
    state.modal = "logout";
    redraw(container);
  });
  container.querySelector(".js-logout-cancel")?.addEventListener("click", () => {
    closeModal();
  });
  container.querySelector(".js-logout-confirm")?.addEventListener("click", () => {
    closeModal();
    void performLogout(container);
  });
  container.querySelector(".js-migration-accept")?.addEventListener("click", () => {
    void performMigration(container);
  });
  container.querySelector(".js-migration-decline")?.addEventListener("click", () => {
    state.migration = "declined";
    redraw(container);
  });
}

function onModalInput(event: Event): void {
  const input = event.target as HTMLElement | null;
  if (!input || !input.id) return;
  if (input.id === "account-name" && input instanceof HTMLInputElement) {
    state.formValues["account-name"] = input.value;
    return;
  }
  if (state.modal !== "password") return;
  if (input instanceof HTMLInputElement && input.type === "password") {
    state.formValues[input.id] = input.value;
  }
}

/** Re-renders without notifying the store (pure view-local transitions). */
function redraw(container: HTMLElement): void {
  container.innerHTML = accountViewHtml();
  bind(container);
  applyIcons();
  bindFloatingFields(container);
}

/* --- Change password (in the modal; Supabase Auth updateUser) --- */

async function submitPasswordChange(container: HTMLElement, form: HTMLFormElement): Promise<void> {
  const read = (selector: string): string =>
    form.querySelector<HTMLInputElement>(selector)?.value ?? "";
  const next = read("#account-new-password");
  const confirm = read("#account-confirm-password");

  // Client-side validation first (friendly, immediate): the new password
  // must satisfy Supabase's own minimum and the confirmation must match.
  state.newPasswordErrorKey = validatePassword(next)
    ? "account.errors.shortPassword"
    : null;
  state.confirmErrorKey = passwordsMatch(next, confirm)
    ? null
    : "account.errors.passwordMismatch";
  state.changeErrorKey = null;
  if (state.newPasswordErrorKey || state.confirmErrorKey) {
    redraw(container);
    return;
  }

  state.busy = true;
  redraw(container);
  try {
    await auth.updatePassword(next);
    // Success: close the modal and confirm with the shared toast.
    state.modal = null;
    state.formValues = {};
    state.busy = false;
    redraw(container);
    showToast(t("account.setPasswordSuccess"));
  } catch (error) {
    state.changeErrorKey = mapAuthError(error);
    state.busy = false;
    redraw(container);
  }
}

/* --- Display name (public.profiles, own row only) --- */

async function submitName(
  container: HTMLElement,
  form: HTMLFormElement,
): Promise<void> {
  if (state.busy) return;
  const name = (form.querySelector<HTMLInputElement>("#account-name")?.value ?? "").trim();
  if (name === "") {
    state.nameErrorKey = "account.nameRequired";
    redraw(container);
    return;
  }
  const client = getSupabase();
  const user = auth.getUser();
  if (!client || !user) {
    showToast(t("account.nameSaveFailed"));
    redraw(container);
    return;
  }
  state.busy = true;
  state.nameErrorKey = null;
  redraw(container);
  try {
    state.name = await saveDisplayName(client, user.id, name);
    state.nameLoaded = true;
    state.editingName = false;
    state.busy = false;
    state.formValues = {};
    redraw(container);
    showToast(t("account.nameSaved"));
  } catch {
    state.busy = false;
    // Keep the editor open with the typed value so the user can retry.
    showToast(t("account.nameSaveFailed"));
    redraw(container);
  }
}

/* --- Account deletion (server-side edge function; RLS untouched) --- */

function isExpectedPostDeletionSignOutError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  if (status === 401 || status === 403 || status === 404) return true;
  const message = String((error as { message?: unknown } | null)?.message ?? error ?? "").toLowerCase();
  return /user not found|session not found|invalid (jwt|token)|token.*expired|not authenticated/.test(
    message,
  );
}

async function performDeleteAccount(container: HTMLElement): Promise<void> {
  if (state.busy) return;
  const client = getSupabase();
  if (!client) {
    state.deleteErrorKey = "account.deleteFailed";
    redraw(container);
    return;
  }
  state.busy = true;
  state.deleteErrorKey = null;
  redraw(container);
  try {
    await deleteAccount(client);
  } catch {
    state.busy = false;
    state.deleteErrorKey = "account.deleteFailed";
    redraw(container);
    return;
  }
  // The account no longer exists server-side. Try to drop the local session;
  // the server call may fail (403/401) because the user is already gone, which
  // is expected here and must not be reported as a failure. Other errors are
  // re-thrown so real auth problems stay visible.
  try {
    await auth.signOut();
  } catch (error) {
    if (!isExpectedPostDeletionSignOutError(error)) throw error;
  }
  // Make sure the data layer leaves the deleted user's cloud backend even if
  // signOut() did not fire the auth listener.
  auth.setUserDirect(null);
  await applyAuthState().catch(() => undefined);
  state.busy = false;
  window.location.hash = hashFor(DEFAULT_ROUTE);
}

/** The shared toast (same element/style as the login toast in ui/account). */
function showToast(message: string): void {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3000);
}

/* --- Logout (existing auth.signOut flow) --- */

async function performLogout(container: HTMLElement): Promise<void> {
  try {
    await auth.signOut();
    // onAuthStateChange → auth subscribers → applyAuthState() swaps the
    // store back to IndexedDB; the auth subscription above navigates the
    // page back to the default route.
  } catch (error) {
    state.changeErrorKey = mapAuthError(error);
    redraw(container);
  }
}

/* ------------------------------------------------------------------ */
/* Guest→cloud migration (same flow the modal used to own)             */
/* ------------------------------------------------------------------ */

/* Snapshot of the GUEST dataset taken at sign-in, kept for the one-time
 * migration offer (module-local, one sign-in at a time). */
let lastGuestSnapshot: ReturnType<typeof store.get> | null = null;

/** Runs once after a successful sign-in: snapshot the guest dataset, swap
 * the data layer to the cloud backend, then prepare the one-time migration
 * offer if the guest data was meaningful. Called from ui/account.ts. */
export async function afterAuthenticated(): Promise<void> {
  const user = auth.getUser();
  if (!user) return;
  // Snapshot the GUEST dataset straight from the guest repository (NOT from
  // the store): the auth listener may already have swapped the store to the
  // user's cloud backend, and IndexedDB must never be read through the
  // wrong lens. Waiting for initialLoad guarantees the async IndexedDB load
  // has settled before we read it.
  const guestRepo = currentGuestRepository();
  await guestRepo.initialLoad?.().catch(() => undefined);
  await guestRepo.flush?.().catch(() => undefined);
  const guestSnapshot = guestRepo.load();
  // Swap the store to the user's Supabase repository (idempotent if the
  // auth listener already did it).
  await applyAuthState();
  // Offer the transfer ONLY when BOTH hold:
  //   - this browser has meaningful local CarBook data, and
  //   - the account is still empty.
  // Any other combination does NOTHING: no modal, no merge, no overwrite and
  // no local deletion (an account with data keeps its own data; local data
  // stays untouched on this browser).
  const client = getSupabase();
  state.migration = "pending";
  state.migrationCounts = null;
  state.migrationErrorKey = null;
  if (client && hasMeaningfulData(guestSnapshot)) {
    let accountEmpty = false;
    try {
      accountEmpty = !(await cloudAccountHasData(client, user.id));
    } catch {
      // Could not confirm the account is empty (network/RLS): stay silent
      // rather than risk offering a transfer into an account that has data.
      accountEmpty = false;
    }
    if (accountEmpty) {
      state.migration = "offer";
      state.migrationCounts = countDataset(guestSnapshot);
    }
  }
  // Keep a reference for the transfer upload (reads local data only).
  lastGuestSnapshot = guestSnapshot;
}

async function performMigration(container: HTMLElement): Promise<void> {
  const client = getSupabase();
  const user = auth.getUser();
  const dataset = lastGuestSnapshot;
  if (!client || !user || !dataset) {
    state.migration = "declined";
    redraw(container);
    return;
  }
  state.busy = true;
  redraw(container);
  const result = await migrateGuestDataToCloud(client, user.id, dataset);
  state.busy = false;
  if (result.status === "migrated") {
    state.migration = "accepted";
    state.migrationErrorKey = null;
    // Reload the store from the cloud so the migrated rows are visible.
    await reloadActiveRepository();
  } else if (result.status === "conflict") {
    state.migration = "declined";
    state.migrationErrorKey = "account.migrationConflict";
  } else if (result.status === "error") {
    // Keep the offer open for retry; local data is untouched.
    state.migrationErrorKey = "account.errors.migrationFailed";
  } else {
    state.migration = "declined";
  }
  redraw(container);
}
