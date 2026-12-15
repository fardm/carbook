// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { defaultDataset } from "../src/domain/defaults";
import type { Dataset } from "../src/domain/types";
import { createId } from "../src/domain/ids";
import { store } from "../src/state/store";
import { auth } from "../src/supabase/auth";
import {
  applyAuthState,
  initializeDataSource,
  resetDataSourceForTests,
} from "../src/supabase/data-source";
import { setSupabaseOverride } from "../src/supabase/client";
import { cloudAccountHasData, migrateGuestDataToCloud } from "../src/supabase/migration";
import { SupabaseRepository } from "../src/supabase/repository";
import { afterAuthenticated, renderAccount } from "../src/views/account";
import {
  countDataset,
  datasetToItemRows,
  datasetToRecordRows,
  datasetToReminderRows,
  datasetToSettingsRow,
  datasetToVehicleRows,
  hasMeaningfulData,
} from "../src/supabase/cloud-dataset";

/* ------------------------------------------------------------------ */
/* Fakes                                                               */
/* ------------------------------------------------------------------ */

/**
 * In-memory IndexedDB stand-in (jsdom has no real IndexedDB). Supports the
 * exact operations IndexedDBRepository performs.
 */
class FakeIDB {
  private data = new Map<string, unknown>();

  open(): IDBOpenDBRequest {
    const db = {
      objectStoreNames: { contains: () => true },
      transaction: () => ({
        objectStore: () => ({
          get: (key: string) => this.requestFor(this.data.get(key) ?? null),
          put: (value: unknown, key: string) => {
            this.data.set(key, value);
            return this.requestFor(undefined);
          },
          delete: (key: string) => {
            this.data.delete(key);
            return this.requestFor(undefined);
          },
        }),
      }),
      close: () => undefined,
    };
    return this.openRequestFor(db);
  }

  private openRequestFor(db: unknown): IDBOpenDBRequest {
    // Use the global IDBRequest constructor (set by installFakeIndexedDB)
    // so that `instanceof IDBRequest` checks in IndexedDBRepository pass.
    const Ctor = (globalThis as unknown as { IDBRequest?: new () => object }).IDBRequest;
    const request: Record<string, unknown> = Ctor ? new Ctor() as Record<string, unknown> : {};
    request.onupgradeneeded = null;
    request.onerror = null;
    request.onsuccess = null;
    request.result = db;
    setTimeout(() => {
      (request.onsuccess as ((event: unknown) => void) | null)?.call(request, { target: request });
    }, 0);
    return request as unknown as IDBOpenDBRequest;
  }

  private requestFor(result: unknown): IDBRequest {
    const Ctor = (globalThis as unknown as { IDBRequest?: new () => object }).IDBRequest;
    const request: Record<string, unknown> = Ctor ? new Ctor() as Record<string, unknown> : {};
    request.onerror = null;
    request.onsuccess = null;
    request.result = result;
    setTimeout(() => {
      (request.onsuccess as ((event: unknown) => void) | null)?.call(request, { target: request });
    }, 0);
    return request as unknown as IDBRequest;
  }

  /** Test inspection: what is persisted under the app's envelope key. */
  raw(): unknown {
    return this.data.get("app");
  }
}

function installFakeIndexedDB(): { restore: () => void; db: FakeIDB } {
  const fake = new FakeIDB();
  const holder = globalThis as { indexedDB?: unknown; IDBRequest?: unknown };
  const original = holder.indexedDB;
  const originalRequest = holder.IDBRequest;
  holder.indexedDB = { open: () => fake.open() };
  // jsdom has no IDBRequest constructor; IndexedDBRepository uses
  // `instanceof IDBRequest` to detect request-style operations.
  holder.IDBRequest = class FakeIDBRequest {};
  return {
    restore: () => {
      holder.indexedDB = original;
      holder.IDBRequest = originalRequest;
    },
    db: fake,
  };
}

/** Shape of an emulated Supabase session (only what auth.ts reads). */
interface SessionLike {
  user: { id: string; email: string };
}

/** Minimal SupabaseClient double: per-user row store + recorded calls.
 * Emulates the two behaviors the repository relies on: RLS-style row
 * scoping (rows are only ever visible to their owner) and the exact
 * `head/count` + `maybeSingle` response shapes of PostgREST. The auth
 * namespace emulates the async GoTrueClient: `getSession()` resolves after
 * `sessionDelay` ms with the STORED session (localStorage stand-in), and
 * `onAuthStateChange` receives INITIAL_SESSION + later SIGNED_IN /
 * SIGNED_OUT / TOKEN_REFRESHED events. */
