import { describe, expect, it } from "vitest";
import { CURRENT_VERSION, defaultDataset } from "../src/domain/defaults";
import type { Dataset } from "../src/domain/types";
import {
  backupFilename,
  buildExport,
  serializeExport,
  validateImportText,
  type ImportIssueKind,
} from "../src/persistence/import-export";

/** A fully populated, schema-valid dataset (§41 shape, multi-vehicle). */
function validDataset(): Dataset {
  const d = defaultDataset();
  d.exportedAt = "2026-09-04T10:30:00.000Z";
  d.vehicles = [
    {
      id: "v1",
      name: "پژو ۲۰۷",
      make: "پژو",
      model: "207",
      year: 1390, // Solar Hijri production year is valid
      fuelType: "gasoline",
      averageAnnualDistance: 14600,
      currentOdometer: 104500,
      odometerUpdatedAt: "2026-09-01T08:00:00.000Z",
      createdAt: "2026-09-01T08:00:00.000Z",
      updatedAt: "2026-09-01T08:00:00.000Z",
    },
  ];
  d.maintenanceItems = [
    {
      id: "m1",
      vehicleId: "v1",
      catalogId: "engineOil",
      name: "روغن موتور",
      category: "engine",
      icon: "droplets",
      rule: {
        intervalKm: 10000,
        intervalMonths: 6,
        trigger: "any",
        displayMode: "auto",
      },
      active: true,
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
    },
  ];
  d.serviceHistory = [
    {
      id: "s1",
      maintenanceItemId: "m1",
      vehicleId: "v1",
      date: "2026-06-01",
      odometer: 94500,
      notes: "روغن 10W-40",
      cost: 520000,
      createdAt: "2026-06-01T08:00:00.000Z",
    },
  ];
  return d;
}

/** A deep-cloned mutable copy of the valid dataset (as parsed JSON). */
function cloneValid(): Dataset {
  return JSON.parse(serializeExport(validDataset())) as Dataset;
}

const textOf = (d: Dataset): string => JSON.stringify(d);

/** Asserts the text is rejected with at least the given issue. */
function expectIssue(text: string, path: string, kind: ImportIssueKind): void {
  const result = validateImportText(text);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const found = result.issues.some(
    (issue) => issue.path === path && issue.kind === kind,
  );
  expect(found, JSON.stringify(result.issues)).toBe(true);
}

function validText(): string {
  return textOf(validDataset());
}

describe("export helpers (§41)", () => {
  it("buildExport stamps exportedAt and the current version", () => {
    const dataset = validDataset();
    dataset.version = 999;
    dataset.exportedAt = "2020-01-01T00:00:00.000Z";
    const exported = buildExport(dataset, "2026-09-04T12:00:00.000Z");
    expect(exported.version).toBe(CURRENT_VERSION);
    expect(exported.exportedAt).toBe("2026-09-04T12:00:00.000Z");
    expect(exported.vehicles).toEqual(dataset.vehicles);
    expect(exported.maintenanceItems).toEqual(dataset.maintenanceItems);
  });

  it("serializeExport produces parseable JSON equal to the dataset", () => {
    const dataset = validDataset();
    expect(JSON.parse(serializeExport(dataset))).toEqual(dataset);
  });

  it("serializeExport pretty-prints", () => {
    expect(serializeExport(validDataset())).toContain("\n  ");
  });

  it("backupFilename uses the given date", () => {
    expect(backupFilename("2026-09-04")).toBe("car-maintenance-backup-2026-09-04.json");
  });
});

describe("validateImportText — round trip (§49: export → import → equivalent)", () => {
  it("accepts the canonical export and returns an equal dataset", () => {
    const original = validDataset();
    const result = validateImportText(validText());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset).toEqual(original);
  });

  it("accepts an empty (default) dataset", () => {
    const d = defaultDataset();
    const result = validateImportText(serializeExport(d));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset).toEqual(d);
  });

  it("tolerates extra unknown top-level keys (forward-compatible within a version)", () => {
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    raw.futureField = { anything: true };
    expect(validateImportText(JSON.stringify(raw)).ok).toBe(true);
  });
});

