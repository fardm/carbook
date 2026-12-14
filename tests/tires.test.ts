import { describe, expect, it } from "vitest";
import { defaultDataset } from "../src/domain/defaults";
import type { Dataset, Reminder, Vehicle } from "../src/domain/types";
import {
  calculateTire,
  deactivateTire,
  installTire,
  installTirePair,
  moveTire,
  reactivateTire,
  replaceTires,
  rotateTires,
  tireHistory,
  tireUsageKm,
  vehicleTireHistory,
} from "../src/domain/tire-calculations";
import {
  getCurrentTirePositions,
  positionChangeLabel,
  tireProductionDate,
} from "../src/domain/tire-utils";
import type { TirePosition } from "../src/domain/tire-types";
import { buildExport, serializeExport, validateImportText } from "../src/persistence/import-export";

/**
 * Tire system scenarios (request §8). Pure operations run on a real Dataset
 * draft; the service wraps the exact same functions in store.update().
 */

const VEHICLE_ID = "v1";

function vehicle(odometer: number | null = 10_000): Vehicle {
  return {
    id: VEHICLE_ID,
    name: "پژو ۲۰۷",
    make: "",
    model: "",
    year: 1398,
    fuelType: "gasoline",
    averageAnnualDistance: 12_000,
    currentOdometer: odometer,
    odometerUpdatedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function dataset(odometer: number | null = 10_000): Dataset {
  const data = defaultDataset();
  data.vehicles.push(vehicle(odometer));
  return data;
}

function install(
  data: Dataset,
  position: TirePosition,
  brand: string,
  odometer = 10_000,
  date = "2026-01-01",
) {
  return installTire(data, {
    vehicleId: VEHICLE_ID,
    brand,
    model: null,
    dotCode: "3224",
    installationDate: date,
    installationOdometer: odometer,
    purchasePrice: 5_000_000,
    position,
    notes: "",
  });
}

function installFour(data: Dataset): string[] {
  return [
    install(data, "front_left", "FL", 10_000).tire.id,
    install(data, "front_right", "FR", 10_200).tire.id,
    install(data, "rear_left", "RL", 10_400).tire.id,
    install(data, "rear_right", "RR", 10_600).tire.id,
  ];
}

function reminderLinkedTo(tireId: string): Reminder {
  return {
    id: "r1",
    vehicleId: VEHICLE_ID,
    title: "تعویض لاستیک",
    description: "",
    serviceId: null,
    tireId,
    syncWithService: false,
    type: "date_mileage",
    dueDate: "2028-01-01",
    dueMileage: 50_000,
    notificationOffsets: [],
    repeat: "none",
    repeatWeekday: null,
    repeatEveryKm: null,
    enabled: true,
    lastCompletedDate: null,
    lastCompletedMileage: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("tire installation", () => {
  it("1 — records a new tire in a vehicle position or the spare slot", () => {
    const data = dataset();
    const fl = install(data, "front_left", "Michelin");
    const spare = install(data, "spare", "SpareBrand");

    expect(data.tires).toHaveLength(2);
    expect(fl.tire.currentPosition).toBe("front_left");
    expect(fl.tire.status).toBe("active");
    expect(spare.tire.currentPosition).toBe("spare");
    expect(data.tireEvents).toHaveLength(2);
    expect(data.tireEvents[0].eventType).toBe("purchase_install");
    expect(data.tireEventItems).toHaveLength(2);
  });

  it("2 — records a full set of four tires", () => {
    const data = dataset();
    installFour(data);
    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(data.tires).toHaveLength(4);
    expect(positions.front_left?.brand).toBe("FL");
    expect(positions.front_right?.brand).toBe("FR");
    expect(positions.rear_left?.brand).toBe("RL");
    expect(positions.rear_right?.brand).toBe("RR");
    expect(positions.spare).toBeNull();
  });
});

describe("tire rotation", () => {
  it("3 — rotates four tires crosswise as ONE shared event", () => {
    const data = dataset();
    installFour(data);
    rotateTires(data, {
      vehicleId: VEHICLE_ID,
      pattern: "cross",
      eventDate: "2026-06-01",
      odometerAtEvent: 20_000,
      notes: "",
    });

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.rear_right?.brand).toBe("FL");
    expect(positions.rear_left?.brand).toBe("FR");
    expect(positions.front_right?.brand).toBe("RL");
    expect(positions.front_left?.brand).toBe("RR");

    expect(data.tireEvents).toHaveLength(5); // 4 installs + 1 shared rotation
    const rotation = data.tireEvents[4];
    expect(rotation.eventType).toBe("rotation");
    expect(data.tireEventItems.filter((item) => item.tireEventId === rotation.id)).toHaveLength(4);
  });

  it("4 — shows the shared event once in the set history and per tire", () => {
    const data = dataset();
    const ids = installFour(data);
    rotateTires(data, {
      vehicleId: VEHICLE_ID,
      pattern: "front_to_rear",
      eventDate: "2026-06-01",
      odometerAtEvent: 20_000,
      notes: "",
    });

    const setHistory = vehicleTireHistory(data, VEHICLE_ID);
    expect(setHistory.filter((event) => event.eventType === "rotation")).toHaveLength(1);
    expect(setHistory).toHaveLength(5);

    for (const id of ids) {
      expect(tireHistory(data, id).filter((entry) => entry.event.eventType === "rotation")).toHaveLength(1);
    }
    const first = tireHistory(data, ids[0])[0];
    expect(positionChangeLabel(first.item.fromPosition, first.item.toPosition)).toBe(
      "جلو چپ ← عقب چپ",
    );
  });

  it("5 — moves one tire manually and records one event", () => {
    const data = dataset();
    const fl = install(data, "front_left", "FL");
    moveTire(data, {
      tireId: fl.tire.id,
      toPosition: "spare",
      eventDate: "2026-03-01",
      odometerAtEvent: 15_000,
      notes: "",
    });
    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left).toBeNull();
    expect(positions.spare?.id).toBe(fl.tire.id);
    expect(data.tireEvents[1].eventType).toBe("rotation");
    expect(data.tireEventItems[1].fromPosition).toBe("front_left");
    expect(data.tireEventItems[1].toPosition).toBe("spare");
  });
});

describe("tire replacement", () => {
  it("6 — replaces one or two tires with new identities", () => {
    const data = dataset();
    const [fl, fr] = installFour(data);

    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          newTire: { brand: "NewFL", model: null, dotCode: "0125", purchasePrice: 6_000_000, notes: "" },
        },
        {
          oldTireId: fr,
          newTire: { brand: "NewFR", model: null, dotCode: "0225", purchasePrice: 6_000_000, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: 12_000_000,
      notes: "",
    });

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left?.brand).toBe("NewFL");
    expect(positions.front_right?.brand).toBe("NewFR");
    expect(positions.rear_left?.brand).toBe("RL");

    const event = data.tireEvents.find((candidate) => candidate.eventType === "replacement")!;
    expect(data.tireEventItems.filter((item) => item.tireEventId === event.id)).toHaveLength(4);
    // Both old tires left the use cycle instead of being sold or scrapped.
    expect(data.tires.find((tire) => tire.id === fl)?.status).toBe("inactive");
    expect(data.tires.find((tire) => tire.id === fr)?.status).toBe("inactive");
  });

  it("7 — keeps the identity and history of the replaced tire", () => {
    const data = dataset();
    const [fl] = installFour(data);
    const historyBefore = tireHistory(data, fl).length;

    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          newTire: { brand: "NewFL", model: null, dotCode: null, purchasePrice: null, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: null,
      notes: "",
    });

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left?.brand).toBe("NewFL");
    expect(positions.spare).toBeNull();
    expect(tireHistory(data, fl)).toHaveLength(historyBefore + 1);
  });

  it("7b — a paired replacement writes one shared event and keeps both histories", () => {
    const data = dataset();
    const [fl, fr] = installFour(data);
    const flBefore = tireHistory(data, fl).length;
    const frBefore = tireHistory(data, fr).length;

    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          newTire: { brand: "PairBrand", model: null, dotCode: "0125", purchasePrice: 3_000_000, notes: "" },
        },
        {
          oldTireId: fr,
          newTire: { brand: "PairBrand", model: null, dotCode: "0125", purchasePrice: 3_000_000, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: 6_000_000,
      notes: "",
    });

    const events = data.tireEvents.filter((event) => event.eventType === "replacement");
    expect(events).toHaveLength(1);
    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left?.brand).toBe("PairBrand");
    expect(positions.front_right?.brand).toBe("PairBrand");
    expect(positions.front_left?.purchasePrice).toBe(3_000_000);
    expect(positions.rear_left?.brand).toBe("RL");
    // The shared event shows up in both old tires' histories.
    expect(tireHistory(data, fl)).toHaveLength(flBefore + 1);
    expect(tireHistory(data, fr)).toHaveLength(frBefore + 1);
  });

  it("7c — a failed pair replacement writes nothing", () => {
    const data = dataset();
    const [fl, fr] = installFour(data);
    const tiresBefore = data.tires.length;
    const eventsBefore = data.tireEvents.length;
    const itemsBefore = data.tireEventItems.length;

    expect(() =>
      replaceTires(data, {
        vehicleId: VEHICLE_ID,
        replacements: [
          {
            oldTireId: fl,
            newTire: { brand: "NewFL", model: null, dotCode: null, purchasePrice: null, notes: "" },
          },
          {
            oldTireId: fr,
            newTire: { brand: "", model: null, dotCode: null, purchasePrice: null, notes: "" },
          },
        ],
        eventDate: "2026-07-01",
        odometerAtEvent: 30_000,
        totalCost: null,
        notes: "",
      }),
    ).toThrow();

    expect(data.tires).toHaveLength(tiresBefore);
    expect(data.tireEvents).toHaveLength(eventsBefore);
    expect(data.tireEventItems).toHaveLength(itemsBefore);
    expect(data.tires.find((tire) => tire.id === fl)?.status).toBe("active");
    expect(data.tires.find((tire) => tire.id === fr)?.status).toBe("active");
  });

  it("8 — deactivating a tire keeps its facts and history", () => {
    const data = dataset();
    const [fl] = installFour(data);

    deactivateTire(data, {
      tireId: fl,
      eventDate: "2026-08-01",
      odometerAtEvent: 35_000,
      notes: "",
    });

    const tire = data.tires.find((candidate) => candidate.id === fl)!;
    expect(tire.status).toBe("inactive");
    expect(tire.installationDate).toBe("2026-01-01");
    expect(tire.installationOdometer).toBe(10_000);
    expect(tireHistory(data, fl)).toHaveLength(2);

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left).toBeNull();
  });
});