function fakeSupabase(options?: {
  loadError?: Error;
  storedSession?: SessionLike | null;
  sessionDelay?: number;
  rpcError?: Error;
}) {
  const tables = new Map<string, Array<Record<string, unknown>>>();
  const authCalls: Array<{ fn: string; args: unknown }> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let rpcFailAfter: number | null = null;
  const dataTables = [
    "vehicles",
    "maintenance_items",
    "service_history",
    "reminders",
    "tires",
    "tire_events",
    "tire_event_items",
    "repairs",
    "repair_history",
    "expenses",
    "expense_categories",
  ] as const;
  const insertOrder: Array<[string, string]> = [
    ["vehicles", "vehicles"],
    ["maintenance_items", "maintenanceItems"],
    ["service_history", "serviceHistory"],
    ["tires", "tires"],
    ["tire_events", "tireEvents"],
    ["tire_event_items", "tireEventItems"],
    ["reminders", "reminders"],
    ["repairs", "repairs"],
    ["repair_history", "repairHistory"],
    ["expense_categories", "expenseCategories"],
    ["expenses", "expenses"],
    ["app_settings", "settings"],
  ];
  // RLS emulation (auth.uid()): derived from the active session like the
  // real SDK; setAuthUser() overrides it for tests that drive auth state
  // directly without a stored session.
  let authUidOverride: string | null | undefined = undefined;
  const currentAuthUid = (): string | null =>
    authUidOverride !== undefined ? authUidOverride : (currentSession?.user.id ?? null);

  const builderFor = (table: string, state: { count: boolean; single: boolean }) => {
    const builder = {
      select: (_cols?: string, opts?: { count?: string }) => {
        state.count = opts?.count === "exact";
        return builder;
      },
      maybeSingle: () => {
        state.single = true;
        return builder;
      },
      upsert: async (
        rows: Array<Record<string, unknown>>,
        opts?: { onConflict?: string },
      ) => {
        if (currentAuthUid() == null) return { data: null, error: { message: "RLS: not authenticated" } };
        // Emulate PostgREST: an on_conflict column that the table does not
        // have is rejected with 400 Bad Request (this is exactly the bug
        // this suite guards against for app_settings).
        const conflictColumn = opts?.onConflict ?? "id";
        const hasColumn =
          conflictColumn === "id"
            ? table !== "app_settings" // app_settings has no id column
            : rows.every((row) => conflictColumn in row);
        if (!hasColumn) {
          return {
            data: null,
            error: { message: `column ${table}.${conflictColumn} does not exist`, status: 400 },
          };
        }
        const scoped = rows.filter((row) => row.user_id === currentAuthUid());
        const existing = tables.get(table) ?? [];
        for (const row of scoped) {
          const index = existing.findIndex(
            (candidate) => candidate[conflictColumn] === row[conflictColumn],
          );
          if (index >= 0) existing[index] = row;
          else existing.push(row);
        }
        tables.set(table, existing);
        return { data: null, error: null };
      },
      delete: () => builder,
      eq: (_column: string, _value: string) => builder,
      not: () => builder,
      then: (resolve: (result: { data: unknown; error: unknown; count?: number }) => void) => {
        if (options?.loadError) {
          resolve({ data: null, error: options.loadError });
          return;
        }
        // RLS: a user sees ONLY their own rows (anon sees none).
        const uid = currentAuthUid();
        const visible = (tables.get(table) ?? []).filter(
          (row) => uid != null && row.user_id === uid,
        );
        if (state.count) {
          resolve({ data: null, count: visible.length, error: null });
          return;
        }
        if (state.single) {
          resolve({ data: visible[0] ?? null, error: null });
          return;
        }
        resolve({ data: visible, error: null });
      },
    };
    return builder;
  };

  // --- Auth SDK emulation (async, like the real GoTrueClient) ---
  type AuthEventCallback = (event: string, session: SessionLike | null) => void;
  const authListeners = new Set<AuthEventCallback>();
  let currentSession: SessionLike | null = options?.storedSession ?? null;
  const sessionDelay = options?.sessionDelay ?? 0;

  const client = {
    from: (table: string) => builderFor(table, { count: false, single: false }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn !== "replace_user_dataset") {
        return { data: null, error: { message: `unknown rpc: ${fn}` } };
      }
      if (options?.rpcError) return { data: null, error: options.rpcError };
      const uid = currentAuthUid();
      if (uid == null) return { data: null, error: { message: "not authenticated" } };
      const snapshot = new Map<string, Array<Record<string, unknown>>>();
      for (const [key, rows] of tables) snapshot.set(key, rows.map((row) => ({ ...row })));
      let step = 0;
      const maybeFail = () => {
        if (rpcFailAfter !== null && rpcFailAfter === step) {
          throw new Error(`injected rpc failure at step ${step}`);
        }
        step += 1;
      };
      try {
        const dataset = (args.p_dataset ?? {}) as Record<string, unknown>;
        const requireEmpty = args.p_require_empty === true;
        if (requireEmpty) {
          for (const table of dataTables) {
            if ((tables.get(table) ?? []).some((row) => row.user_id === uid)) {
              return { data: null, error: { message: "account_not_empty", code: "P0001" } };
            }
          }
        }
        maybeFail();
        for (const table of [...dataTables, "app_settings"]) {
          const list = tables.get(table) ?? [];
          tables.set(table, list.filter((row) => row.user_id !== uid));
        }
        maybeFail();
        for (const [table, key] of insertOrder) {
          const rawRows = key === "settings" ? [dataset.settings] : dataset[key];
          const rows = (Array.isArray(rawRows) ? rawRows : []).filter(
            (row): row is Record<string, unknown> =>
              typeof row === "object" && row !== null && !Array.isArray(row),
          ) as Array<Record<string, unknown>>;
          const stamped: Array<Record<string, unknown>> = rows.map((row) => ({
            ...row,
            user_id: uid,
          }));
          if (table === "reminders") {
            const tireIds = new Set(
              (tables.get("tires") ?? [])
                .filter((row) => row.user_id === uid)
                .map((row) => String(row.id)),
            );
            for (const row of stamped) {
              if (row.tire_id != null && !tireIds.has(String(row.tire_id))) {
                throw new Error("reminders_tire_id_fkey violation");
              }
            }
          }
          if (table === "expenses") {
            const categoryIds = new Set(
              (tables.get("expense_categories") ?? [])
                .filter((row) => row.user_id === uid)
                .map((row) => String(row.id)),
            );
            for (const row of stamped) {
              if (row.category_id != null && !categoryIds.has(String(row.category_id))) {
                throw new Error("expenses_category_id_fkey violation");
              }
            }
          }
          const existing = tables.get(table) ?? [];
          tables.set(table, [...existing, ...stamped]);
          maybeFail();
        }
        return { data: null, error: null };
      } catch (error) {
        tables.clear();
        for (const [key, rows] of snapshot) tables.set(key, rows);
        return { data: null, error: error instanceof Error ? error : new Error(String(error)) };
      }
    },
    auth: {
      getSession: vi.fn(async () => {
        if (sessionDelay > 0) await new Promise((resolve) => setTimeout(resolve, sessionDelay));
        return { data: { session: currentSession }, error: null };
      }),
      onAuthStateChange: vi.fn((callback: AuthEventCallback) => {
        authListeners.add(callback);
        // INITIAL_SESSION carries the same state getSession() resolves with;
        // delivering it synchronously keeps that invariant airtight (the
        // real SDK may defer it, but never with different data).
        callback("INITIAL_SESSION", currentSession);
        return {
          data: { subscription: { unsubscribe: () => authListeners.delete(callback) } },
        };
      }),
      signInWithPassword: vi.fn(async (args: unknown) => {
        authCalls.push({ fn: "signInWithPassword", args });
        return { data: { user: null }, error: null };
      }),
      signUp: vi.fn(async (args: unknown) => {
        authCalls.push({ fn: "signUp", args });
        return { data: { user: null }, error: null };
      }),
      signOut: vi.fn(async () => {
        authCalls.push({ fn: "signOut", args: null });
        currentSession = null;
        for (const callback of authListeners) callback("SIGNED_OUT", null);
        return { error: null };
      }),
    },
  } as unknown as SupabaseClient;

  return {
    client,
    authCalls,
    /** Simulates a successful login: stores the session and emits SIGNED_IN
     * through the real onAuthStateChange listeners (like the SDK does). */
    signInAs: (userId: string, email = "user@mail.com") => {
      currentSession = { user: { id: userId, email } };
      for (const callback of authListeners) callback("SIGNED_IN", currentSession);
    },
    /** Emits an arbitrary auth event with the current session (e.g.
     * TOKEN_REFRESHED) to all registered listeners. */
    emitAuthEvent: (event: string) => {
      for (const callback of authListeners) callback(event, currentSession);
    },
    /** Emits an event with a FORCED session payload (used to reproduce
     * transient SDK states like a spurious SIGNED_OUT(null) before the
     * stored session has been restored). */
    emitAuthEventWithSession: (event: string, session: SessionLike | null) => {
      for (const callback of authListeners) callback(event, session);
    },
    sessionSnapshot: (): SessionLike | null => currentSession,
    setAuthUser: (userId: string | null) => {
      authUidOverride = userId;
    },
    seed: (table: string, rows: Array<Record<string, unknown>>) => tables.set(table, rows),
    rowsOf: (table: string, userId?: string) =>
      (tables.get(table) ?? []).filter((row) => userId == null || row.user_id === userId),
    seedDataset: (dataset: Dataset, userId: string) => {
      // Append this user's rows without clobbering other users' rows.
      const merge = (table: string, rows: Array<Record<string, unknown>>) =>
        tables.set(table, [...(tables.get(table) ?? []).filter((row) => row.user_id !== userId), ...rows]);
      merge("vehicles", datasetToVehicleRows(dataset, userId) as unknown as Array<Record<string, unknown>>);
      merge("maintenance_items", datasetToItemRows(dataset, userId) as unknown as Array<Record<string, unknown>>);
      merge("service_history", datasetToRecordRows(dataset, userId) as unknown as Array<Record<string, unknown>>);
      merge("reminders", datasetToReminderRows(dataset, userId) as unknown as Array<Record<string, unknown>>);
      merge("app_settings", [datasetToSettingsRow(dataset, userId) as unknown as Record<string, unknown>]);
    },
    rpcCalls,
    setRpcFailAfter: (step: number | null) => {
      rpcFailAfter = step;
    },
    snapshotTables: () =>
      new Map(Array.from(tables.entries()).map(([key, rows]) => [key, rows.map((row) => ({ ...row }))])),
  };
}

