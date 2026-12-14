import { beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Dataset } from "../src/domain/types";
import { defaultDataset } from "../src/domain/defaults";
import type { Tire, TirePosition } from "../src/domain/tire-types";
import { SupabaseRepository } from "../src/supabase/repository";

/**
 * A rotation swaps two active tires between positions. Postgres checks the
 * unique index `tires_active_position_unique` row by row inside one upsert,
 * so writing a swap in one statement fails even when the final layout is
 * valid. This fake client copies that behavior: each upserted row must not
 * share its active position with another row at the moment it is written.
 */

type Row = Record<string, unknown>;

interface Call {
  table: string;
  op: "select" | "upsert" | "update" | "delete";
}

const UNIQUE_ERROR = {
  message: 'duplicate key value violates unique constraint "tires_active_position_unique"',
};

function fakeClient(seed: Array<[string, Row[]]> = []) {
  const tables = new Map<string, Row[]>(seed);
  const calls: Call[] = [];
  let failTireUpsert = false;

  function violatesUnique(table: string, candidate: Row, existing: Row[], index: number): boolean {
    if (table !== "tires" || candidate.status !== "active") return false;
    return existing.some(
      (row, rowIndex) =>
        rowIndex !== index &&
        row.status === "active" &&
        row.vehicle_id === candidate.vehicle_id &&
        (candidate.current_position === "spare"
          ? row.current_position === "spare"
          : row.current_position === candidate.current_position),
    );
  }

  function builder(table: string) {
    let mode: Call["op"] = "select";
    let values: Row = {};
    const filters: Array<(row: Row) => boolean> = [];

    const apply = (): Row[] => {
      const list = tables.get(table) ?? [];
      if (mode === "select") return list.filter((row) => filters.every((filter) => filter(row)));
      if (mode === "delete") {
        tables.set(
          table,
          list.filter((row) => !filters.every((filter) => filter(row))),
        );
        return [];
      }
      // update
      for (const row of list) {
        if (filters.every((filter) => filter(row))) Object.assign(row, values);
      }
      return [];
    };

    const api = {
      select: () => {
        mode = "select";
        return api;
      },
      update: (next: Row) => {
        mode = "update";
        values = next;
        return api;
      },
      delete: () => {
        mode = "delete";
        return api;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return api;
      },
      in: (column: string, list: unknown[]) => {
        filters.push((row) => list.includes(row[column]));
        return api;
      },
      not: (column: string, _operator: string, raw: string) => {
        const ids = raw.replace(/[()]/g, "").split(",");
        filters.push((row) => !ids.includes(String(row[column])));
        return api;
      },
      maybeSingle: () => api,
      upsert: async (next: Row[], opts?: { onConflict?: string }) => {
        calls.push({ table, op: "upsert" });
        if (table === "tires" && failTireUpsert) {
          failTireUpsert = false;
          return { data: null, error: UNIQUE_ERROR };
        }
        const conflict = opts?.onConflict ?? "id";
        const list = tables.get(table) ?? [];
        for (const row of next) {
          const index = list.findIndex((existing) => existing[conflict] === row[conflict]);
          if (violatesUnique(table, row, list, index)) return { data: null, error: UNIQUE_ERROR };
          if (index >= 0) list[index] = { ...row };
          else list.push({ ...row });
        }
        tables.set(table, list);
        return { data: null, error: null };
      },
      then: (resolve: (result: { data: unknown; error: unknown }) => void) => {
        calls.push({ table, op: mode });
        resolve({ data: apply(), error: null });
      },
    };
    return api;
  }

  return {
    client: { from: (table: string) => builder(table) } as unknown as SupabaseClient,
    calls,
    failNextTireUpsert: () => {
      failTireUpsert = true;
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
  cloud = fakeClient();
  repository = new SupabaseRepository(cloud.client, USER);
});

describe("tire position writes", () => {
  it("swaps two active tires between occupied positions", async () => {
    const first = tire("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "front_left");
    const second = tire("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "front_right");
    await repository.save(datasetWith([first, second]));

    const swapped = datasetWith([
      { ...first, currentPosition: "front_right" },
      { ...second, currentPosition: "front_left" },
    ]);
    const callsBefore = cloud.calls.length;
    await expect(repository.save(swapped)).resolves.toBeUndefined();

    expect(positions()).toEqual({
      [`Brand-${first.id}`]: "front_right/active",
      [`Brand-${second.id}`]: "front_left/active",
    });
    // The positions were freed before the final rows were written.
    const tireCalls = cloud.calls
      .slice(callsBefore)
      .filter((call) => call.table === "tires");
    const release = tireCalls.findIndex((call) => call.op === "update");
    const write = tireCalls.findIndex((call) => call.op === "upsert");
    expect(release).toBeGreaterThanOrEqual(0);
    expect(release).toBeLessThan(write);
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

  it("puts the old statuses back when the tire write fails", async () => {
    const first = tire("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "front_left");
    const second = tire("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "front_right");
    await repository.save(datasetWith([first, second]));

    cloud.failNextTireUpsert();
    const swapped = datasetWith([
      { ...first, currentPosition: "front_right" },
      { ...second, currentPosition: "front_left" },
    ]);
    await expect(repository.save(swapped)).rejects.toBeTruthy();

    // The release is undone: both tires stay active in their old positions.
    expect(positions()).toEqual({
      [`Brand-${first.id}`]: "front_left/active",
      [`Brand-${second.id}`]: "front_right/active",
    });
  });
});
