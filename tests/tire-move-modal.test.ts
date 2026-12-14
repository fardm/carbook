// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Tire, TirePosition } from "../src/domain/tire-types";
import {
  createRepository,
  type Repository,
  type StorageBackend,
} from "../src/persistence/repository";
import { store } from "../src/state/store";
import { tireDetailHash } from "../src/ui/router";
import { renderTires } from "../src/views/tires";

/**
 * The "new position" fields must always offer every valid slot, and a free
 * slot must be pickable. A full set has no free slot, so the form says so and
 * cannot be submitted instead of showing an empty list.
 */

if (typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

function memoryBackend(): StorageBackend {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function tire(id: string, position: TirePosition, status: Tire["status"] = "active"): Tire {
  return {
    id,
    vehicleId: "v1",
    brand: `Brand-${id}`,
    model: "",
    dotCode: "",
    installationDate: "2026-01-01",
    installationOdometer: 1000,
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

function seed(tires: Tire[]): void {
  store.update((draft) => {
    draft.vehicles = [
      {
        id: "v1",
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
    draft.tires = tires;
    draft.tireEvents = [];
    draft.tireEventItems = [];
    draft.settings.defaultVehicleId = "v1";
  });
}

let stop: (() => void) | null = null;
let container: HTMLElement;

function mount(tireId: string): HTMLElement {
  window.location.hash = tireDetailHash(tireId);
  container = document.createElement("div");
  document.body.appendChild(container);
  stop = renderTires(container);
  return container;
}

/** Lets the background save (store flush) settle. */
async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeAll(async () => {
  await store.ready();
});

beforeEach(async () => {
  await store.setRepository(createRepository(memoryBackend()));
});

afterEach(() => {
  stop?.();
  stop = null;
  document.body.removeChild(container);
});

describe("new position field", () => {
  it("offers free positions as selectable options", () => {
    seed([tire("t1", "front_left"), tire("t2", "rear_right")]);
    const view = mount("t1");
    view.querySelector<HTMLButtonElement>(".js-move-tire")!.click();

    const options = [
      ...view.querySelectorAll<HTMLOptionElement>("#tire-move-target option"),
    ];
    expect(options.map((option) => option.value)).toEqual([
      "front_right",
      "rear_left",
      "rear_right",
      "spare",
    ]);
    const free = options.filter((option) => !option.disabled);
    expect(free.map((option) => option.value)).toEqual(["front_right", "rear_left", "spare"]);
    expect(free[0].selected).toBe(true);
    expect(options[2].textContent).toContain("اشغال شده");
  });

  it("shows a hint instead of an empty list when the set is full", () => {
    seed([
      tire("t1", "front_left"),
      tire("t2", "front_right"),
      tire("t3", "rear_left"),
      tire("t4", "rear_right"),
      tire("t5", "spare"),
    ]);
    const view = mount("t1");
    view.querySelector<HTMLButtonElement>(".js-move-tire")!.click();

    const options = [
      ...view.querySelectorAll<HTMLOptionElement>("#tire-move-target option"),
    ];
    expect(options).toHaveLength(4);
    expect(options.every((option) => option.disabled)).toBe(true);
    expect(view.querySelector(".modal")!.textContent).toContain("هیچ موقعیت خالی");
    expect(
      view.querySelector<HTMLButtonElement>("#tire-move-form button[type=submit]")!.disabled,
    ).toBe(true);
  });

  it("offers the free spare when restoring a removed tire", () => {
    seed([
      tire("t1", "front_left"),
      tire("t2", "front_right"),
      tire("t3", "rear_left"),
      tire("t4", "rear_right"),
      tire("t5", "spare", "inactive"),
    ]);
    const view = mount("t5");
    view.querySelector<HTMLButtonElement>(".js-reactivate-tire")!.click();

    const options = [
      ...view.querySelectorAll<HTMLOptionElement>("#tire-reactivate-position option"),
    ];
    expect(options.map((option) => option.value)).toEqual(["spare"]);
    expect(options[0].selected).toBe(true);
  });
});

describe("move save", () => {
  function openMoveAndChoose(view: HTMLElement, position: string): HTMLFormElement {
    view.querySelector<HTMLButtonElement>(".js-move-tire")!.click();
    const select = view.querySelector<HTMLSelectElement>("#tire-move-target")!;
    select.value = position;
    return view.querySelector<HTMLFormElement>("#tire-move-form")!;
  }

  function submit(form: HTMLFormElement): void {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }

  it("closes at once, saves once and reports success", async () => {
    seed([tire("t1", "front_left"), tire("t2", "front_right")]);
    const view = mount("t1");
    const form = openMoveAndChoose(view, "spare");

    submit(form);

    // The modal is gone before the backend answers.
    expect(view.querySelector("#tire-move-form")).toBeNull();
    // A second click on the same (detached) form must not start a new write.
    submit(form);

    await settle();

    expect(store.get().tires.find((candidate) => candidate.id === "t1")!.currentPosition).toBe(
      "spare",
    );
    expect(store.get().tireEvents).toHaveLength(1);
    expect(view.textContent).toContain("جابه‌جایی لاستیک ثبت شد.");
  });

  it("brings the form back with the chosen position when the save fails", async () => {
    seed([tire("t1", "front_left"), tire("t2", "front_right")]);
    const failing: Repository = {
      load: () => store.get(),
      save: () => undefined,
      clear: () => undefined,
      flush: () => Promise.reject(new Error("ذخیره‌سازی ابری ناموفق بود")),
    };
    await store.setRepository(failing);

    const view = mount("t1");
    const form = openMoveAndChoose(view, "spare");
    submit(form);
    expect(view.querySelector("#tire-move-form")).toBeNull();

    await settle();

    expect(view.querySelector("#tire-move-form")).not.toBeNull();
    expect(view.querySelector<HTMLSelectElement>("#tire-move-target")!.value).toBe("spare");
    expect(view.textContent).toContain("ذخیره‌سازی ابری ناموفق بود");
    expect(store.get().tires.find((candidate) => candidate.id === "t1")!.currentPosition).toBe(
      "front_left",
    );
  });
});