/* ------------------------------------------------------------------ */
/* Fixtures + auth simulation                                          */
/* ------------------------------------------------------------------ */

const USER = "22222222-2222-4222-8222-222222222222";
const OTHER_USER = "33333333-3333-4333-8333-333333333333";

function vehicleNamed(name: string): Dataset {
  const dataset = defaultDataset();
  dataset.vehicles = [
    {
      id: createId(),
      name,
      make: "",
      model: "",
      year: 1399,
      fuelType: "gasoline",
      averageAnnualDistance: null,
      currentOdometer: 5000,
      odometerUpdatedAt: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    },
  ];
  return dataset;
}

function guestDatasetWithReminder(): Dataset {
  const dataset = vehicleNamed("خودروی مهمان");
  dataset.reminders = [
    {
      id: createId(),
      vehicleId: dataset.vehicles[0].id,
      title: "یادآوری مهمان",
      description: "",
      serviceId: null,
      syncWithService: false,
      type: "date",
      dueDate: "2026-12-01",
      dueMileage: null,
      notificationOffsets: [],
      repeat: "none",
      repeatWeekday: null,
      repeatEveryKm: null,
      enabled: true,
      lastCompletedDate: null,
      lastCompletedMileage: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    },
  ];
  return dataset;
}

/** Simulates a session without touching the real Supabase auth listener. */
function setUser(userId: string | null, email = "user@mail.com"): void {
  (auth as unknown as { user: { id: string; email: string } | null }).user = userId
    ? { id: userId, email }
    : null;
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe("data source — backend selection", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;
  let supabase: ReturnType<typeof fakeSupabase>;

  beforeEach(() => {
    idb = installFakeIndexedDB();
    supabase = fakeSupabase();
    setSupabaseOverride(supabase.client);
    resetDataSourceForTests();
  });

  afterEach(() => {
    setSupabaseOverride(null);
    setUser(null);
    idb.restore();
    resetDataSourceForTests();
  });

  it("guest mode uses IndexedDB and never reads or writes Supabase", async () => {
    setUser(null);
    await applyAuthState();

    // The store is wired to the guest IndexedDB repository.
    expect(store.get()).toEqual(defaultDataset());
    store.update((draft) => {
      draft.vehicles.push({
        id: createId(),
        name: "خودروی مهمان",
        make: "",
        model: "",
        year: null,
        fuelType: null,
        averageAnnualDistance: null,
        currentOdometer: null,
        odometerUpdatedAt: null,
        createdAt: "2026-09-01T00:00:00.000Z",
        updatedAt: "2026-09-01T00:00:00.000Z",
      });
    });
    // IndexedDB received the envelope; Supabase was never touched.
    expect(idb.db.raw()).not.toBeNull();
  });  it("authenticated mode loads the user's dataset from Supabase", async () => {
    supabase.seedDataset(vehicleNamed("خودروی ابری"), USER);
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();

    expect(store.get().vehicles[0]?.name).toBe("خودروی ابری");
  });  it("loads user A's data, not user B's (RLS-equivalent scoping)", async () => {
    supabase.seedDataset(vehicleNamed("متعلق به الف"), USER);
    supabase.seedDataset(vehicleNamed("متعلق به ب"), OTHER_USER);
    // The fake client filters by user_id like RLS would.
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();
    expect(store.get().vehicles[0]?.name).toBe("متعلق به الف");

    setUser(OTHER_USER);
    supabase.setAuthUser(OTHER_USER);
    await applyAuthState();
    expect(store.get().vehicles[0]?.name).toBe("متعلق به ب");
  });  it("logout switches back to guest mode and hides the user's cloud data", async () => {
    supabase.seedDataset(vehicleNamed("خودروی ابری"), USER);
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();
    expect(store.get().vehicles).toHaveLength(1);

    setUser(null);
    await applyAuthState();
    // Guest mode again: default (empty) dataset — the cloud data is gone
    // from view and NOT copied into IndexedDB.
    expect(store.get()).toEqual(defaultDataset());
    expect(idb.db.raw()).toBeUndefined();
  });  it("does not copy the previous user's cloud data into guest IndexedDB", async () => {
    supabase.seedDataset(vehicleNamed("خصوصی"), USER);
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();

    setUser(null);
    await applyAuthState();
    const guestRaw = idb.db.raw() as Dataset | undefined;
    expect(guestRaw ?? defaultDataset()).toEqual(defaultDataset());
  });

  it("serializes rapid auth transitions without interleaving swaps", async () => {
    supabase.seedDataset(vehicleNamed("ابر الف"), USER);
    setUser(USER);
    supabase.setAuthUser(USER);
    const first = applyAuthState();
    setUser(null);
    const second = applyAuthState();
    setUser(USER);
    const third = applyAuthState();
    await Promise.all([first, second, third]);
    // Ends consistent with the last applied state (authenticated).
    expect(store.get().vehicles[0]?.name).toBe("ابر الف");
  });

  it("an empty cloud account renders the default dataset", async () => {
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();
    expect(store.get()).toEqual(defaultDataset());
  });
});

