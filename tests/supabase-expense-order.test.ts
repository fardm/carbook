import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { defaultDataset } from "../src/domain/defaults";
import type { Dataset } from "../src/domain/types";
import { SupabaseRepository } from "../src/supabase/repository";

type Row = Record<string, unknown>;

interface Call {
  table: string;
  op: "select" | "upsert" | "delete";
}

/** Minimal Supabase double for clear() and RPC payload checks. */
function fakeClient() {
  const calls: Call[] = [];
  const tables = new Map<string, Row[]>();
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];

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
      upsert: async () => {
        calls.push({ table, op: "upsert" });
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

  const client = {
    from: (table: string) => builder(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return { data: null, error: null };
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    calls,
    rpcCalls,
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

/** Position of a text fragment; fails the test with a readable message if absent. */
function indexOf(text: string, fragment: string): number {
  const index = text.indexOf(fragment);
  expect(index, `missing: ${fragment}`).toBeGreaterThanOrEqual(0);
  return index;
}

describe("SupabaseRepository expense ordering", () => {
  it("sends categories and expenses together in one atomic RPC payload", async () => {
    const cloud = fakeClient();
    const repository = new SupabaseRepository(cloud.client, USER);

    await repository.save(datasetWithExpense());

    expect(cloud.rpcCalls).toHaveLength(1);
    expect(cloud.rpcCalls[0].fn).toBe("replace_user_dataset");
    const payload = cloud.rpcCalls[0].args.p_dataset as {
      expenseCategories: Row[];
      expenses: Row[];
    };
    expect(payload.expenseCategories).toHaveLength(1);
    expect(payload.expenses).toHaveLength(1);
    expect(payload.expenses[0].category_id).toBe(payload.expenseCategories[0].id);
    // No per-table writes remain.
    expect(cloud.calls.filter((call) => call.op !== "select")).toHaveLength(0);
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

describe("replace_user_dataset SQL contract", () => {
  const migration = readFileSync(
    new URL("../supabase/migrations/20261215000000_replace_user_dataset.sql", import.meta.url),
    "utf8",
  );
  const schema = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");

  function expectSqlContract(sql: string): void {
    expect(sql).toContain("create or replace function public.replace_user_dataset");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("set search_path = public");
    expect(sql).toContain("uid uuid := auth.uid();");
    expect(sql).toContain("raise exception 'account_not_empty'");
    expect(sql).toContain("revoke all on function public.replace_user_dataset(jsonb, boolean) from public;");
    expect(sql).toContain("revoke all on function public.replace_user_dataset(jsonb, boolean) from anon;");
    expect(sql).toContain("grant execute on function public.replace_user_dataset(jsonb, boolean) to authenticated;");

    // require_empty checks every data table (not just vehicles).
    const requireBlock = sql.slice(
      indexOf(sql, "if coalesce(p_require_empty, false) then"),
      indexOf(sql, "delete from public.tire_event_items"),
    );
    for (const table of [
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
    ]) {
      expect(requireBlock).toContain(`'${table}'`);
    }

    // Deletes child-first.
    const deleteOrder = [
      "delete from public.tire_event_items",
      "delete from public.tire_events",
      "delete from public.reminders",
      "delete from public.tires",
      "delete from public.repair_history",
      "delete from public.repairs",
      "delete from public.expenses",
      "delete from public.expense_categories",
      "delete from public.service_history",
      "delete from public.maintenance_items",
      "delete from public.vehicles",
    ];
    for (let i = 1; i < deleteOrder.length; i += 1) {
      expect(indexOf(sql, deleteOrder[i])).toBeGreaterThan(indexOf(sql, deleteOrder[i - 1]));
    }

    // Inserts follow foreign keys: tires before reminders, categories before expenses.
    expect(indexOf(sql, "insert into public.tires")).toBeLessThan(
      indexOf(sql, "insert into public.reminders"),
    );
    expect(indexOf(sql, "insert into public.expense_categories")).toBeLessThan(
      indexOf(sql, "insert into public.expenses"),
    );
    expect(indexOf(sql, "insert into public.vehicles")).toBeLessThan(
      indexOf(sql, "insert into public.app_settings"),
    );
    expect(indexOf(sql, "insert into public.repairs")).toBeLessThan(
      indexOf(sql, "insert into public.repair_history"),
    );
  }

  it("migration defines a transactional, owner-scoped RPC with guarded execute grants", () => {
    expectSqlContract(migration);
  });

  it("schema.sql includes the same RPC, expense_categories policies and indexes", () => {
    expectSqlContract(schema);
    expect(schema).toContain("expense_categories_select_own");
    expect(schema).toContain("expense_categories_insert_own");
    expect(schema).toContain("expense_categories_update_own");
    expect(schema).toContain("expense_categories_delete_own");
    expect(schema).toContain("icon        text not null default 'shapes'");
    expect(schema).toContain("expenses_category_id_idx");
  });
});
