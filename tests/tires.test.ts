import { describe, expect, it } from "vitest";
import { defaultDataset } from "../src/domain/defaults";
import type { Dataset, Reminder, Vehicle } from "../src/domain/types";
import {
  calculateTire,
  installTire,
  moveTire,
  replaceTires,
  retireTire,
  rotateTires,
  tireHistory,
  vehicleTireHistory,
} from "../src/domain/tire-calculations";
import {
  getCurrentTirePositions,
  positionChangeLabel,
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
          disposition: "sell",
          newTire: { brand: "NewFL", model: null, dotCode: "0125", purchasePrice: 6_000_000, notes: "" },
        },
        {
          oldTireId: fr,
          disposition: "scrap",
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
    expect(data.tires.find((tire) => tire.id === fl)?.status).toBe("sold");
    expect(data.tires.find((tire) => tire.id === fr)?.status).toBe("scrapped");
  });

  it("7 — turns the old tire into the spare with the SAME identity and history", () => {
    const data = dataset();
    const [fl] = installFour(data);
    const historyBefore = tireHistory(data, fl).length;

    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          disposition: "keep_as_spare",
          newTire: { brand: "NewFL", model: null, dotCode: null, purchasePrice: null, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: null,
      notes: "",
    });

    const positions = getCurrentTirePositions(data.tires, VEHICLE_ID);
    expect(positions.spare?.id).toBe(fl);
    expect(positions.front_left?.brand).toBe("NewFL");
    expect(tireHistory(data, fl)).toHaveLength(historyBefore + 1);
  });

  it("8 — keeps the history of sold/scrapped tires", () => {
    const data = dataset();
    const [fl] = installFour(data);
    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          disposition: "sell",
          newTire: { brand: "NewFL", model: null, dotCode: null, purchasePrice: null, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: null,
      notes: "",
    });
    retireTire(data, {
      tireId: data.tires.find((tire) => tire.brand === "FR")!.id,
      status: "scrapped",
      eventDate: "2026-08-01",
      odometerAtEvent: 35_000,
      notes: "",
    });

    const sold = data.tires.find((tire) => tire.id === fl)!;
    expect(sold.status).toBe("sold");
    expect(tireHistory(data, fl)).toHaveLength(2);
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
  it("12 — keeps the link when the old tire becomes the spare", () => {
    const data = dataset();
    const [fl] = installFour(data);
    data.reminders.push(reminderLinkedTo(fl));

    replaceTires(data, {
      vehicleId: VEHICLE_ID,
      replacements: [
        {
          oldTireId: fl,
          disposition: "keep_as_spare",
          newTire: { brand: "NewFL", model: null, dotCode: null, purchasePrice: null, notes: "" },
        },
      ],
      eventDate: "2026-07-01",
      odometerAtEvent: 30_000,
      totalCost: null,
      notes: "",
    });

    expect(data.reminders[0].tireId).toBe(fl);
    expect(data.reminders[0].enabled).toBe(true);
  });

  it("clears and disables the link when the tire is sold or scrapped", () => {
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
          disposition: "sell",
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