describe("deactivation and reactivation", () => {
  it("an inactive tire cannot be rotated or replaced", () => {
    const data = dataset();
    const [fl] = installFour(data);
    deactivateTire(data, {
      tireId: fl,
      eventDate: "2026-08-01",
      odometerAtEvent: 35_000,
      notes: "",
    });

    expect(() =>
      moveTire(data, {
        tireId: fl,
        toPosition: "spare",
        eventDate: "2026-08-02",
        odometerAtEvent: 35_000,
        notes: "",
      }),
    ).toThrow();

    expect(() =>
      replaceTires(data, {
        vehicleId: VEHICLE_ID,
        replacements: [
          {
            oldTireId: fl,
            newTire: { brand: "New", model: null, dotCode: null, purchasePrice: null, notes: "" },
          },
        ],
        eventDate: "2026-08-02",
        odometerAtEvent: 35_000,
        totalCost: null,
        notes: "",
      }),
    ).toThrow();
  });

  it("reactivates into a chosen position with a new event and the first install facts", () => {
    const data = dataset();
    const [fl] = installFour(data);
    deactivateTire(data, {
      tireId: fl,
      eventDate: "2026-08-01",
      odometerAtEvent: 35_000,
      notes: "",
    });
    const eventsBefore = data.tireEvents.length;

    reactivateTire(data, {
      tireId: fl,
      position: "spare",
      eventDate: "2026-09-01",
      odometerAtEvent: 40_000,
      notes: "",
    });

    const tire = data.tires.find((candidate) => candidate.id === fl)!;
    expect(tire.status).toBe("active");
    expect(tire.currentPosition).toBe("spare");
    expect(tire.installationDate).toBe("2026-01-01");
    expect(tire.installationOdometer).toBe(10_000);
    expect(tireHistory(data, fl)).toHaveLength(3);

    const event = data.tireEvents[eventsBefore];
    expect(event.eventType).toBe("reactivate");
    expect(event.eventDate).toBe("2026-09-01");
    expect(event.odometerAtEvent).toBe(40_000);
    expect(getCurrentTirePositions(data.tires, VEHICLE_ID).spare?.id).toBe(fl);
  });

  it("reactivates into an occupied position by retiring the current tire", () => {
    const data = dataset();
    const [fl, fr] = installFour(data);
    deactivateTire(data, {
      tireId: fl,
      eventDate: "2026-08-01",
      odometerAtEvent: 35_000,
      notes: "",
    });

    reactivateTire(data, {
      tireId: fl,
      position: "front_right",
      eventDate: "2026-09-01",
      odometerAtEvent: 40_000,
      notes: "",
    });

    // The restored tire takes the slot; the old tire leaves the cycle but
    // keeps its history, so no position holds two active tires.
    const restored = data.tires.find((tire) => tire.id === fl)!;
    expect(restored.status).toBe("active");
    expect(restored.currentPosition).toBe("front_right");
    expect(getCurrentTirePositions(data.tires, VEHICLE_ID).front_right?.id).toBe(fl);
    const retired = data.tires.find((tire) => tire.id === fr)!;
    expect(retired.status).toBe("inactive");
    const restoreEvent = data.tireEvents.at(-1)!;
    expect(
      data.tireEventItems.find(
        (item) => item.tireId === fr && item.tireEventId === restoreEvent.id,
      )?.newTireId,
    ).toBe(fl);
    expect(tireHistory(data, fr)).toHaveLength(2);

    deactivateTire(data, {
      tireId: fl,
      eventDate: "2026-09-02",
      odometerAtEvent: 40_500,
      notes: "",
    });
    reactivateTire(data, {
      tireId: fl,
      position: "spare",
      eventDate: "2026-09-03",
      odometerAtEvent: 41_000,
      notes: "",
    });
    expect(data.tires.filter((tire) => tire.currentPosition === "spare")).toHaveLength(1);
    expect(() => install(data, "spare", "S2")).toThrow();
  });
});

