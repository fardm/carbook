// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Vehicle } from "../src/domain/types";
import { createRepository, type Repository, type StorageBackend } from "../src/persistence/repository";
import { store } from "../src/state/store";
import { renderTires } from "../src/views/tires";

/**
 * The install form closes at once and the save continues in the background.
 * These tests drive the real view against the real store:
 * - a paired install must never show the "active tire on this axle" warning for
 *   the two tires it is saving itself;
 * - a second submit click must not create a second pair;
 * - a failed save must bring the same form back with its values and the error.
 */

const WARNING = "لاستیک فعال وجود دارد";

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

function vehicle(): Vehicle {
  return {
    id: "v1",
    name: "پژو ۲۰۷",
    make: "",
    model: "",
    year: 1398,
    fuelType: "gasoline",
    averageAnnualDistance: 12_000,
    currentOdometer: 10_000,
    odometerUpdatedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function seed(): void {
  store.update((draft) => {
    draft.vehicles = [vehicle()];
    draft.tires = [];
    draft.tireEvents = [];
    draft.tireEventItems = [];
    draft.settings.defaultVehicleId = "v1";
  });
}

let stop: (() => void) | null = null;
let container: HTMLElement;

function mountTires(): HTMLElement {
  window.location.hash = "#/tires";
  container = document.createElement("div");
  document.body.appendChild(container);
  stop = renderTires(container);
  return container;
}

function clickSlot(target: HTMLElement, position: string): void {
  target
    .querySelector<HTMLButtonElement>(`.js-install-slot[data-position="${position}"]`)!
    .click();
}

function typeInto(target: HTMLElement, selector: string, value: string): void {
  const input = target.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function submitForm(target: HTMLElement): HTMLFormElement {
  const form = target.querySelector<HTMLFormElement>("#tire-install-form")!;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  return form;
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
  seed();
});

afterEach(() => {
  stop?.();
  stop = null;
  document.body.innerHTML = "";
});

describe("tire install form", () => {
  it("closes at once, shows no axle warning for its own pair, and saves once", async () => {
    const view = mountTires();
    clickSlot(view, "front_left");
    const pair = view.querySelector<HTMLInputElement>('input[name="installMode"][value="pair"]')!;
    pair.checked = true;
    pair.dispatchEvent(new Event("change", { bubbles: true }));

    // An empty axle never shows the replacement warning.
    expect(view.textContent).not.toContain(WARNING);

    typeInto(view, "#tire-brand", "Michelin");
    const form = submitForm(view);

    // The modal is gone before the backend answers.
    expect(view.querySelector("#tire-install-form")).toBeNull();
    expect(view.textContent).not.toContain(WARNING);

    // A second click on the same (detached) form must not start a new write.
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await settle();

    expect(store.get().tires).toHaveLength(2);
    expect(view.textContent).not.toContain(WARNING);
    expect(document.querySelector(".tire-toast")?.textContent).toContain(
      "دو لاستیک ثبت و نصب شد.",
    );
  });

  it("brings the same form back with its values when the save fails", async () => {
    const failing: Repository = {
      load: () => store.get(),
      save: () => undefined,
      clear: () => undefined,
      flush: () => Promise.reject(new Error("ذخیره‌سازی ابری ناموفق بود")),
    };
    await store.setRepository(failing);

    const view = mountTires();
    clickSlot(view, "front_left");
    typeInto(view, "#tire-brand", "Bridgestone");
    submitForm(view);

    expect(view.querySelector("#tire-install-form")).toBeNull();
    await settle();

    // The form is back with the typed brand and the real backend error.
    expect(view.querySelector("#tire-install-form")).not.toBeNull();
    expect(view.querySelector<HTMLInputElement>("#tire-brand")!.value).toBe("Bridgestone");
    expect(document.querySelector(".tire-toast--error")?.textContent).toContain(
      "ذخیره‌سازی ابری ناموفق بود",
    );
    // The failed write was rolled back, so no tire stays behind.
    expect(store.get().tires).toHaveLength(0);
  });
});