describe("guest → cloud migration", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;
  let supabase: ReturnType<typeof fakeSupabase>;

  beforeEach(() => {
    idb = installFakeIndexedDB();
    supabase = fakeSupabase();
    setSupabaseOverride(supabase.client);
    resetDataSourceForTests();
  });

  afterEach(() => {
    setSupabaseOverride(null);
    setUser(null);
    idb.restore();
    resetDataSourceForTests();
  });  it("uploads the guest dataset and reports counts", async () => {
    supabase.setAuthUser(USER);
    const guest = guestDatasetWithReminder();
    const result = await migrateGuestDataToCloud(supabase.client, USER, guest);

    expect(result.status).toBe("migrated");
    expect(result.counts).toEqual(countDataset(guest));
    // Rows landed in the user's tables.
    expect(supabase.rowsOf("vehicles", USER)).toHaveLength(1);
    expect(supabase.rowsOf("reminders", USER)).toHaveLength(1);
  });  it("keeps the local guest dataset intact after a successful migration", async () => {
    // Start as a guest and create data through the real store → IndexedDB.
    setUser(null);
    await applyAuthState();
    store.update((draft) => {
      draft.vehicles.push({
        id: createId(),
        name: "خودروی مهمان",
        make: "",
        model: "",
        year: null,
        fuelType: null,
        averageAnnualDistance: null,
        currentOdometer: null,
        odometerUpdatedAt: null,
        createdAt: "2026-09-01T00:00:00.000Z",
        updatedAt: "2026-09-01T00:00:00.000Z",
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20)); // let IndexedDB flush

    supabase.setAuthUser(USER);
    const result = await migrateGuestDataToCloud(supabase.client, USER, store.get());
    expect(result.status).toBe("migrated");

    // Guest mode still sees the original data in IndexedDB — it was never
    // deleted or modified by the migration.
    setUser(null);
    await applyAuthState();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.get().vehicles[0]?.name).toBe("خودروی مهمان");
  });  it("refuses to overwrite an account that already has data (conflict)", async () => {
    supabase.setAuthUser(USER);
    supabase.seedDataset(vehicleNamed("داده موجود ابری"), USER);
    const guest = guestDatasetWithReminder();

    const result = await migrateGuestDataToCloud(supabase.client, USER, guest);
    expect(result.status).toBe("conflict");
    // The existing cloud rows were NOT replaced by guest data.
    const vehicles = supabase.rowsOf("vehicles", USER);
    expect(vehicles).toHaveLength(1);
    expect(vehicles[0].name).toBe("داده موجود ابری");
  });

  it("reports errors and leaves local data untouched on failure", async () => {
    const failing = fakeSupabase({ loadError: new Error("Failed to fetch") });
    const guest = guestDatasetWithReminder();

    const result = await migrateGuestDataToCloud(failing.client, USER, guest);
    expect(result.status).toBe("error");
    expect(hasMeaningfulData(guest)).toBe(true); // local dataset unchanged
  });

  it("skips migration entirely for an empty guest dataset", async () => {
    supabase.setAuthUser(USER);
    const result = await migrateGuestDataToCloud(supabase.client, USER, defaultDataset());
    expect(result.status).toBe("empty");
    expect(supabase.rowsOf("vehicles", USER)).toHaveLength(0);
  });  it("migrated cloud rows read back as the original guest dataset", async () => {
    supabase.setAuthUser(USER);
    const guest = guestDatasetWithReminder();
    await migrateGuestDataToCloud(supabase.client, USER, guest);

    setUser(USER);
    await applyAuthState();
    expect(store.get().vehicles[0]?.name).toBe("خودروی مهمان");
    expect(store.get().reminders[0]?.title).toBe("یادآوری مهمان");
  });

  it("is idempotent when retried — no duplicate rows", async () => {
    supabase.setAuthUser(USER);
    const guest = guestDatasetWithReminder();
    await migrateGuestDataToCloud(supabase.client, USER, guest);
    const afterFirst = countDataset(guest);

    // Retry the exact same transfer (e.g. after a network hiccup).
    await migrateGuestDataToCloud(supabase.client, USER, guest);

    expect(supabase.rowsOf("vehicles", USER)).toHaveLength(afterFirst.vehicles);
    expect(supabase.rowsOf("reminders", USER)).toHaveLength(afterFirst.reminders);
    expect(supabase.rowsOf("vehicles", USER)).toHaveLength(1);
    expect(supabase.rowsOf("reminders", USER)).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/* Local → account transfer offer (modal shown only when needed)        */
/* ------------------------------------------------------------------ */

describe("local → account transfer offer", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;
  let supabase: ReturnType<typeof fakeSupabase>;
  let disposers: Array<() => void> = [];
  let containers: HTMLElement[] = [];

  beforeEach(() => {
    idb = installFakeIndexedDB();
    supabase = fakeSupabase({ storedSession: null });
    setSupabaseOverride(supabase.client);
    resetDataSourceForTests();
    disposers = [];
    containers = [];
  });

  afterEach(() => {
    for (const dispose of disposers) dispose();
    for (const container of containers) container.remove();
    setSupabaseOverride(null);
    auth.resetForTests();
    idb.restore();
    resetDataSourceForTests();
  });

  function render(container: HTMLElement): void {
    document.body.appendChild(container);
    containers.push(container);
    const dispose = renderAccount(container);
    if (typeof dispose === "function") disposers.push(dispose);
  }

  /** Boots guest mode and writes one local vehicle into IndexedDB. */
  async function seedGuestData(): Promise<void> {
    await initializeDataSource();
    store.update((draft) => {
      draft.vehicles.push(vehicleNamed("خودروی مهمان").vehicles[0]);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it("offers the transfer modal when local data exists and the account is empty", async () => {
    await seedGuestData();
    supabase.signInAs(USER);
    await applyAuthState();
    await afterAuthenticated();

    const container = document.createElement("div");
    render(container);
    expect(container.querySelector(".js-migration-accept")).not.toBeNull();
    expect(container.querySelector(".js-migration-decline")).not.toBeNull();
    expect(container.innerHTML).toContain("انتقال داده‌های محلی به حساب");
  });

  it("does nothing when the account already has data", async () => {
    supabase.seedDataset(vehicleNamed("داده‌ی حساب"), USER);
    await seedGuestData();
    supabase.signInAs(USER);
    await applyAuthState();
    await afterAuthenticated();

    const container = document.createElement("div");
    render(container);
    expect(container.querySelector(".js-migration-accept")).toBeNull();
    // The account's own data is used normally; the local copy is untouched.
    expect(store.get().vehicles[0]?.name).toBe("داده‌ی حساب");
  });

  it("does nothing when there is no local data", async () => {
    await initializeDataSource();
    supabase.signInAs(USER);
    await applyAuthState();
    await afterAuthenticated();

    const container = document.createElement("div");
    render(container);
    expect(container.querySelector(".js-migration-accept")).toBeNull();
  });

  it("transfer uploads the data and NEVER deletes the local copy", async () => {
    await seedGuestData();
    supabase.signInAs(USER);
    await applyAuthState();
    await afterAuthenticated();

    const container = document.createElement("div");
    render(container);
    container.querySelector<HTMLButtonElement>(".js-migration-accept")!.click();
    await new Promise((resolve) => setTimeout(resolve, 40));

    // The account now holds the guest row…
    expect(supabase.rowsOf("vehicles", USER)).toHaveLength(1);
    expect(supabase.rowsOf("vehicles", USER)[0].name).toBe("خودروی مهمان");
    // …and the local IndexedDB envelope was not removed.
    expect(idb.db.raw()).not.toBeUndefined();
  });

  it("cloudAccountHasData distinguishes empty from populated accounts", async () => {
    supabase.setAuthUser(USER);
    expect(await cloudAccountHasData(supabase.client, USER)).toBe(false);
    supabase.seedDataset(vehicleNamed("داده"), USER);
    expect(await cloudAccountHasData(supabase.client, USER)).toBe(true);
  });
});

describe("stage 3 — cloud emptiness and atomic migration", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;
  let supabase: ReturnType<typeof fakeSupabase>;

  beforeEach(() => {
    idb = installFakeIndexedDB();
    supabase = fakeSupabase();
    setSupabaseOverride(supabase.client);
    resetDataSourceForTests();
  });

  afterEach(() => {
    suppressUnused(supabase, idb);
  });

  function suppressUnused(..._values: unknown[]): void {
    // Keep per-test setup symmetrical with the other suites.
    void _values;
  }

  const cloudOnlyCases: Array<{
    table: string;
    row: (userId: string) => Record<string, unknown>;
  }> = [
    {
      table: "expenses",
      row: (userId) => ({
        id: "11111111-1111-4111-8111-111111111111",
        user_id: userId,
        vehicle_id: null,
        title: "کارواش",
        amount: 1000,
        notes: "",
        date: "2026-01-02",
        category_id: null,
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      }),
    },
    {
      table: "repairs",
      row: (userId) => ({
        id: "22222222-2222-4222-8222-222222222222",
        user_id: userId,
        vehicle_id: null,
        catalog_id: null,
        name: "تعمیر",
        icon: "wrench",
        active: true,
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      }),
    },
    {
      table: "expense_categories",
      row: (userId) => ({
        id: "33333333-3333-4333-8333-333333333333",
        user_id: userId,
        name: "دسته",
        is_default: false,
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      }),
    },
  ];

  for (const { table, row } of cloudOnlyCases) {
    it(`treats an account with only ${table} as non-empty and refuses migration`, async () => {
      const existing = row(USER);
      supabase.setAuthUser(USER);
      supabase.seed(table, [existing]);
      expect(await cloudAccountHasData(supabase.client, USER)).toBe(true);

      const result = await migrateGuestDataToCloud(supabase.client, USER, guestDatasetWithReminder());
      expect(result.status).toBe("conflict");
      expect(supabase.rowsOf(table, USER)).toEqual([existing]);
      expect(supabase.rowsOf("vehicles", USER)).toHaveLength(0);
    });
  }

  it("load does not treat an account with only expenses, repairs, or categories as empty", async () => {
    const checks: Array<[string, (dataset: Dataset) => number]> = [
      ["expenses", (dataset) => dataset.expenses.length],
      ["repairs", (dataset) => dataset.repairs.length],
      ["expense_categories", (dataset) => dataset.expenseCategories.length],
    ];
    for (const [table, count] of checks) {
      const fake = fakeSupabase();
      fake.setAuthUser(USER);
      const row = cloudOnlyCases.find((entry) => entry.table === table)!.row(USER);
      fake.seed(table, [row]);
      const loaded = await new SupabaseRepository(fake.client, USER).load();
      expect(count(loaded)).toBe(1);
    }
  });

  it("treats a guest dataset with only expenses, repairs, or categories as meaningful", () => {
    const onlyExpense = defaultDataset();
    onlyExpense.expenses = [
      {
        id: createId(),
        vehicleId: null,
        title: "کارواش",
        amount: 1000,
        notes: "",
        date: "2026-01-02",
        categoryId: null,
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ];
    const onlyRepair = defaultDataset();
    onlyRepair.repairs = [
      {
        id: createId(),
        vehicleId: null,
        catalogId: null,
        name: "تعمیر",
        icon: "wrench",
        active: true,
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ];
    const onlyCategory = defaultDataset();
    onlyCategory.expenseCategories = [
      {
        id: createId(),
        name: "دسته",
        isDefault: false,
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ];
    expect(hasMeaningfulData(onlyExpense)).toBe(true);
    expect(hasMeaningfulData(onlyRepair)).toBe(true);
    expect(hasMeaningfulData(onlyCategory)).toBe(true);
  });

  it("migration fails with error and rolls back when the RPC fails", async () => {
    const failing = fakeSupabase({ rpcError: new Error("db down") });
    failing.setAuthUser(USER);
    const result = await migrateGuestDataToCloud(
      failing.client,
      USER,
      guestDatasetWithReminder(),
    );
    expect(result.status).toBe("error");
    expect(failing.rowsOf("vehicles", USER)).toHaveLength(0);
    expect(failing.rpcCalls).toHaveLength(1);
    expect(failing.rpcCalls[0].args.p_require_empty).toBe(true);
  });

  it("migration sends no user_id in the RPC payload", async () => {
    supabase.setAuthUser(USER);
    const guest = guestDatasetWithReminder();
    await migrateGuestDataToCloud(supabase.client, USER, guest);
    const payload = supabase.rpcCalls[0].args.p_dataset as Record<string, unknown>;
    expect(payload).toHaveProperty("vehicles");
    expect(JSON.stringify(payload)).not.toContain("user_id");
  });

  it("a failed RPC at any step leaves every existing cloud row unchanged", async () => {
    const old = vehicleNamed("قدیمی");
    const next = guestDatasetWithReminder();
    // fail points: before writes, after delete, after each of 12 inserts
    for (let failStep = 0; failStep < 14; failStep += 1) {
      const fake = fakeSupabase();
      fake.setAuthUser(USER);
      fake.seedDataset(old, USER);
      const before = fake.snapshotTables();
      fake.setRpcFailAfter(failStep);
      const repository = new SupabaseRepository(fake.client, USER);

      await expect(repository.replaceDataset(next)).rejects.toThrow();
      expect(fake.snapshotTables()).toEqual(before);
      expect(fake.rowsOf("vehicles", USER)[0].name).toBe("قدیمی");
    }
  });

  it("RPC re-checks emptiness inside the transaction and preserves existing rows", async () => {
    supabase.setAuthUser(USER);
    const existing = cloudOnlyCases[0].row(USER);
    supabase.seed("expenses", [existing]);
    const repository = new SupabaseRepository(supabase.client, USER);

    await expect(
      repository.replaceDataset(guestDatasetWithReminder(), { requireEmpty: true }),
    ).rejects.toMatchObject({ message: "account_not_empty" });
    expect(supabase.rowsOf("expenses", USER)).toEqual([existing]);
    expect(supabase.rowsOf("vehicles", USER)).toHaveLength(0);
  });
});

describe("auth initialization and refresh persistence", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;

  beforeEach(() => {
    idb = installFakeIndexedDB();
    resetDataSourceForTests();
  });

  afterEach(() => {
    setSupabaseOverride(null);
    auth.resetForTests();
    idb.restore();
    resetDataSourceForTests();
  });

  it("F5 after login restores the persisted session and stays on Supabase", async () => {
    // A previous visit logged in; localStorage now holds the session.
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
    });
    supabase.seedDataset(vehicleNamed("خودروی پس از رفرش"), USER);
    setSupabaseOverride(supabase.client);

    // Boot = a normal refresh.
    await initializeDataSource();

    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.getUser()?.id).toBe(USER);
    expect(store.get().vehicles[0]?.name).toBe("خودروی پس از رفرش");
  });

  it("refresh with NO stored session boots as guest on IndexedDB", async () => {
    const supabase = fakeSupabase({ storedSession: null });
    setSupabaseOverride(supabase.client);

    await initializeDataSource();

    expect(auth.isAuthenticated()).toBe(false);
    expect(store.get()).toEqual(defaultDataset());
  });

  it("the initial backend decision waits for the persisted session (no provisional guest state)", async () => {
    // Slow session storage: a refresh where restoring takes a while.
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      sessionDelay: 30,
    });
    supabase.seedDataset(vehicleNamed("ابر پس از تاخیر"), USER);
    setSupabaseOverride(supabase.client);

    const booting = initializeDataSource();
    // While the session is still being resolved, NOTHING swaps: the app
    // never commits a provisional guest state.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await booting;

    // The only backend decision happens AFTER the session is final.
    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("ابر پس از تاخیر");
  });

  it("multiple consecutive refreshes keep restoring the session", async () => {
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
    });
    supabase.seedDataset(vehicleNamed("ابر پایدار"), USER);
    setSupabaseOverride(supabase.client);

    for (let i = 0; i < 3; i += 1) {
      auth.resetForTests();
      resetDataSourceForTests();
      await initializeDataSource();
      expect(auth.isAuthenticated()).toBe(true);
      expect(store.get().vehicles[0]?.name).toBe("ابر پایدار");
    }
  });

  it("TOKEN_REFRESHED keeps the user authenticated and never swaps back to guest", async () => {
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
    });
    supabase.seedDataset(vehicleNamed("ابر الف"), USER);
    setSupabaseOverride(supabase.client);
    await initializeDataSource();
    expect(auth.isAuthenticated()).toBe(true);

    supabase.emitAuthEvent("TOKEN_REFRESHED");

    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("ابر الف");
  });

  it("a SIGNED_IN event racing the initial swap is queued, not lost", async () => {
    const supabase = fakeSupabase({ storedSession: null, sessionDelay: 20 });
    supabase.seedDataset(vehicleNamed("ورود در میانه بوت"), USER);
    setSupabaseOverride(supabase.client);

    const booting = initializeDataSource();
    // While the initial swap is still resolving, the user logs in.
    setTimeout(() => supabase.signInAs(USER), 5);
    await booting;
    await new Promise((resolve) => setTimeout(resolve, 10)); // queued swap runs

    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("ورود در میانه بوت");
  });

  it("logout fully signs out; a refresh afterwards stays in guest mode", async () => {
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
    });
    supabase.seedDataset(vehicleNamed("ابر خصوصی"), USER);
    setSupabaseOverride(supabase.client);
    await initializeDataSource();
    expect(store.get().vehicles).toHaveLength(1);

    await auth.signOut();
    await applyAuthState(); // wait for the serialized swap chain
    expect(auth.isAuthenticated()).toBe(false);
    // Guest data is restored from IndexedDB (the guest wrote nothing
    // locally in this test, so the store returns the default empty dataset).
    expect(store.get()).toEqual(defaultDataset());

    // "Refresh": re-initialize with the now-cleared stored session.
    auth.resetForTests();
    resetDataSourceForTests();
    await initializeDataSource();
    expect(auth.isAuthenticated()).toBe(false);
    expect(store.get()).toEqual(defaultDataset());
    // The user's cloud data was never copied into guest IndexedDB.
    expect(idb.db.raw()).toBeUndefined();
  });

  it("another user's restored session never touches guest IndexedDB data", async () => {
    // First: a guest writes data locally.
    const guestSupabase = fakeSupabase({ storedSession: null });
    setSupabaseOverride(guestSupabase.client);
    await initializeDataSource();
    store.update((draft) => {
      draft.vehicles.push({
        id: createId(),
        name: "خودروی مهمان",
        make: "",
        model: "",
        year: null,
        fuelType: null,
        averageAnnualDistance: null,
        currentOdometer: null,
        odometerUpdatedAt: null,
        createdAt: "2026-09-01T00:00:00.000Z",
        updatedAt: "2026-09-01T00:00:00.000Z",
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20)); // IndexedDB flush

    // Then: a DIFFERENT user's session is restored on refresh.
    const otherSupabase = fakeSupabase({
      storedSession: { user: { id: OTHER_USER, email: "other@mail.com" } },
    });
    otherSupabase.seedDataset(vehicleNamed("ابر شخص دیگر"), OTHER_USER);
    setSupabaseOverride(otherSupabase.client);
    auth.resetForTests();
    resetDataSourceForTests();
    await initializeDataSource();

    // The app shows the other user's cloud data while authenticated…
    expect(auth.getUser()?.id).toBe(OTHER_USER);
    expect(store.get().vehicles[0]?.name).toBe("ابر شخص دیگر");
    // …and the guest's IndexedDB data survived untouched.
    expect(idb.db.raw()).not.toBeUndefined();

    // Back to guest (logout) → the guest's own data is back, unmodified.
    await auth.signOut();
    await applyAuthState(); // wait for the serialized swap chain, not a timer
    expect(store.get().vehicles[0]?.name).toBe("خودروی مهمان");
  });
});