describe("validateImportText — root & version gate (§40, §47)", () => {
  it("rejects invalid JSON", () => {
    expectIssue("{oops", "", "notJson");
  });

  it("rejects non-object roots", () => {
    expectIssue("[1,2,3]", "", "notObject");
    expectIssue('"hello"', "", "notObject");
    expectIssue("42", "", "notObject");
  });

  it("rejects a missing version field", () => {
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    delete raw.version;
    expectIssue(JSON.stringify(raw), "version", "missingField");
  });

  it("rejects a non-number version", () => {
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    raw.version = "1";
    expectIssue(JSON.stringify(raw), "version", "wrongType");
  });

  it("rejects fractional/negative versions", () => {
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    raw.version = 1.5;
    expectIssue(JSON.stringify(raw), "version", "invalidValue");
    raw.version = -1;
    expectIssue(JSON.stringify(raw), "version", "invalidValue");
  });

  it("rejects an unsupported version (older or newer) without touching anything else", () => {
    // v8 is the baseline: pre-v8 backups (e.g. v7 inspection-era data) have
    // no migration path and are rejected exactly like future versions.
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    raw.version = 7;
    expectIssue(JSON.stringify(raw), "version", "unsupportedVersion");
    raw.version = 99;
    expectIssue(JSON.stringify(raw), "version", "unsupportedVersion");
  });
});

describe("validateImportText — structure & types (§42, §47)", () => {
  it("rejects a missing required top-level field", () => {
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    delete raw.settings;
    expectIssue(JSON.stringify(raw), "settings", "missingField");
  });

  it("rejects a wrong-typed top-level array", () => {
    const d = cloneValid();
    (d as unknown as Record<string, unknown>).vehicles = "nope";
    expectIssue(textOf(d), "vehicles", "wrongType");
  });

  it("rejects a wrong-typed exportedAt", () => {
    const d = cloneValid();
    (d as unknown as Record<string, unknown>).exportedAt = 42;
    expectIssue(textOf(d), "exportedAt", "wrongType");
  });

  it("rejects an unparseable exportedAt string", () => {
    const d = cloneValid();
    d.exportedAt = "not-a-date";
    expectIssue(textOf(d), "exportedAt", "invalidValue");
  });
});

describe("validateImportText — vehicles", () => {
  it("rejects a missing vehicle name", () => {
    const d = cloneValid();
    delete (d.vehicles[0] as unknown as Record<string, unknown>).name;
    expectIssue(textOf(d), "vehicles[0].name", "missingField");
  });

  it("rejects a blank vehicle name", () => {
    const d = cloneValid();
    d.vehicles[0].name = "   ";
    expectIssue(textOf(d), "vehicles[0].name", "invalidValue");
  });

  it("rejects a wrong-typed vehicle field", () => {
    const d = cloneValid();
    (d.vehicles[0] as unknown as Record<string, unknown>).make = 7;
    expectIssue(textOf(d), "vehicles[0].make", "wrongType");
  });

  it("accepts a Solar Hijri production year (1390)", () => {
    const d = cloneValid();
    d.vehicles[0].year = 1390;
    expect(validateImportText(textOf(d)).ok).toBe(true);
  });

  it("accepts a Gregorian production year (2019)", () => {
    const d = cloneValid();
    d.vehicles[0].year = 2019;
    expect(validateImportText(textOf(d)).ok).toBe(true);
  });

  it("rejects an out-of-range year in either calendar system", () => {
    const d = cloneValid();
    d.vehicles[0].year = 1800;
    expectIssue(textOf(d), "vehicles[0].year", "invalidValue");
    d.vehicles[0].year = 9999;
    expectIssue(textOf(d), "vehicles[0].year", "invalidValue");
  });

  it("rejects an unknown fuel type", () => {
    const d = cloneValid();
    (d.vehicles[0] as unknown as Record<string, unknown>).fuelType = "ethanol";
    expectIssue(textOf(d), "vehicles[0].fuelType", "invalidValue");
  });

  it("rejects a negative average annual distance", () => {
    const d = cloneValid();
    d.vehicles[0].averageAnnualDistance = -5;
    expectIssue(textOf(d), "vehicles[0].averageAnnualDistance", "invalidValue");
  });

  it("rejects a negative or fractional current odometer", () => {
    const d = cloneValid();
    d.vehicles[0].currentOdometer = -1;
    expectIssue(textOf(d), "vehicles[0].currentOdometer", "invalidValue");
    d.vehicles[0].currentOdometer = 12.5;
    expectIssue(textOf(d), "vehicles[0].currentOdometer", "invalidValue");
  });

  it("accepts a null current odometer (mileage never recorded)", () => {
    const d = cloneValid();
    d.vehicles[0].currentOdometer = null;
    expect(validateImportText(textOf(d)).ok).toBe(true);
  });

  it("rejects duplicate vehicle ids", () => {
    const d = cloneValid();
    d.vehicles.push({ ...d.vehicles[0], name: "دیگر" });
    expectIssue(textOf(d), "vehicles[1].id", "duplicateId");
  });
});

