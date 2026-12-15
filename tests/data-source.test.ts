// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { datasetToCloudPayload } from "../src/supabase/cloud-dataset";
import { AuthRequiredError } from "../src/persistence/write-errors";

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

/** Minimal Supabase double: RLS-scoped tables + auth SDK + atomic RPC. */
interface SessionLike {
  user: { id: string; email: string };
}

function fakeSupabase(options?: {
  storedSession?: SessionLike | null;
  rpcError?: Error;
  loadError?: Error;
}) {
  const tables = new Map<string, Array<Record<string, unknown>>>();
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let selectCalls = 0;
  let currentSession: SessionLike | null = options?.storedSession ?? null;
  const authListeners = new Set<(event: string, session: SessionLike | null) => void>();

  const payloadToTable: Record<string, string> = {
    vehicles: "vehicles",
    maintenanceItems: "maintenance_items",
    serviceHistory: "service_history",
    reminders: "reminders",
    tires: "tires",
    tireEvents: "tire_events",
    tireEventItems: "tire_event_items",
    repairs: "repairs",
    repairHistory: "repair_history",
    expenses: "expenses",
    expenseCategories: "expense_categories",
  };

  const uid = () => currentSession?.user.id ?? null;

  const builderFor = (table: string, state: { single: boolean }) => {
    const builder = {
      select: () => builder,
      maybeSingle: () => {
        state.single = true;
        return builder;
      },
      then: (resolve: (result: { data: unknown; error: unknown }) => void) => {
        selectCalls += 1;
        if (options?.loadError) {
          resolve({ data: null, error: options.loadError });
          return;
        }
        const visible = (tables.get(table) ?? []).filter((row) => row.user_id === uid());
        resolve({ data: state.single ? (visible[0] ?? null) : visible, error: null });
      },
    };
    return builder;
  };

  const seedDataset = (dataset: Dataset, userId: string) => {
    const payload = datasetToCloudPayload(dataset, userId) as unknown as Record<string, unknown>;
    for (const [key, table] of Object.entries(payloadToTable)) {
      const rows = (payload[key] as Array<Record<string, unknown>>) ?? [];
      tables.set(table, [
        ...(tables.get(table) ?? []).filter((row) => row.user_id !== userId),
        ...rows.map((row) => ({ ...row, user_id: userId })),
      ]);
    }
    const settings = payload.settings as Record<string, unknown>;
    tables.set("app_settings", [
      ...(tables.get("app_settings") ?? []).filter((row) => row.user_id !== userId),
      { ...settings, user_id: userId },
    ]);
  };

  const client = {
    from: (table: string) => builderFor(table, { single: false }),
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn !== "replace_user_dataset") {
        return { data: null, error: { message: `unknown rpc: ${fn}` } };
      }
      if (options?.rpcError) return { data: null, error: options.rpcError };
      const userId = uid();
      if (!userId) return { data: null, error: { message: "not authenticated" } };
      const dataset = (args.p_dataset ?? {}) as Record<string, unknown>;
      for (const table of [...Object.values(payloadToTable), "app_settings"]) {
        tables.set(
          table,
          (tables.get(table) ?? []).filter((row) => row.user_id !== userId),
        );
      }
      for (const [key, table] of Object.entries(payloadToTable)) {
        const rows = (dataset[key] as Array<Record<string, unknown>>) ?? [];
        tables.set(table, [
          ...(tables.get(table) ?? []),
          ...rows.map((row) => ({ ...row, user_id: userId })),
        ]);
      }
      const settings = dataset.settings as Record<string, unknown>;
      if (settings) {
        tables.set("app_settings", [
          ...(tables.get("app_settings") ?? []),
          { ...settings, user_id: userId },
        ]);
      }
      return { data: null, error: null };
    }),
    auth: {
      getSession: vi.fn(async () => ({ data: { session: currentSession }, error: null })),
      onAuthStateChange: vi.fn(
        (callback: (event: string, session: SessionLike | null) => void) => {
          authListeners.add(callback);
          callback("INITIAL_SESSION", currentSession);
          return {
            data: { subscription: { unsubscribe: () => authListeners.delete(callback) } },
          };
        },
      ),
      signOut: vi.fn(async () => {
        currentSession = null;
        for (const callback of authListeners) callback("SIGNED_OUT", null);
        return { error: null };
      }),
    },
  } as unknown as SupabaseClient;

  return {
    client,
    rpcCalls,
    selectCalls: () => selectCalls,
    seedDataset,
    rowsOf: (table: string, userId?: string) =>
      (tables.get(table) ?? []).filter((row) => userId == null || row.user_id === userId),
    signInAs: (userId: string, email = "user@mail.com") => {
      currentSession = { user: { id: userId, email } };
      for (const callback of authListeners) callback("SIGNED_IN", currentSession);
    },
  };
}