describe("paired installation", () => {
  function pairInstall(data: Dataset, overrides: Record<string, unknown> = {}) {
    return installTirePair(data, {
      vehicleId: VEHICLE_ID,
      brand: "Michelin",
      model: "Pilot Sport",
      dotCode: "3224",
      installationDate: "2026-02-01",
      installationOdometer: 20_000,
      totalPrice: 12_000_000,
      expectedLifespanKm: 60_000,
      condition: "new",
      previousKilometers: null,
      positions: ["front_left", "front_right"],
      notes: "",
      ...overrides,
    } as Parameters<typeof installTirePair>[1]);
  }

  it("creates two separate tires with one shared purchase event", () => {
    const data = dataset(20_000);
    const result = pairInstall(data);

    expect(result.tires).toHaveLength(2);
    expect(data.tires).toHaveLength(2);
    expect(result.tires[0].id).not.toBe(result.tires[1].id);
    expect(new Set(data.tires.map((tire) => tire.id)).size).toBe(2);

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left?.id).toBe(result.tires[0].id);
    expect(positions.front_right?.id).toBe(result.tires[1].id);

    // Same facts, separate rows.
    for (const tire of result.tires) {
      expect(tire.brand).toBe("Michelin");
      expect(tire.status).toBe("active");
      expect(tire.purchasePrice).toBe(6_000_000);
      expect(tire.installationDate).toBe("2026-02-01");
    }

    // One event, exactly once in the set history, with two tire items.
    expect(data.tireEvents).toHaveLength(1);
    expect(data.tireEvents[0].eventType).toBe("purchase_install");
    expect(data.tireEvents[0].totalCost).toBe(12_000_000);
    expect(vehicleTireHistory(data, VEHICLE_ID)).toHaveLength(1);
    const items = data.tireEventItems.filter(
      (item) => item.tireEventId === data.tireEvents[0].id,
    );
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.individualCost)).toEqual([6_000_000, 6_000_000]);

    // Each tire owns the shared event in its own history.
    expect(tireHistory(data, result.tires[0].id)).toHaveLength(1);
    expect(tireHistory(data, result.tires[1].id)).toHaveLength(1);
  });

  it("replaces the active tires of the axle in the same atomic event", () => {
    const data = dataset(20_000);
    installFour(data);
    const before = data.tireEvents.length;
    const oldIds = data.tires.map((tire) => tire.id);

    const result = pairInstall(data);

    expect(data.tireEvents).toHaveLength(before + 1);
    expect(result.replaced).toHaveLength(2);
    for (const oldId of oldIds.slice(0, 2)) {
      const tire = data.tires.find((candidate) => candidate.id === oldId)!;
      expect(tire.status).toBe("inactive");
      expect(tireHistory(data, oldId)).toHaveLength(2);
    }

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.front_left?.brand).toBe("Michelin");
    expect(positions.front_right?.brand).toBe("Michelin");
  });

  it("writes nothing when the paired install is invalid", () => {
    const data = dataset(20_000);
    expect(() => pairInstall(data, { brand: "  " })).toThrow();
    expect(() => pairInstall(data, { positions: ["front_left"] })).toThrow();
    expect(() =>
      pairInstall(data, { positions: ["front_left", "front_left"] }),
    ).toThrow();
    expect(data.tires).toHaveLength(0);
    expect(data.tireEvents).toHaveLength(0);
    expect(data.tireEventItems).toHaveLength(0);
  });

  it("leaves both tires fully manageable afterwards", () => {
    const data = dataset(20_000);
    const result = pairInstall(data);

    rotateTires(data, {
      vehicleId: VEHICLE_ID,
      pattern: "front_to_rear",
      eventDate: "2026-06-01",
      odometerAtEvent: 25_000,
      notes: "",
    });
    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.rear_left?.id).toBe(result.tires[0].id);

    const calc = calculateTire(result.tires[0], { currentOdometer: 50_000 });
    expect(calc.kilometersUsed).toBe(30_000);
    expect(calc.estimatedRemainingKm).toBe(30_000);

    deactivateTire(data, {
      tireId: result.tires[0].id,
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      notes: "",
    });
    expect(data.tires.find((tire) => tire.id === result.tires[0].id)?.status).toBe(
      "inactive",
    );
  });
});

