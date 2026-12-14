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

  it("offers all five positions when restoring a removed tire", () => {
    seed([
      tire("t1", "front_left"),
      tire("t2", "front_right"),
      tire("t3", "rear_left"),
      tire("t4", "rear_right"),
      tire("t5", "spare", "inactive"),
    ]);
    const view = mount("t5");
    view.querySelector<HTMLButtonElement>(".js-detail-menu-toggle")!.click();
    view.querySelector<HTMLButtonElement>(".js-reactivate-tire")!.click();

    const options = [
      ...view.querySelectorAll<HTMLOptionElement>("#tire-reactivate-position option"),
    ];
    expect(options.map((option) => option.value)).toEqual([
      "front_left",
      "front_right",
      "rear_left",
      "rear_right",
      "spare",
    ]);
    expect(options.every((option) => !option.disabled)).toBe(true);
    // Every wheel is taken, so only the spare is free and preselected.
    expect(options[4].selected).toBe(true);
    // Each option shows just the position name, with no extra label.
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      "جلو چپ",
      "جلو راست",
      "عقب چپ",
      "عقب راست",
      "زاپاس",
    ]);
  });

  it("restores into an occupied position and retires the current tire", async () => {
    seed([tire("t1", "front_left", "inactive"), tire("t2", "front_right")]);
    const view = mount("t1");
    view.querySelector<HTMLButtonElement>(".js-detail-menu-toggle")!.click();
    view.querySelector<HTMLButtonElement>(".js-reactivate-tire")!.click();
    const select = view.querySelector<HTMLSelectElement>("#tire-reactivate-position")!;
    select.value = "front_right";
    const form = view.querySelector<HTMLFormElement>("#tire-reactivate-form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();

    const restored = store.get().tires.find((candidate) => candidate.id === "t1")!;
    const retired = store.get().tires.find((candidate) => candidate.id === "t2")!;
    expect(`${restored.currentPosition}/${restored.status}`).toBe("front_right/active");
    expect(retired.status).toBe("inactive");
    expect(document.querySelector(".tire-toast")).toBeNull();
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
    expect(document.querySelector(".tire-toast")).toBeNull();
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
    expect(document.querySelector(".tire-toast")).toBeNull();
    expect(store.get().tires.find((candidate) => candidate.id === "t1")!.currentPosition).toBe(
      "front_left",
    );
  });
});

describe("manual rotation board", () => {
  /** The rotate button lives on the tires list page. */
  function mountList(): HTMLElement {
    window.location.hash = "#/tires";
    container = document.createElement("div");
    document.body.appendChild(container);
    stop = renderTires(container);
    return container;
  }

  function openManual(view: HTMLElement): void {
    view.querySelector<HTMLButtonElement>(".js-rotate")!.click();
    const radio = view.querySelector<HTMLInputElement>('input[name="pattern"][value="manual"]')!;
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /** One pointer drag: press the tire card, release it on a position slot. */
  function dragTo(view: HTMLElement, tireId: string, position: TirePosition): void {
    const card = view.querySelector<HTMLElement>(
      `.js-tire-drag[data-tire-id="${tireId}"]`,
    )!;
    card.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }),
    );
    view
      .querySelector<HTMLElement>(`[data-drop-position="${position}"]`)!
      .dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 0, clientY: 0 }));
  }

  it("shows draggable cards with brand and display code instead of selects", () => {
    seed([tire("t1", "front_left"), tire("t2", "front_right")]);
    const view = mountList();
    openManual(view);

    expect(view.querySelectorAll("select.js-manual-target")).toHaveLength(0);
    const cards = [...view.querySelectorAll<HTMLElement>(".js-tire-drag")];
    expect(cards).toHaveLength(2);
    expect(cards[0].dataset.tireId).toBe("t1");
    expect(cards[0].textContent).toContain("Brand-t1");
    expect(cards[0].textContent).toMatch(/T-\d+/);
    expect(cards[0].textContent).not.toContain("کیلومتر");
  });

  it("swaps two tires when one is dropped on the other", async () => {
    seed([tire("t1", "front_left"), tire("t2", "front_right")]);
    const view = mountList();
    openManual(view);

    dragTo(view, "t1", "front_right");

    // The board already shows the planned swap.
    expect(
      view
        .querySelector<HTMLElement>('[data-drop-position="front_right"] .js-tire-drag')
        ?.dataset.tireId,
    ).toBe("t1");
    expect(
      view
        .querySelector<HTMLElement>('[data-drop-position="front_left"] .js-tire-drag')
        ?.dataset.tireId,
    ).toBe("t2");

    view
      .querySelector<HTMLFormElement>("#tire-rotate-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();

    const tires = store.get().tires;
    expect(tires.find((candidate) => candidate.id === "t1")!.currentPosition).toBe("front_right");
    expect(tires.find((candidate) => candidate.id === "t2")!.currentPosition).toBe("front_left");
    expect(store.get().tireEvents).toHaveLength(1);
    expect(document.querySelector(".tire-toast")).toBeNull();
  });

  it("moves a tire into a free position", async () => {
    seed([tire("t1", "front_left")]);
    const view = mountList();
    openManual(view);

    dragTo(view, "t1", "spare");
    view
      .querySelector<HTMLFormElement>("#tire-rotate-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();

    expect(store.get().tires[0].currentPosition).toBe("spare");
    expect(store.get().tireEvents).toHaveLength(1);
  });
});

