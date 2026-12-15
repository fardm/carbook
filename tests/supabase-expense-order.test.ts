import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { defaultDataset } from "../src/domain/defaults";
import type { Dataset } from "../src/domain/types";
import { SupabaseRepository } from "../src/supabase/repository";

type Row = Record<string, unknown>;

interface Call {
  table: string;
  op: "select" | "upsert" | "delete";
}

/** Minimal Supabase double that records table call order. */
function fakeClient() {
  const calls: Call[] = [];
  const tables = new Map<string, Row[]>();

  function builder(table: string) {
    let mode: Call["op"] = "select";
    const filters: Array<(row: Row) => boolean> = [];

    const api = {
      select: () => {
        mode = "select";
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
      not: () => api,
      in: () => api,
      maybeSingle: () => api,
      upsert: async (rows: Row[], opts?: { onConflict?: string }) => {
        calls.push({ table, op: "upsert" });
        const conflict = opts?.onConflict ?? "id";
        const list = tables.get(table) ?? [];
        for (const row of rows) {
          const index = list.findIndex((existing) => existing[conflict] === row[conflict]);
          if (index >= 0) list[index] = { ...row };
          else list.push({ ...row });
        }
        tables.set(table, list);
        return { data: null, error: null };
      },
      then: (resolve: (result: { data: unknown; error: unknown }) => void) => {
        calls.push({ table, op: mode });
        if (mode === "delete") {
          const list = tables.get(table) ?? [];
          tables.set(
            table,
            list.filter((row) => !filters.every((filter) => filter(row))),
          );
        }
        resolve({ data: [], error: null });
      },
    };
    return api;
  }

  return {
    client: { from: (table: string) => builder(table) } as unknown as SupabaseClient,
    calls,
  };
}

const USER = "22222222-2222-4222-8222-222222222222";

function datasetWithExpense(): Dataset {
  const dataset = defaultDataset();
  dataset.expenseCategories = [
    {
      id: "cat-1",
      name: "شستشو",
      isDefault: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const expense = {
    id: "expense-1",
    vehicleId: null,
    title: "کارواش",
    amount: 100000,
    notes: "",
    date: "2026-01-02",
    categoryId: "cat-1",
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
  dataset.expenses = [expense];
  return dataset;
}

function expenseCallIndex(calls: Call[], table: string, op: Call["op"]): number {
  return calls.findIndex((call) => call.table === table && call.op === op);
}

describe("SupabaseRepository expense ordering", () => {
  it("upserts categories before expenses and deletes expenses before categories", async () => {
    const cloud = fakeClient();
    const repository = new SupabaseRepository(cloud.client, USER);

    await repository.save(datasetWithExpense());

    const categoryUpsert = expenseCallIndex(cloud.calls, "expense_categories", "upsert");
    const expenseUpsert = expenseCallIndex(cloud.calls, "expenses", "upsert");
    const expenseDelete = expenseCallIndex(cloud.calls, "expenses", "delete");
    const categoryDelete = expenseCallIndex(cloud.calls, "expense_categories", "delete");

    expect(categoryUpsert).toBeGreaterThanOrEqual(0);
    expect(expenseUpsert).toBeGreaterThan(categoryUpsert);
    expect(expenseDelete).toBeGreaterThanOrEqual(0);
    expect(categoryDelete).toBeGreaterThan(expenseDelete);
  });

  it("clear deletes expenses before their categories", async () => {
    const cloud = fakeClient();
    const repository = new SupabaseRepository(cloud.client, USER);

    await repository.clear();

    const expenseDelete = expenseCallIndex(cloud.calls, "expenses", "delete");
    const categoryDelete = expenseCallIndex(cloud.calls, "expense_categories", "delete");
    expect(expenseDelete).toBeGreaterThanOrEqual(0);
    expect(categoryDelete).toBeGreaterThan(expenseDelete);
  });
});