describe("tire type", () => {
  it("a new tire uses only the kilometers after installation", () => {
    const data = dataset(40_000);
    const tire = install(data, "front_left", "FL", 10_000).tire;
    expect(tire.condition).toBe("new");
    expect(tire.previousKilometers).toBeNull();
    expect(calculateTire(tire, { currentOdometer: 40_000 }).kilometersUsed).toBe(30_000);
  });

  it("a used tire counts its earlier kilometers in usage and health", () => {
    const data = dataset(40_000);
    const tire = installTire(data, {
      vehicleId: VEHICLE_ID,
      brand: "Used",
      model: null,
      dotCode: null,
      installationDate: "2026-01-01",
      installationOdometer: 10_000,
      purchasePrice: null,
      expectedLifespanKm: 60_000,
      condition: "used",
      previousKilometers: 15_000,
      position: "front_left",
      notes: "",
    }).tire;

    const calc = calculateTire(tire, { currentOdometer: 40_000 });
    expect(tire.condition).toBe("used");
    expect(calc.kilometersUsed).toBe(45_000);
    expect(calc.estimatedRemainingKm).toBe(15_000);
    expect(calc.suggestedReplacementOdometer).toBe(55_000);
  });
});

describe("tire usage and health", () => {
  it("9 — usage never resets after rotations", () => {
    const data = dataset(40_000);
    const fl = install(data, "front_left", "FL", 10_000).tire;

    for (let i = 0; i < 3; i += 1) {
      moveTire(data, {
        tireId: fl.id,
        toPosition: i % 2 === 0 ? "front_right" : "front_left",
        eventDate: `2026-0${i + 2}-01`,
        odometerAtEvent: 20_000 + i * 5_000,
        notes: "",
      });
    }

    const calc = calculateTire(fl, { currentOdometer: 40_000 });
    expect(calc.kilometersUsed).toBe(30_000);
    expect(calc.estimatedRemainingKm).toBe(10_000);
    expect(calc.healthPercentage).toBe(25);
    expect(calc.suggestedReplacementOdometer).toBe(50_000);
  });

  it("does not count usage when the vehicle odometer is unknown", () => {
    const data = dataset(null);
    const tire = install(data, "front_left", "FL").tire;
    expect(calculateTire(tire, { currentOdometer: null }).kilometersUsed).toBe(0);
  });
});