describe("replace picker", () => {
  function mountList(): HTMLElement {
    window.location.hash = "#/tires";
    container = document.createElement("div");
    document.body.appendChild(container);
    stop = renderTires(container);
    return container;
  }

  it("shows tires on a schematic with position, brand and code", () => {
    seed([tire("t1", "front_left"), tire("t2", "rear_right")]);
    const view = mountList();
    view.querySelector<HTMLButtonElement>(".js-replace")!.click();

    expect(view.querySelector(".tire-replace-list")).toBeNull();
    const picks = [...view.querySelectorAll<HTMLElement>(".tire-pick")];
    expect(picks).toHaveLength(2);
    expect(view.querySelectorAll(".tire-drop--empty")).toHaveLength(3);
    expect(picks[0].textContent).toContain("جلو چپ");
    expect(picks[0].textContent).toContain("Brand-t1");
    expect(picks[0].textContent).toMatch(/T-\d+/);
  });

  it("marks the picked tire and keeps the checkbox selection", () => {
    seed([tire("t1", "front_left"), tire("t2", "front_right")]);
    const view = mountList();
    view.querySelector<HTMLButtonElement>(".js-replace")!.click();

    view.querySelector<HTMLInputElement>('.js-replace-select[value="t1"]')!.click();

    const selected = [...view.querySelectorAll<HTMLElement>(".tire-pick--selected")];
    expect(selected).toHaveLength(1);
    expect(selected[0].querySelector<HTMLInputElement>(".js-replace-select")!.value).toBe("t1");
    // The new-tire block for the picked tire appears, as before.
    expect(view.querySelector("#new-t1-brand")).not.toBeNull();
  });
});

describe("edit, delete and restore save", () => {
  function submit(form: HTMLFormElement): void {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }

  it("closes the edit form at once and reports success", async () => {
    seed([tire("t1", "front_left")]);
    const view = mount("t1");
    view.querySelector<HTMLButtonElement>(".js-edit-tire")!.click();
    const form = view.querySelector<HTMLFormElement>("#tire-edit-form")!;
    view.querySelector<HTMLInputElement>("#tire-edit-brand")!.value = "NewBrand";

    submit(form);
    expect(view.querySelector("#tire-edit-form")).toBeNull();

    await settle();

    expect(store.get().tires[0].brand).toBe("NewBrand");
    expect(document.querySelector(".tire-toast")).toBeNull();
  });

  it("opens the delete form again with the real error when the save fails", async () => {
    seed([tire("t1", "front_left")]);
    const failing: Repository = {
      load: () => store.get(),
      save: () => undefined,
      clear: () => undefined,
      flush: () => Promise.reject(new Error("ذخیره‌سازی ابری ناموفق بود")),
    };
    await store.setRepository(failing);
    const view = mount("t1");
    view.querySelector<HTMLButtonElement>(".js-deactivate-tire")!.click();
    const form = view.querySelector<HTMLFormElement>("#tire-deactivate-form")!;

    submit(form);
    expect(view.querySelector("#tire-deactivate-form")).toBeNull();

    await settle();

    expect(view.querySelector("#tire-deactivate-form")).not.toBeNull();
    expect(document.querySelector(".tire-toast")).toBeNull();
    expect(store.get().tires[0].status).toBe("active");
  });

  it("writes the restore once when the button is clicked twice", async () => {
    seed([tire("t1", "spare", "inactive"), tire("t2", "front_right")]);
    const view = mount("t1");
    view.querySelector<HTMLButtonElement>(".js-detail-menu-toggle")!.click();
    view.querySelector<HTMLButtonElement>(".js-reactivate-tire")!.click();
    view.querySelector<HTMLSelectElement>("#tire-reactivate-position")!.value = "front_left";
    const form = view.querySelector<HTMLFormElement>("#tire-reactivate-form")!;

    submit(form);
    submit(form);
    await settle();

    const restored = store.get().tires.find((candidate) => candidate.id === "t1")!;
    expect(`${restored.currentPosition}/${restored.status}`).toBe("front_left/active");
    expect(store.get().tireEvents).toHaveLength(1);
    expect(document.querySelector(".tire-toast")).toBeNull();
  });
});