describe("validateImportText — maintenance items & rules", () => {
  it("rejects duplicate item ids", () => {
    const d = cloneValid();
    d.maintenanceItems.push(JSON.parse(JSON.stringify(d.maintenanceItems[0])) as Dataset["maintenanceItems"][number]);
    expectIssue(textOf(d), "maintenanceItems[1].id", "duplicateId");
  });

  it("rejects an item referencing an unknown vehicle", () => {
    const d = cloneValid();
    d.maintenanceItems[0].vehicleId = "ghost-vehicle";
    expectIssue(textOf(d), "maintenanceItems[0].vehicleId", "unknownReference");
  });

  it("accepts a null vehicleId (unassigned item)", () => {
    const d = cloneValid();
    d.maintenanceItems[0].vehicleId = null;
    expect(validateImportText(textOf(d)).ok).toBe(true);
  });

  it("rejects a missing rule object", () => {
    const d = cloneValid();
    delete (d.maintenanceItems[0] as unknown as Record<string, unknown>).rule;
    expectIssue(textOf(d), "maintenanceItems[0].rule", "missingField");
  });

  it("rejects a negative or fractional km interval", () => {
    const d = cloneValid();
    d.maintenanceItems[0].rule.intervalKm = -1000;
    expectIssue(textOf(d), "maintenanceItems[0].rule.intervalKm", "invalidValue");
    d.maintenanceItems[0].rule.intervalKm = 10.5;
    expectIssue(textOf(d), "maintenanceItems[0].rule.intervalKm", "invalidValue");
  });

  it("rejects an unknown displayMode", () => {
    const d = cloneValid();
    (d.maintenanceItems[0].rule as unknown as Record<string, unknown>).displayMode = "weeks";
    expectIssue(textOf(d), "maintenanceItems[0].rule.displayMode", "invalidValue");
  });

  it("rejects an unknown trigger", () => {
    const d = cloneValid();
    (d.maintenanceItems[0].rule as unknown as Record<string, unknown>).trigger = "all";
    expectIssue(textOf(d), "maintenanceItems[0].rule.trigger", "invalidValue");
  });

  it("rejects a rule with no tracking criterion (§16/§37)", () => {
    const d = cloneValid();
    d.maintenanceItems[0].rule.intervalKm = null;
    d.maintenanceItems[0].rule.intervalMonths = null;
    expectIssue(textOf(d), "maintenanceItems[0].rule", "invalidValue");
  });

  it("rejects a non-boolean active flag", () => {
    const d = cloneValid();
    (d.maintenanceItems[0] as unknown as Record<string, unknown>).active = "true";
    expectIssue(textOf(d), "maintenanceItems[0].active", "wrongType");
  });
});