describe("position integrity", () => {
  it("10 — rejects a second active tire in one position or a second spare", () => {
    const data = dataset();
    install(data, "front_left", "A");
    expect(() => install(data, "front_left", "B")).toThrow();
    expect(data.tires).toHaveLength(1);
    expect(data.tireEvents).toHaveLength(1);

    install(data, "spare", "S1");
    expect(() => install(data, "spare", "S2")).toThrow();
    expect(data.tires.filter((tire) => tire.currentPosition === "spare")).toHaveLength(1);
  });

  it("rejects a conflicting rotation atomically (no event written)", () => {
    const data = dataset();
    const [fl] = installFour(data);
    const eventsBefore = data.tireEvents.length;
    expect(() =>
      rotateTires(data, {
        vehicleId: VEHICLE_ID,
        pattern: "manual",
        assignments: [
          { tireId: fl, fromPosition: "front_left", toPosition: "rear_left" },
        ],
        eventDate: "2026-06-01",
        odometerAtEvent: 20_000,
        notes: "",
      }),
    ).toThrow();
    expect(data.tireEvents).toHaveLength(eventsBefore);
    expect(data.tires.find((tire) => tire.id === fl)?.currentPosition).toBe("front_left");
  });

  it("11 — lists every shared event once in the set history", () => {
    const data = dataset();
    installFour(data);
    rotateTires(data, {
      vehicleId: VEHICLE_ID,
      pattern: "cross",
      eventDate: "2026-06-01",
      odometerAtEvent: 20_000,
      notes: "",
    });
    rotateTires(data, {
      vehicleId: VEHICLE_ID,
      pattern: "front_to_rear",
      eventDate: "2026-09-01",
      odometerAtEvent: 25_000,
      notes: "",
    });
    const events = vehicleTireHistory(data, VEHICLE_ID);
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length);
    expect(events).toHaveLength(6);
  });
});

