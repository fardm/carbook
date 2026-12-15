import { describe, expect, it } from "vitest";
import { defaultDataset } from "../src/domain/defaults";
import { remapDatasetIds } from "../src/domain/id-remap";
import { editTire, installTire, moveTire } from "../src/domain/tire-calculations";
import type { TirePosition } from "../src/domain/tire-types";
import type { Dataset } from "../src/domain/types";
import type { Repository } from "../src/persistence/repository";
import { Store } from "../src/state/store";
import { datasetToTireRows, isUuid, toUuid } from "../src/supabase/cloud-dataset";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const VEHICLE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** Empty dataset with one vehicle, enough for tire operations. */
function emptyDataset(): Dataset {
  const dataset = defaultDataset();
  dataset.vehicles.push({
    id: VEHICLE,
    name: "خودرو",
    make: "",
    model: "",
    year: null,
    fuelType: null,
    averageAnnualDistance: null,
    currentOdometer: 1000,
    odometerUpdatedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return dataset;
}

function install(dataset: Dataset, position: TirePosition = "front_left"): string {
  const result = installTire(dataset, {
    vehicleId: VEHICLE,
    brand: "Michelin",
    model: null,
    dotCode: null,
    installationDate: "2026-01-01",
    installationOdometer: 1000,
    purchasePrice: null,
    position,
    notes: "",
  });
  return result.tire.id;
}

function legacyTireDataset(legacyId: string): Dataset {
  const dataset = emptyDataset();
  dataset.tires.push({
    id: legacyId,
    vehicleId: VEHICLE,
    brand: "Old",
    model: null,
    dotCode: null,
    installationDate: "2025-01-01",
    installationOdometer: 0,
    purchasePrice: null,
    expectedLifespanKm: 60000,
    condition: "new",
    previousKilometers: null,
    currentPosition: "rear_left",
    status: "active",
    notes: "",
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
  });
  return dataset;
}

describe("tire ids are independent random uuids", () => {
  it("a new tire gets a uuid, not a short sequential code", () => {
    const id = install(emptyDataset());
    expect(isUuid(id)).toBe(true);
    expect(id).not.toMatch(/^T-\d+$/);
  });

  it("two accounts installing their first tire get different ids", () => {
    const a = install(emptyDataset());
    const b = install(emptyDataset());
    expect(a).not.toBe(b);
  });

  it("a tire installed after a cloud reload does not reuse an existing id", () => {
    // Cloud rows load back with their stored uuid ids.
    const dataset = legacyTireDataset("ca311f29-7d41-40c6-8834-c9c7ba10ea64");
    const before = new Set(dataset.tires.map((tire) => tire.id));
    const id = install(dataset, "front_right");
    expect(before.has(id)).toBe(false);
    expect(isUuid(id)).toBe(true);
  });

  it("edit and move keep the existing id", () => {
    const dataset = emptyDataset();
    const id = install(dataset);

    const edited = editTire(dataset, {
      tireId: id,
      brand: "Pirelli",
      model: null,
      dotCode: null,
      installationDate: "2026-01-01",
      installationOdometer: 1000,
      purchasePrice: null,
      notes: "",
    });
    expect(edited.id).toBe(id);

    moveTire(dataset, {
      tireId: id,
      toPosition: "rear_right",
      eventDate: "2026-02-01",
      odometerAtEvent: 2000,
      notes: "",
    });
    expect(dataset.tires).toHaveLength(1);
    expect(dataset.tires[0].id).toBe(id);
    expect(dataset.tires[0].currentPosition).toBe("rear_right");
  });
});

describe("legacy id conversion is user-scoped", () => {
  it("the same legacy id maps differently for two users", () => {
    const a = toUuid("T-0001", USER_A);
    const b = toUuid("T-0001", USER_B);
    expect(isUuid(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it("a real uuid passes through unchanged", () => {
    const id = "CA311F29-7D41-40C6-8834-C9C7BA10EA64";
    expect(toUuid(id, USER_A)).toBe(id.toLowerCase());
    expect(toUuid(id, USER_B)).toBe(id.toLowerCase());
  });

  it("tire payloads of two users never share a row id", () => {
    const rowsA = datasetToTireRows(legacyTireDataset("T-0001"), USER_A);
    const rowsB = datasetToTireRows(legacyTireDataset("T-0001"), USER_B);
    expect(rowsA[0].id).not.toBe(rowsB[0].id);
  });
});

describe("remapDatasetIds — imported backups", () => {
  it("changes ids and keeps every relation and fact", () => {
    const dataset = legacyTireDataset("T-0001");
    dataset.tireEvents.push({
      id: "event-1",
      vehicleId: VEHICLE,
      eventType: "purchase_install",
      eventDate: "2025-01-01",
      odometerAtEvent: 0,
      notes: "",
      totalCost: null,
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    dataset.tireEventItems.push({
      id: "item-1",
      tireEventId: "event-1",
      tireId: "T-0001",
      fromPosition: null,
      toPosition: "rear_left",
      newTireId: null,
      newStatus: null,
      individualCost: null,
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    dataset.reminders.push({
      id: "reminder-1",
      vehicleId: VEHICLE,
      title: "تعویض",
      description: "",
      serviceId: null,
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
      tireId: "T-0001",
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    });

    const remapped = remapDatasetIds(dataset);
    const tire = remapped.tires[0];
    const item = remapped.tireEventItems[0];

    expect(tire.id).not.toBe("T-0001");
    expect(isUuid(tire.id)).toBe(true);
    expect(tire.brand).toBe("Old");
    expect(tire.currentPosition).toBe("rear_left");
    expect(item.tireId).toBe(tire.id);
    expect(item.tireEventId).toBe(remapped.tireEvents[0].id);
    expect(remapped.reminders[0].tireId).toBe(tire.id);
    expect(remapped.tireEvents[0].vehicleId).toBe(remapped.vehicles[0].id);
    expect(remapped.vehicles[0].id).not.toBe(VEHICLE);
    // The source dataset is untouched.
    expect(dataset.tires[0].id).toBe("T-0001");
  });

  it("keeps expense links after remapping category ids", () => {
    const dataset = emptyDataset();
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
        vehicleId: VEHICLE,
        title: "کارواش",
        amount: 100000,
        notes: "",
        date: "2026-01-02",
        categoryId: "cat-1",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ];
    for (const key of ["otherExpenses", "expenseHistory", "otherExpenseHistory", "customExpenses", "manualExpenses"] as const) {
      dataset[key] = [...dataset.expenses];
    }

    const remapped = remapDatasetIds(dataset);
    const category = remapped.expenseCategories[0];
    expect(category.id).not.toBe("cat-1");
    expect(remapped.expenses[0].categoryId).toBe(category.id);
    expect(remapped.otherExpenses[0].categoryId).toBe(category.id);
    expect(remapped.manualExpenses[0].categoryId).toBe(category.id);
  });

  it("never creates an orphan categoryId during remapping", () => {
    const dataset = emptyDataset();
    dataset.expenses = [
      {
        id: "expense-1",
        vehicleId: null,
        title: "متفرقه",
        amount: 1000,
        notes: "",
        date: "2026-01-02",
        categoryId: "missing-category",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ];
    for (const key of ["otherExpenses", "expenseHistory", "otherExpenseHistory", "customExpenses", "manualExpenses"] as const) {
      dataset[key] = [...dataset.expenses];
    }
    const remapped = remapDatasetIds(dataset);
    expect(remapped.expenses[0].categoryId).toBeNull();
  });

  it("never creates an orphan tireId when a reminder points at a missing tire", () => {
    const dataset = legacyTireDataset("T-0001");
    dataset.tireEventItems.push({
      id: "item-1",
      tireEventId: "event-1",
      tireId: "T-0001",
      fromPosition: null,
      toPosition: "rear_left",
      newTireId: "missing-tire",
      newStatus: null,
      individualCost: null,
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    dataset.reminders.push({
      id: "reminder-1",
      vehicleId: VEHICLE,
      title: "تعویض",
      description: "",
      serviceId: null,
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
      tireId: "missing-tire",
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    });
    const remapped = remapDatasetIds(dataset);
    expect(remapped.reminders[0].tireId).toBeNull();
    expect(remapped.tireEventItems[0].newTireId).toBeNull();
    expect(remapped.tireEventItems[0].tireId).toBe(remapped.tires[0].id);
  });
});

describe("Store.flush reports a failed backend write", () => {
  function repository(flush: () => Promise<void>): Repository {
    return {
      load: () => defaultDataset(),
      save: () => undefined,
      clear: () => undefined,
      canWrite: () => true,
      flush,
    };
  }

  it("rejects with the real backend error", async () => {
    const store = new Store(repository(() => Promise.reject(new Error("RLS denied"))));
    store.update((draft) => {
      draft.exportedAt = "2026-01-01T00:00:00.000Z";
    });
    await expect(store.flush()).rejects.toThrow("RLS denied");
  });

  it("resolves when the backend accepted the write", async () => {
    const store = new Store(repository(() => Promise.resolve()));
    store.update((draft) => {
      draft.exportedAt = "2026-01-01T00:00:00.000Z";
    });
    await expect(store.flush()).resolves.toBeUndefined();
  });

  it("restore() rolls the in-memory dataset back without persisting", async () => {
    let saves = 0;
    const store = new Store({
      ...repository(() => Promise.resolve()),
      save: () => {
        saves++;
      },
    });
    const before = store.get();
    store.update((draft) => {
      draft.exportedAt = "2026-01-01T00:00:00.000Z";
    });
    await store.flush();
    const savesAfterUpdate = saves;
    store.restore(before);
    expect(store.get().exportedAt).not.toBe("2026-01-01T00:00:00.000Z");
    expect(saves).toBe(savesAfterUpdate);
  });
});