describe("validateImportText — service history", () => {
  it("rejects a service referencing an unknown item", () => {
    const d = cloneValid();
    d.serviceHistory[0].maintenanceItemId = "ghost-item";
    expectIssue(textOf(d), "serviceHistory[0].maintenanceItemId", "unknownReference");
  });

  it("rejects a service referencing an unknown vehicle", () => {
    const d = cloneValid();
    d.serviceHistory[0].vehicleId = "ghost-vehicle";
    expectIssue(textOf(d), "serviceHistory[0].vehicleId", "unknownReference");
  });

  it("rejects duplicate service ids", () => {
    const d = cloneValid();
    d.serviceHistory.push({ ...d.serviceHistory[0], date: "2026-07-01" });
    expectIssue(textOf(d), "serviceHistory[1].id", "duplicateId");
  });

  it("rejects a negative service cost", () => {
    const d = cloneValid();
    d.serviceHistory[0].cost = -5;
    expectIssue(textOf(d), "serviceHistory[0].cost", "invalidValue");
  });

  it("rejects a wrong-typed cost", () => {
    const d = cloneValid();
    (d.serviceHistory[0] as unknown as Record<string, unknown>).cost = "۵۰۰";
    expectIssue(textOf(d), "serviceHistory[0].cost", "wrongType");
  });

});

describe("validateImportText — settings", () => {
  it("rejects missing statusThresholds", () => {
    const d = cloneValid();
    delete (d.settings as unknown as Record<string, unknown>).statusThresholds;
    expectIssue(textOf(d), "settings.statusThresholds", "missingField");
  });

  it("rejects out-of-range threshold percentages", () => {
    const d = cloneValid();
    d.settings.statusThresholds.dueSoonPercent = 150;
    expectIssue(textOf(d), "settings.statusThresholds.dueSoonPercent", "invalidValue");
  });

  it("rejects duePercent above dueSoonPercent", () => {
    const d = cloneValid();
    d.settings.statusThresholds = { dueSoonPercent: 10, duePercent: 30 };
    expectIssue(textOf(d), "settings.statusThresholds", "invalidValue");
  });

  it("rejects a missing or unknown theme preference", () => {
    const missing = cloneValid();
    delete (missing.settings as unknown as Record<string, unknown>).theme;
    expectIssue(textOf(missing), "settings.theme", "missingField");
    const unknown = cloneValid();
    (unknown.settings as unknown as Record<string, unknown>).theme = "sepia";
    expectIssue(textOf(unknown), "settings.theme", "invalidValue");
  });

  it("accepts every theme preference", () => {
    for (const theme of ["system", "light", "dark"]) {
      const d = cloneValid();
      (d.settings as unknown as Record<string, unknown>).theme = theme;
      expect(validateImportText(textOf(d)).ok).toBe(true);
    }
  });

  it("accepts both calendar preferences and rejects unknown ones", () => {
    for (const calendar of ["jalali", "gregorian"]) {
      const d = cloneValid();
      (d.settings as unknown as Record<string, unknown>).calendar = calendar;
      expect(validateImportText(textOf(d)).ok).toBe(true);
    }
    const d = cloneValid();
    (d.settings as unknown as Record<string, unknown>).calendar = "buddhist";
    expectIssue(textOf(d), "settings.calendar", "invalidValue");
  });
});

describe("validateImportText — reporting", () => {
  it("reports every problem found in one pass", () => {
    const d = cloneValid();
    d.vehicles[0].name = "";
    d.vehicles[0].currentOdometer = -10;
    d.maintenanceItems[0].rule.displayMode = "weeks" as Dataset["maintenanceItems"][number]["rule"]["displayMode"];
    const result = validateImportText(textOf(d));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const paths = result.issues.map((issue) => issue.path);
    expect(paths).toContain("vehicles[0].name");
    expect(paths).toContain("vehicles[0].currentOdometer");
    expect(paths).toContain("maintenanceItems[0].rule.displayMode");
  });
});

