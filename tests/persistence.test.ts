import { describe, expect, it } from "vitest";
import { CURRENT_VERSION, defaultDataset } from "../src/domain/defaults";
import { loadFromString } from "../src/persistence/repository";

describe("loadFromString — defensive loading", () => {
  it("falls back to default for invalid JSON", () => {
    expect(loadFromString("{oops")).toEqual(defaultDataset());
  });

  it("falls back to default for non-object roots", () => {
    expect(loadFromString('"hello"')).toEqual(defaultDataset());
    expect(loadFromString("[1,2,3]")).toEqual(defaultDataset());
    expect(loadFromString("42")).toEqual(defaultDataset());
  });

  it("falls back to default when version is missing or not a number", () => {
    expect(loadFromString('{"vehicles":[]}')).toEqual(defaultDataset());
    expect(loadFromString('{"version":"1"}')).toEqual(defaultDataset());
  });

  it("falls back to default for an unsupported version (older or newer)", () => {
    // v8 is the baseline: pre-v8 (e.g. v7 inspection-era) data has no
    // migration path, and future versions are unknown — both are ignored.
    expect(loadFromString(JSON.stringify({ version: 7, vehicles: [{ id: "x" }] }))).toEqual(defaultDataset());
    expect(loadFromString(JSON.stringify({ version: 99, vehicles: [{ id: "x" }] }))).toEqual(defaultDataset());
  });

  it("repairs partially-shaped current-version data", () => {
    const migrated = loadFromString(
      JSON.stringify({ version: CURRENT_VERSION, settings: { statusThresholds: { dueSoonPercent: 30 } } }),
    );
    expect(migrated.version).toBe(CURRENT_VERSION);
    // Missing arrays are repaired; settings merge with defaults.
    expect(migrated.vehicles).toEqual([]);
    expect(migrated.maintenanceItems).toEqual([]);
    expect(migrated.serviceHistory).toEqual([]);
    expect(migrated.settings.statusThresholds).toEqual({ dueSoonPercent: 30, duePercent: 5 });
    expect(migrated.settings.theme).toBe("system");
    expect(migrated.settings.calendar).toBe("jalali");
    expect(migrated.settings.currency).toBe("IRR");
  });
});