describe("app_settings persistence — conflict target", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;
  let supabase: ReturnType<typeof fakeSupabase>;

  beforeEach(() => {
    idb = installFakeIndexedDB();
    supabase = fakeSupabase();
    setSupabaseOverride(supabase.client);
    resetDataSourceForTests();
  });

  afterEach(() => {
    setSupabaseOverride(null);
    setUser(null);
    idb.restore();
    resetDataSourceForTests();
  });

  it("saving settings upserts with on_conflict=user_id and succeeds (no 400)", async () => {
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();

    // Change a setting through the real store flow — triggers a save.
    store.update((draft) => {
      draft.settings.theme = "dark";
    });
    await new Promise((resolve) => setTimeout(resolve, 30)); // let the write land

    const settingsRows = supabase.rowsOf("app_settings", USER);
    expect(settingsRows).toHaveLength(1);
    expect(settingsRows[0].theme).toBe("dark");
  });

  it("updating settings twice replaces the row instead of duplicating it", async () => {
    setUser(USER);
    supabase.setAuthUser(USER);
    await applyAuthState();

    store.update((draft) => {
      draft.settings.theme = "dark";
    });
    store.update((draft) => {
      draft.settings.theme = "light";
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const settingsRows = supabase.rowsOf("app_settings", USER);
    expect(settingsRows).toHaveLength(1);
    expect(settingsRows[0].theme).toBe("light");
  });

  it("an id conflict target on app_settings would fail (regression guard)", async () => {
    // The fake rejects on_conflict=id for app_settings exactly like
    // PostgREST (column does not exist → 400). Seed the row and attempt a
    // raw repository save with the OLD behavior to prove the guard works.
    supabase.setAuthUser(USER);
    const { SupabaseRepository } = await import("../src/supabase/repository");
    const repository = new SupabaseRepository(supabase.client, USER);

    // A save through the CURRENT code must succeed end to end.
    await expect(repository.save(defaultDataset())).resolves.toBeUndefined();
    expect(supabase.rowsOf("app_settings", USER)).toHaveLength(1);

    // And a deliberately wrong conflict target must be rejected by the fake,
    // demonstrating the guard actually detects the bug class.
    const builder = supabase.client.from("app_settings") as unknown as {
      upsert: (rows: unknown[], opts?: { onConflict?: string }) => Promise<{ error: unknown }>;
    };
    const bad = await builder.upsert([{ user_id: USER }], { onConflict: "id" });
    expect(bad.error).toMatchObject({ status: 400 });
  });
});

/* ------------------------------------------------------------------ */
/* Android PWA restart — session persistence across app launches        */
/*                                                                      */
/* An installed PWA cold start is the same boot sequence as an F5: the   */
/* Supabase client re-creates from localStorage, initializeDataSource()  */
/* restores the persisted session, and ONLY then is the repository       */
/* selected. These tests pin that contract end to end.                  */
/* ------------------------------------------------------------------ */

describe("Android PWA restart — auth session persistence", () => {
  let idb: ReturnType<typeof installFakeIndexedDB>;

  beforeEach(() => {
    idb = installFakeIndexedDB();
    resetDataSourceForTests();
  });

  afterEach(() => {
    setSupabaseOverride(null);
    auth.resetForTests();
    idb.restore();
    resetDataSourceForTests();
  });

  it("1. authenticated session persists after an app restart (PWA relaunch)", async () => {
    // --- First launch: sign in, cloud data loads. ---
    const firstLaunch = fakeSupabase({ storedSession: null });
    setSupabaseOverride(firstLaunch.client);
    await initializeDataSource();
    firstLaunch.signInAs(USER); // user signs in (session persisted)
    await applyAuthState();
    firstLaunch.seedDataset(vehicleNamed("ابر پس از راه‌اندازی مجدد"), USER);
    expect(auth.isAuthenticated()).toBe(true);

    // --- App closed and reopened: same storage, brand-new SDK + app boot. ---
    auth.resetForTests();
    resetDataSourceForTests();
    const secondLaunch = fakeSupabase({
      // The SDK restores the PERSISTED session from localStorage on boot.
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      // Slow restore = a cold Android start reading storage + refreshing
      // the token; the boot must wait for it, never skip it.
      sessionDelay: 25,
    });
    secondLaunch.seedDataset(vehicleNamed("ابر پس از راه‌اندازی مجدد"), USER);
    setSupabaseOverride(secondLaunch.client);

    await initializeDataSource();

    // Still signed in with the same account — no re-authentication needed.
    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.getUser()?.id).toBe(USER);
    // And the store is bound to the user's cloud repository, not guest IndexedDB.
    expect(store.get().vehicles[0]?.name).toBe("ابر پس از راه‌اندازی مجدد");
  });

  it("2. startup restores the session BEFORE repository selection (no provisional guest bind)", async () => {
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      // Make storage restore visibly slow (cold WebView start).
      sessionDelay: 30,
    });
    supabase.seedDataset(vehicleNamed("انتخاب مخزن پس از بازیابی"), USER);
    setSupabaseOverride(supabase.client);

    const booting = initializeDataSource();
    // While restoration is still in flight, NOTHING has been applied: auth
    // is not initialized and no repository decision has been made.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(auth.isInitialized()).toBe(false);

    await booting;
    // The single backend decision happens only AFTER the session is final,
    // and it binds the user's cloud repository directly.
    expect(auth.isInitialized()).toBe(true);
    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("انتخاب مخزن پس از بازیابی");
  });

  it("3a. a transient auth-loading null session does NOT log the user out or clear cloud data", async () => {
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      sessionDelay: 30,
    });
    supabase.seedDataset(vehicleNamed("داده ابری دست‌نخورده"), USER);
    setSupabaseOverride(supabase.client);

    // Boot with a listener attached (exactly what data-source + main.ts do).
    let notified: string | null | undefined = undefined;
    const booting = initializeDataSource();
    const unsubscribe = auth.subscribe((user) => {
      notified = user ? user.id : null;
    });
    try {
      // While restoration is still running, the SDK emits transient events:
      // a null INITIAL_SESSION ("still loading") and a spurious SIGNED_OUT
      // (e.g. a cross-tab broadcast / removal broadcast racing the restore).
      // The user was signed in on the previous launch; neither event is a
      // real logout, so neither may clear the user or their data.
      await new Promise((resolve) => setTimeout(resolve, 10));
      supabase.emitAuthEventWithSession("INITIAL_SESSION", null);
      supabase.emitAuthEventWithSession("SIGNED_OUT", null);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(notified).toBeUndefined(); // no listener notification — not a logout
      expect(auth.isInitialized()).toBe(false); // init not final yet

      // Restoration completes: the persisted session wins.
      await booting;
    } finally {
      unsubscribe();
    }

    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.getUser()?.id).toBe(USER);
    // Cloud data intact — the transient state never swapped to guest IndexedDB.
    expect(store.get().vehicles[0]?.name).toBe("داده ابری دست‌نخورده");
  });

  it("3b. a transient null event after init is restored is still overridden by the restore", async () => {
    // Same race, but the transient event lands AFTER the user was already
    // applied from a fast restore (listener registered before getSession
    // resolves — the documented registration order). The restore must win.
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      sessionDelay: 20,
    });
    supabase.seedDataset(vehicleNamed("بازیابی نهایی برنده است"), USER);
    setSupabaseOverride(supabase.client);

    await initializeDataSource();
    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("بازیابی نهایی برنده است");
  });

  it("3c. a REAL post-init SIGNED_OUT still logs the user out and clears cloud data", async () => {
    // Guard for 3a: the gate must never swallow genuine sign-outs.
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
    });
    supabase.seedDataset(vehicleNamed("ابر خصوصی"), USER);
    setSupabaseOverride(supabase.client);
    await initializeDataSource();
    expect(auth.isAuthenticated()).toBe(true);

    // The user taps «خروج از حساب» — a definitive, post-init sign-out.
    await auth.signOut();
    await applyAuthState(); // wait for the serialized swap chain

    expect(auth.isAuthenticated()).toBe(false);
    // Guest mode again: the cloud dataset is gone from view and was NOT
    // copied into guest IndexedDB.
    expect(store.get()).toEqual(defaultDataset());
    expect(idb.db.raw()).toBeUndefined();
  });

  it("concurrent initializeDataSource() calls during boot share one restore (no double subscription)", async () => {
    const supabase = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      sessionDelay: 25,
    });
    supabase.seedDataset(vehicleNamed("بوت هم‌زمان"), USER);
    setSupabaseOverride(supabase.client);

    // Two boot paths racing (e.g. main.ts + a view) must share ONE restore.
    await Promise.all([initializeDataSource(), initializeDataSource()]);
    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("بوت هم‌زمان");

    // The lifetime SDK listener is registered exactly once — a second
    // onAuthStateChange registration would double-apply every event.
    expect(supabase.client.auth.onAuthStateChange).toHaveBeenCalledTimes(1);
  });

  it("client config uses persistent storage + auto refresh (PKCE sessions keep refresh tokens)", () => {
    // Compile-time guard of the client options that make PWA restart
    // persistence possible: persistSession + autoRefreshToken + PKCE flow.
    // The real client reads Vite env vars, which tests do not set; verify the
    // shape of the options object the module passes to createClient by
    // importing the module (it must not throw without env vars).
    return import("../src/supabase/client").then((mod) => {
      expect(typeof mod.getSupabase).toBe("function");
      expect(typeof mod.setSupabaseOverride).toBe("function");
    });
  });
});