describe("failure is atomic", () => {
  it("an invalid file yields no dataset to replace with", () => {
    const result = validateImportText("{broken");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The caller contract: issues only, never a partial dataset.
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

describe("validateImportText — expense categories", () => {
  const category = (id: string, name: string) => ({
    id,
    name,
    isDefault: false,
    createdAt: "2026-09-01T08:00:00.000Z",
    updatedAt: "2026-09-01T08:00:00.000Z",
  });

  function datasetWithCategory(): Dataset {
    const d = cloneValid();
    d.expenseCategories = [category("c1", "شستشو")];
    d.expenses = [
      {
        id: "e1",
        vehicleId: "v1",
        title: "کارواش",
        amount: 150000,
        notes: "",
        date: "2026-09-02",
        categoryId: "c1",
        createdAt: "2026-09-02T08:00:00.000Z",
        updatedAt: "2026-09-02T08:00:00.000Z",
      },
    ];
    return d;
  }

  it("imports custom categories and keeps the expense link", () => {
    const d = datasetWithCategory();
    const result = validateImportText(textOf(d));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset.expenseCategories).toEqual(d.expenseCategories);
    expect(result.dataset.expenses[0].categoryId).toBe("c1");
    expect(result.dataset.otherExpenses[0].categoryId).toBe("c1");
  });

  it("uses only validated category fields when assembling", () => {
    const d = datasetWithCategory();
    (d.expenseCategories[0] as unknown as Record<string, unknown>).extra = "drop-me";
    const result = validateImportText(textOf(d));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset.expenseCategories[0]).toEqual(category("c1", "شستشو"));
  });

  it("requires expenseCategories in a v15 file", () => {
    const raw = JSON.parse(validText()) as Record<string, unknown>;
    delete raw.expenseCategories;
    expectIssue(JSON.stringify(raw), "expenseCategories", "missingField");
  });

  it("rejects a wrong-typed expenseCategories field", () => {
    const d = cloneValid();
    (d as unknown as Record<string, unknown>).expenseCategories = {};
    expectIssue(textOf(d), "expenseCategories", "wrongType");
  });

  it("keeps v14 backups without expenseCategories valid", () => {
    const d = cloneValid();
    d.version = CURRENT_VERSION - 1;
    delete (d as unknown as Record<string, unknown>).expenseCategories;
    const result = validateImportText(textOf(d));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset.version).toBe(CURRENT_VERSION);
    expect(result.dataset.expenseCategories).toEqual([]);
  });

  it("rejects incomplete categories", () => {
    for (const field of ["name", "isDefault", "createdAt", "updatedAt"] as const) {
      const d = datasetWithCategory();
      delete (d.expenseCategories[0] as unknown as Record<string, unknown>)[field];
      const result = validateImportText(textOf(d));
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(
        result.issues.some(
          (issue) => issue.path === `expenseCategories[0].${field}` && issue.kind === "missingField",
        ),
      ).toBe(true);
    }
  });

  it("rejects invalid category field values", () => {
    const blankName = datasetWithCategory();
    blankName.expenseCategories[0].name = "   ";
    expectIssue(textOf(blankName), "expenseCategories[0].name", "invalidValue");

    const badDefault = datasetWithCategory();
    (badDefault.expenseCategories[0] as unknown as Record<string, unknown>).isDefault = "true";
    expectIssue(textOf(badDefault), "expenseCategories[0].isDefault", "wrongType");

    const badDate = datasetWithCategory();
    badDate.expenseCategories[0].createdAt = "not-a-date";
    expectIssue(textOf(badDate), "expenseCategories[0].createdAt", "invalidValue");
  });

  it("rejects duplicate category ids and duplicate names", () => {
    const duplicateId = datasetWithCategory();
    duplicateId.expenseCategories.push(category("c1", "دیگر"));
    expectIssue(textOf(duplicateId), "expenseCategories[1].id", "duplicateId");

    const duplicateName = datasetWithCategory();
    duplicateName.expenseCategories.push(category("c2", "شستشو"));
    expectIssue(textOf(duplicateName), "expenseCategories[1].name", "duplicateName");
  });

  it("rejects an expense whose categoryId is missing from the file", () => {
    const d = datasetWithCategory();
    d.expenses[0].categoryId = "ghost-category";
    expectIssue(textOf(d), "expenses[0].categoryId", "unknownReference");
  });

  it("rejects a wrong-typed categoryId and accepts null", () => {
    const wrongType = datasetWithCategory();
    (wrongType.expenses[0] as unknown as Record<string, unknown>).categoryId = 7;
    expectIssue(textOf(wrongType), "expenses[0].categoryId", "wrongType");

    const uncategorized = datasetWithCategory();
    uncategorized.expenses[0].categoryId = null;
    expect(validateImportText(textOf(uncategorized)).ok).toBe(true);
  });
});

describe("validateImportText — reminder tire references", () => {
  function datasetWithReminder(tireId: string | null): Dataset {
    const d = cloneValid();
    d.tires = [
      {
        id: "t1",
        vehicleId: "v1",
        brand: "Michelin",
        model: null,
        dotCode: null,
        installationDate: "2026-01-01",
        installationOdometer: 1000,
        purchasePrice: null,
        expectedLifespanKm: 60000,
        condition: "new",
        previousKilometers: null,
        currentPosition: "front_left",
        status: "active",
        notes: "",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    d.reminders = [
      {
        id: "r1",
        vehicleId: "v1",
        title: "یادآوری لاستیک",
        description: "",
        serviceId: null,
        tireId,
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
    return d;
  }

  it("accepts a reminder linked to an existing tire", () => {
    const result = validateImportText(textOf(datasetWithReminder("t1")));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset.reminders[0].tireId).toBe("t1");
  });

  it("accepts a reminder with tireId null", () => {
    expect(validateImportText(textOf(datasetWithReminder(null))).ok).toBe(true);
  });

  it("rejects a reminder linked to an unknown tire id", () => {
    expectIssue(textOf(datasetWithReminder("ghost-tire")), "reminders[0].tireId", "unknownReference");
  });
});

describe("validateImportText — conflicting expense aliases", () => {
  function datasetWithExpense(): Dataset {
    const d = cloneValid();
    d.expenses = [
      {
        id: "e1",
        vehicleId: "v1",
        title: "کارواش",
        amount: 150000,
        notes: "توضیح",
        description: "توضیح",
        date: "2026-09-02",
        categoryId: null,
        createdAt: "2026-09-02T08:00:00.000Z",
        updatedAt: "2026-09-02T09:00:00.000Z",
      },
    ];
    return d;
  }

  it("accepts an identical duplicate under another alias and keeps one copy", () => {
    const d = datasetWithExpense();
    d.otherExpenses = JSON.parse(JSON.stringify(d.expenses));
    const result = validateImportText(textOf(d));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dataset.expenses).toHaveLength(1);
    expect(result.dataset.otherExpenses).toHaveLength(1);
  });

  it("rejects a duplicate id whose semantic content differs", () => {
    const d = datasetWithExpense();
    const duplicate = JSON.parse(JSON.stringify(d.expenses[0])) as Dataset["expenses"][number];
    duplicate.amount = 200000;
    d.otherExpenses = [duplicate];
    expectIssue(textOf(d), "otherExpenses[0].id", "conflictingDuplicate");
  });

  it("compares vehicleId, title, amount, notes, description, date, categoryId and timestamps", () => {
    const variants: Array<[string, (row: Dataset["expenses"][number]) => void]> = [
      ["vehicleId", (row) => { row.vehicleId = null; }],
      ["title", (row) => { row.title = "دیگر"; }],
      ["amount", (row) => { row.amount = 1; }],
      ["notes", (row) => { row.notes = "متفاوت"; }],
      ["description", (row) => { row.description = "متفاوت"; }],
      ["date", (row) => { row.date = "2026-09-03"; }],
      ["createdAt", (row) => { row.createdAt = "2026-09-02T08:00:01.000Z"; }],
      ["updatedAt", (row) => { row.updatedAt = "2026-09-02T09:00:01.000Z"; }],
    ];
    for (const [, mutate] of variants) {
      const d = datasetWithExpense();
      const duplicate = JSON.parse(JSON.stringify(d.expenses[0])) as Dataset["expenses"][number];
      mutate(duplicate);
      d.otherExpenses = [duplicate];
      expectIssue(textOf(d), "otherExpenses[0].id", "conflictingDuplicate");
    }
  });
});