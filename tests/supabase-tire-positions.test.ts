import { beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Dataset } from "../src/domain/types";
import { defaultDataset } from "../src/domain/defaults";
import type { Tire, TirePosition } from "../src/domain/tire-types";
import { SupabaseRepository } from "../src/supabase/repository";

/**
 * Saves now run through the `replace_user_dataset` RPC in ONE database
 * transaction. This fake copies the transaction semantics relevant here:
 * deletes + inserts happen inside a snapshot that is restored on error,
 * active tire positions must be unique, and reminder.tire_id must point to a
 * tire inserted in the same save.
 */

type Row = Record<string, unknown>;

const UNIQUE_ERROR = {
  message: 'duplicate key value violates unique constraint "tires_active_position_unique"',
};

const INSERT_ORDER: Array<[string, string]> = [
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

function fakeClient(userId: string, seed: Array<[string, Row[]]> = []) {
  const tables = new Map<string, Row[]>(seed);
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let failNextSave = false;

  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (failNextSave) {
        failNextSave = false;
        return { data: null, error: UNIQUE_ERROR };
      }
      if (fn !== "replace_user_dataset") {
        return { data: null, error: { message: `unknown rpc: ${fn}` } };
      }
      const snapshot = new Map<string, Row[]>();
      for (const [key, rows] of tables) snapshot.set(key, rows.map((row) => ({ ...row })));
      try {
        const dataset = (args.p_dataset ?? {}) as Record<string, unknown>;
        for (const table of [...INSERT_ORDER.map(([name]) => name)]) {
          tables.set(
            table,
            (tables.get(table) ?? []).filter((row) => row.user_id !== userId),
          );
        }
        for (const [table, key] of INSERT_ORDER) {
          const rawRows = key === "settings" ? [dataset.settings] : dataset[key];
          const rows = (Array.isArray(rawRows) ? rawRows : []) as Row[];
          const stamped: Row[] = rows.map((row) => ({ ...row, user_id: userId }));
          if (table === "tires") {
            const active = stamped.filter((row) => row.status === "active");
            const seen = new Set<string>();
            for (const row of active) {
              const slot = `${String(row.vehicle_id)}|${String(row.current_position)}`;
              if (seen.has(slot)) return { data: null, error: UNIQUE_ERROR };
              seen.add(slot);
            }
          }
          if (table === "reminders") {
            const tireIds = new Set(
              (tables.get("tires") ?? [])
                .filter((row) => row.user_id === userId)
                .map((row) => String(row.id)),
            );
            for (const row of stamped) {
              if (row.tire_id != null && !tireIds.has(String(row.tire_id))) {
                throw new Error("reminders_tire_id_fkey violation");
              }
            }
          }
          tables.set(table, [...(tables.get(table) ?? []), ...stamped]);
        }
        return { data: null, error: null };
      } catch (error) {
        tables.clear();
        for (const [key, rows] of snapshot) tables.set(key, rows);
        return {
          data: null,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    rpcCalls,
    failNextSave: () => {
      failNextSave = true;
    },
    rows: (table: string) => (tables.get(table) ?? []).map((row) => ({ ...row })),
    seed: (table: string, rows: Row[]) => tables.set(table, rows),
  };
}

function tire(id: string, position: TirePosition, status: Tire["status"] = "active"): Tire {
  return {
    id,
    vehicleId: "11111111-1111-4111-8111-111111111111",
    brand: `Brand-${id}`,
    model: "",
    dotCode: "",
    installationDate: "2026-01-01",
    installationOdometer: 1_000,
    purchasePrice: null,
    condition: "new",
    previousKilometers: null,
    currentPosition: position,
    status,
    notes: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function datasetWith(tires: Tire[]): Dataset {
  const dataset = defaultDataset();
  dataset.vehicles = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "car",
      make: "",
      model: "",
      year: 1398,
      fuelType: "gasoline",
      averageAnnualDistance: 10_000,
      currentOdometer: 5_000,
      odometerUpdatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  dataset.tires = tires;
  dataset.tireEvents = [];
  dataset.tireEventItems = [];
  return dataset;
}

const USER = "22222222-2222-4222-8222-222222222222";

let cloud: ReturnType<typeof fakeClient>;
let repository: SupabaseRepository;

function positions(): Record<string, string> {
  return Object.fromEntries(
    cloud.rows("tires").map((row) => [String(row.brand), `${row.current_position}/${row.status}`]),
  );
}

beforeEach(async () => {
  cloud = fakeClient(USER);
  repository = new SupabaseRepository(cloud.client, USER);
});

describe("tire position writes through the atomic RPC", () => {
  it("swaps two active tires between occupied positions in one RPC call", async () => {
    const first = tire("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "front_left");
    const second = tire("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "front_right");
    await repository.save(datasetWith([first, second]));

    const swapped = datasetWith([
      { ...first, currentPosition: "front_right" },
      { ...second, currentPosition: "front_left" },
    ]);
    const callsBefore = cloud.rpcCalls.length;
    await expect(repository.save(swapped)).resolves.toBeUndefined();

    expect(positions()).toEqual({
      [`Brand-${first.id}`]: "front_right/active",
      [`Brand-${second.id}`]: "front_left/active",
    });
    const calls = cloud.rpcCalls.slice(callsBefore);
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("replace_user_dataset");
    const payload = calls[0].args.p_dataset as { tires: Row[] };
    expect(payload.tires.map((row) => row.current_position).sort()).toEqual([
      "front_left",
      "front_right",
    ]);
  });

  it("moves one tire into an empty position", async () => {
    const first = tire("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "front_left");
    const second = tire("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "front_right");
    await repository.save(datasetWith([first, second]));

    await repository.save(
      datasetWith([{ ...first, currentPosition: "spare" }, second]),
    );

    expect(positions()).toEqual({
      [`Brand-${first.id}`]: "spare/active",
      [`Brand-${second.id}`]: "front_right/active",
    });
  });

  it("puts the old rows back when the RPC fails", async () => {
    const first = tire("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "front_left");
    const second = tire("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "front_right");
    await repository.save(datasetWith([first, second]));

    cloud.failNextSave();
    const swapped = datasetWith([
      { ...first, currentPosition: "front_right" },
      { ...second, currentPosition: "front_left" },
    ]);
    await expect(repository.save(swapped)).rejects.toBeTruthy();

    expect(positions()).toEqual({
      [`Brand-${first.id}`]: "front_left/active",
      [`Brand-${second.id}`]: "front_right/active",
    });
  });

  it("saves a reminder linked to a tire without a foreign-key error", async () => {
    const first = tire("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "front_left");
    const dataset = datasetWith([first]);
    dataset.reminders = [
      {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        vehicleId: dataset.vehicles[0].id,
        title: "تعویض لاستیک",
        description: "",
        serviceId: null,
        tireId: first.id,
        syncWithService: false,
        type: "date",
        dueDate: "2027-01-01",
        dueMileage: null,
        notificationOffsets: [],
        repeat: "none",
        repeatWeekday: null,
        repeatEveryKm: null,
        enabled: true,
        lastCompletedDate: null,
        lastCompletedMileage: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    await expect(repository.save(dataset)).resolves.toBeUndefined();
    expect(cloud.rows("tires")).toHaveLength(1);
    expect(cloud.rows("reminders")).toHaveLength(1);
    expect(cloud.rows("reminders")[0].tire_id).toBe(first.id);
  });
});