describe("data source — Supabase only", () => {
  let supabase: ReturnType<typeof fakeSupabase>;

  beforeEach(() => {
    supabase = fakeSupabase();
    setSupabaseOverride(supabase.client);
    resetDataSourceForTests();
  });

  afterEach(() => {
    setSupabaseOverride(null);
    auth.resetForTests();
    resetDataSourceForTests();
  });

  it("guest mode is read-only and never reads or writes Supabase", async () => {
    await initializeDataSource();
    expect(auth.isAuthenticated()).toBe(false);
    expect(store.get()).toEqual(defaultDataset());
    expect(store.canWrite()).toBe(false);

    const before = store.get();
    await expect(
      store.commit((draft) => {
        draft.vehicles.push(vehicleNamed("مهمان").vehicles[0]);
      }),
    ).rejects.toBeInstanceOf(AuthRequiredError);
    expect(store.get()).toBe(before);
    expect(supabase.rpcCalls).toHaveLength(0);
    expect(supabase.selectCalls()).toBe(0);
  });

  it("authenticated mode loads the user's dataset from Supabase", async () => {
    const fake = fakeSupabase({ storedSession: { user: { id: USER, email: "user@mail.com" } } });
    fake.seedDataset(vehicleNamed("خودروی ابری"), USER);
    setSupabaseOverride(fake.client);
    await initializeDataSource();

    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("خودروی ابری");
    expect(store.canWrite()).toBe(true);
  });

  it("loads only the signed-in user's rows (RLS scoping)", async () => {
    const fake = fakeSupabase({ storedSession: { user: { id: USER, email: "user@mail.com" } } });
    fake.seedDataset(vehicleNamed("متعلق به الف"), USER);
    fake.seedDataset(vehicleNamed("متعلق به ب"), OTHER_USER);
    setSupabaseOverride(fake.client);
    await initializeDataSource();
    expect(store.get().vehicles[0]?.name).toBe("متعلق به الف");

    fake.signInAs(OTHER_USER, "b@mail.com");
    await applyAuthState();
    expect(store.get().vehicles[0]?.name).toBe("متعلق به ب");
  });

  it("writes go through replace_user_dataset and survive a refresh", async () => {
    const fake = fakeSupabase({ storedSession: { user: { id: USER, email: "user@mail.com" } } });
    setSupabaseOverride(fake.client);
    await initializeDataSource();

    await store.commit((draft) => {
      draft.vehicles.push(vehicleNamed("ذخیره‌شده در ابر").vehicles[0]);
    });

    expect(store.get().vehicles[0]?.name).toBe("ذخیره‌شده در ابر");
    expect(fake.rpcCalls).toHaveLength(1);
    expect(fake.rpcCalls[0].fn).toBe("replace_user_dataset");
    expect(JSON.stringify(fake.rpcCalls[0].args.p_dataset)).not.toContain("user_id");
    expect(fake.rowsOf("vehicles", USER)).toHaveLength(1);

    // Refresh: a fresh boot restores the session from storage and reloads Supabase.
    auth.resetForTests();
    resetDataSourceForTests();
    await initializeDataSource();
    expect(auth.isAuthenticated()).toBe(true);
    expect(store.get().vehicles[0]?.name).toBe("ذخیره‌شده در ابر");
  });

  it("a failed Supabase write rejects and does not update the store", async () => {
    const fake = fakeSupabase({
      storedSession: { user: { id: USER, email: "user@mail.com" } },
      rpcError: new Error("RLS denied"),
    });
    setSupabaseOverride(fake.client);
    await initializeDataSource();
    const before = store.get();

    await expect(
      store.commit((draft) => {
        draft.vehicles.push(vehicleNamed("نباید ذخیره شود").vehicles[0]);
      }),
    ).rejects.toThrow("RLS denied");
    expect(store.get()).toBe(before);
    expect(store.get().vehicles).toHaveLength(0);
  });

  it("logout clears cloud data from view and returns to read-only guest mode", async () => {
    const fake = fakeSupabase({ storedSession: { user: { id: USER, email: "user@mail.com" } } });
    fake.seedDataset(vehicleNamed("خصوصی"), USER);
    setSupabaseOverride(fake.client);
    await initializeDataSource();
    expect(store.get().vehicles).toHaveLength(1);

    await auth.signOut();
    await applyAuthState();
    expect(auth.isAuthenticated()).toBe(false);
    expect(store.get()).toEqual(defaultDataset());
    expect(store.canWrite()).toBe(false);

    await expect(
      store.commit((draft) => {
        draft.exportedAt = "2026-01-01T00:00:00.000Z";
      }),
    ).rejects.toBeInstanceOf(AuthRequiredError);
    // The user's cloud rows are untouched and no new RPC was sent.
    expect(fake.rowsOf("vehicles", USER)).toHaveLength(1);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  it("serializes rapid auth transitions without interleaving swaps", async () => {
    const fake = fakeSupabase({ storedSession: { user: { id: USER, email: "user@mail.com" } } });
    fake.seedDataset(vehicleNamed("ابر الف"), USER);
    setSupabaseOverride(fake.client);
    const first = initializeDataSource();
    auth.setUserDirect(null);
    const second = applyAuthState();
    auth.setUserDirect({ id: USER, email: "user@mail.com", hasPassword: true });
    const third = applyAuthState();
    await Promise.all([first, second, third]);
    expect(store.get().vehicles[0]?.name).toBe("ابر الف");
  });

  it("an empty cloud account renders the default dataset", async () => {
    const fake = fakeSupabase({ storedSession: { user: { id: USER, email: "user@mail.com" } } });
    setSupabaseOverride(fake.client);
    await initializeDataSource();
    expect(store.get()).toEqual(defaultDataset());
  });
});