describe("reminders linked to tires", () => {
  it("12 — clears the link when the tire is deactivated", () => {
    const data = dataset();
    const [fl] = installFour(data);
    data.reminders.push(reminderLinkedTo(fl));

    deactivateTire(data, {
      tireId: fl,
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      notes: "",
    });

    expect(data.reminders[0].tireId).toBeNull();
    expect(data.reminders[0].enabled).toBe(false);
  });

  it("clears and disables the link when the tire is replaced", () => {
    const data = dataset();
    const [fl, fr] = installFour(data);
    data.reminders.push(reminderLinkedTo(fl), {
      ...reminderLinkedTo(fr),
      id: "r2",
    });

    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          newTire: { brand: "NewFL", model: null, dotCode: null, purchasePrice: null, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: null,
      notes: "",
    });

    expect(data.reminders[0].tireId).toBeNull();
    expect(data.reminders[0].enabled).toBe(false);
    expect(data.reminders[1].tireId).toBe(fr);
  });
});

describe("spare tire indicators", () => {
  it("1 — a spare collects no mileage while the vehicle odometer grows", () => {
    const data = dataset(40_000);
    const spare = install(data, "spare", "Spare", 10_000).tire;

    const usage = tireUsageKm(data, spare, 40_000);
    expect(usage).toBe(0);
    expect(
      calculateTire(spare, { currentOdometer: 40_000 }, "2026-12-13", undefined, usage)
        .kilometersUsed,
    ).toBe(0);
  });

  it("2 — age counts from the DOT production date and lowers health over time", () => {
    const data = dataset(10_000);
    const spare = install(data, "spare", "Spare", 10_000).tire;
    expect(spare.dotCode).toBe("3224");
    expect(tireProductionDate(spare)).toBe("2024-08-05");

    const calc = calculateTire(
      spare,
      { currentOdometer: 10_000 },
      "2026-12-13",
      undefined,
      tireUsageKm(data, spare, 10_000),
    );
    expect(calc.ageInMonths).toBe(28);
    expect(calc.ageFromProduction).toBe(true);
    // Time factor only: 28 of 60 months used → 53%.
    expect(calc.healthPercentage).toBe(53);
  });

  it("3 — an installed spare gains mileage after it covers distance", () => {
    const data = dataset(10_000);
    const spare = install(data, "spare", "Spare", 10_000).tire;

    moveTire(data, {
      tireId: spare.id,
      toPosition: "front_left",
      eventDate: "2026-05-01",
      odometerAtEvent: 20_000,
      notes: "",
    });

    expect(tireUsageKm(data, spare, 40_000)).toBe(20_000);
  });

  it("4 — moving back to the spare keeps the mileage and stops counting", () => {
    const data = dataset(10_000);
    const spare = install(data, "spare", "Spare", 10_000).tire;

    moveTire(data, {
      tireId: spare.id,
      toPosition: "front_left",
      eventDate: "2026-05-01",
      odometerAtEvent: 20_000,
      notes: "",
    });
    moveTire(data, {
      tireId: spare.id,
      toPosition: "spare",
      eventDate: "2026-07-01",
      odometerAtEvent: 50_000,
      notes: "",
    });

    expect(tireUsageKm(data, spare, 50_000)).toBe(30_000);
    // The vehicle drives on without this tire: usage must not grow.
    expect(tireUsageKm(data, spare, 80_000)).toBe(30_000);
  });

  it("5 — earlier kilometers of a used tire stay in the total", () => {
    const data = dataset(40_000);
    const used = installTire(data, {
      vehicleId: VEHICLE_ID,
      brand: "Used",
      model: null,
      dotCode: "3224",
      installationDate: "2026-01-01",
      installationOdometer: 10_000,
      purchasePrice: null,
      condition: "used",
      previousKilometers: 15_000,
      position: "front_left",
      notes: "",
    }).tire;

    expect(tireUsageKm(data, used, 40_000)).toBe(45_000);
  });
});

describe("tire data round-trips through backup", () => {
  it("exports and validates tires, events and items", () => {
    const data = dataset();
    installFour(data);
    rotateTires(data, {
      vehicleId: VEHICLE_ID,
      pattern: "cross",
      eventDate: "2026-06-01",
      odometerAtEvent: 20_000,
      notes: "",
    });

    const text = serializeExport(buildExport(data, "2026-09-01T00:00:00.000Z"));
    const result = validateImportText(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dataset.tires).toHaveLength(4);
      expect(result.dataset.tireEvents).toHaveLength(5);
      expect(result.dataset.tireEventItems).toHaveLength(8);
    }
  });
});
