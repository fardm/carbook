// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultDataset } from "../src/domain/defaults";
import type { Dataset } from "../src/domain/types";
import { createRepository, type Repository, type StorageBackend } from "../src/persistence/repository";
import { store } from "../src/state/store";
import { renderSettings } from "../src/views/settings";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function memoryBackend(): StorageBackend {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function backupDataset(): Dataset {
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
  dataset.expenses = [
    {
      id: "expense-1",
      vehicleId: null,
      title: "کارواش",
      amount: 100000,
      notes: "",
      date: "2026-01-02",
      categoryId: "cat-1",
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    },
  ];
  return dataset;
}

function mountSettings(): { container: HTMLElement; dispose: () => void } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const dispose = renderSettings(container);
  return { container, dispose };
}

async function chooseBackup(container: HTMLElement, dataset: Dataset): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("#import-file")!;
  const file = {
    name: "backup.json",
    text: async () => JSON.stringify(dataset),
  } as unknown as File;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
}

let disposers: Array<() => void> = [];

beforeEach(async () => {
  await store.setRepository(createRepository(memoryBackend()));
});

afterEach(async () => {
  for (const dispose of disposers) dispose();
  disposers = [];
  document.body.innerHTML = "";
  await store.setRepository(createRepository(memoryBackend()));
});

describe("settings import confirmation", () => {
  it("shows success only after flush resolves", async () => {
    let resolveFlush!: () => void;
    const flushPromise = new Promise<void>((resolve) => {
      resolveFlush = resolve;
    });
    const repository: Repository = {
      load: () => defaultDataset(),
      save: () => undefined,
      clear: () => undefined,
      flush: () => flushPromise,
    };
    await store.setRepository(repository);

    const { container, dispose } = mountSettings();
    disposers.push(dispose);
    await chooseBackup(container, backupDataset());
    expect(container.querySelector(".js-confirm-import")).not.toBeNull();

    container.querySelector<HTMLButtonElement>(".js-confirm-import")!.click();
    await tick();
    // Storage has not confirmed yet: no success box.
    expect(container.querySelector(".settings-success")).toBeNull();

    resolveFlush();
    await tick();
    expect(container.querySelector(".settings-success")).not.toBeNull();
    expect(container.querySelector(".settings-errors")).toBeNull();
    const dataset = store.get();
    expect(dataset.expenseCategories).toHaveLength(1);
    expect(dataset.expenseCategories[0].name).toBe("شستشو");
    expect(dataset.expenses[0].categoryId).toBe(dataset.expenseCategories[0].id);
  });

  it("shows the real error and rolls back when cloud save fails", async () => {
    let rejectFlush!: (error: unknown) => void;
    const flushPromise = new Promise<void>((_, reject) => {
      rejectFlush = reject;
    });
    const repository: Repository = {
      load: () => defaultDataset(),
      save: () => undefined,
      clear: () => undefined,
      flush: () => flushPromise,
    };
    await store.setRepository(repository);

    const { container, dispose } = mountSettings();
    disposers.push(dispose);
    const before = store.get();
    await chooseBackup(container, backupDataset());

    container.querySelector<HTMLButtonElement>(".js-confirm-import")!.click();
    await tick();
    expect(container.querySelector(".settings-success")).toBeNull();

    rejectFlush(new Error("RLS denied"));
    await tick();

    expect(container.querySelector(".settings-success")).toBeNull();
    const errorBox = container.querySelector(".settings-errors");
    expect(errorBox).not.toBeNull();
    expect(errorBox!.textContent).toContain("RLS denied");
    expect(store.get()).toBe(before);
  });
});
