import { html } from "lit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../data/db.ts";
import {
  DEFAULT_SEASON,
  categoriesRepo,
  metaRepo,
  rationsRepo,
} from "../data/index.ts";
import {
  HORSE_ID,
  makeHorse,
  makePost,
  makeRation,
  resetDb,
} from "../data/__tests__/factories.ts";
import { indexedDbStoresBlobs } from "../components/__tests__/blob-storage.ts";
import { fixture, settled, waitFor } from "../components/__tests__/fixture.ts";
import "./CustomizeView.ts";
import type { CustomizeView } from "./CustomizeView.ts";

import type { CustomizeTab } from "../commons/sections.ts";
import type { AppSwitch } from "../components/app-switch/app-switch.ts";
import type { CustomizeCategories } from "../components/customize-categories/customize-categories.ts";
import type { CustomizeHorse } from "../components/customize-horse/customize-horse.ts";
import type { AppInput } from "../components/app-input/app-input.ts";
import type { AppModal } from "../components/app-modal/app-modal.ts";
import type { AppSelect } from "../components/app-select/app-select.ts";
import type { CustomizeRation } from "../components/customize-ration/customize-ration.ts";
import type { HorseRation } from "../components/horse-ration/horse-ration.ts";
import type { RationForm } from "../components/ration-form/ration-form.ts";
import type { RationSheet } from "../components/ration-sheet/ration-sheet.ts";

const mount = (current: CustomizeTab = "ration") =>
  fixture<CustomizeView>(
    html`<customize-view .tab=${current}></customize-view>`,
  );

/** The pieces of the tab live in their own shadow roots. */
const tab = (el: CustomizeView) =>
  el.querySelector<CustomizeRation>("customize-ration")!;
const list = (el: CustomizeView) =>
  tab(el).renderRoot.querySelector<HorseRation>("horse-ration")!;
const sheet = (el: CustomizeView) =>
  el.querySelector<RationSheet>("ration-sheet")!;
/** The add form's fields, one shadow root further down. */
const addForm = (el: CustomizeView) =>
  tab(el).renderRoot.querySelector<RationForm>("ration-form")!.renderRoot;
const editForm = (el: CustomizeView) =>
  sheet(el).renderRoot.querySelector<RationForm>("ration-form")!;

const rows = (el: CustomizeView) =>
  list(el)?.renderRoot.querySelectorAll(".item").length ?? 0;

const rowButton = (el: CustomizeView, label: string) =>
  list(el).renderRoot.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  )!;

const dialogButton = (el: CustomizeView, label: string) =>
  [...el.querySelectorAll<HTMLButtonElement>(".confirm-dialog__button")].find(
    (button) => button.textContent?.includes(label),
  )!;

/**
 * Types into an `app-input` found by `name` — a property, not a reflected
 * attribute, so it is filtered on rather than selected.
 */
const typeInto = async (root: ParentNode, name: string, value: string) => {
  const field = [...root.querySelectorAll<AppInput>("app-input")].find(
    (input) => input.name === name,
  )!;
  const input = field.renderRoot.querySelector("input")!;
  input.value = value;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true }),
  );
  await settled(field);
};

const pickMonth = async (el: CustomizeView, name: string, month: string) => {
  const field = [...addForm(el).querySelectorAll<AppSelect>("app-select")].find(
    (select) => select.name === name,
  )!;
  const select = field.renderRoot.querySelector("select")!;
  select.value = month;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await settled(field);
};

const pickUnit = async (el: CustomizeView, unit: string) => {
  const field = addForm(el).querySelector("app-unit-select")!;
  field.renderRoot
    .querySelector<HTMLInputElement>(`input[value="${unit}"]`)!
    .click();
  await settled(field);
};

/** Lets the async submit handler and the live query both run. */
const flush = async (el: CustomizeView) => {
  await settled(el);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settled(el);
};

beforeEach(async () => {
  await resetDb();
  await db.horses.add(makeHorse());
});

describe("customize-view › ration", () => {
  it("adds a product with its period at the end of the plan, then clears the form", async () => {
    await db.rationItems.add(makeRation({ id: "ration-a", label: "Sel" }));
    const el = await mount();
    await waitFor(el, () => rows(el) === 1);

    const root = addForm(el);
    await typeInto(root, "label", "Huile de lin");
    await typeInto(root, "quantity", "40");
    await pickUnit(el, "mL");
    await pickMonth(el, "seasonFrom", "10");
    await pickMonth(el, "seasonTo", "4");
    root.querySelector("form")!.requestSubmit();
    await flush(el);

    await waitFor(el, () => rows(el) === 2);
    expect(list(el).renderRoot.textContent).toContain("Oct. → Avr.");

    const plan = await rationsRepo.listByHorse(HORSE_ID);
    expect(plan[1]).toMatchObject({
      label: "Huile de lin",
      quantity: 40,
      unit: "mL",
      season: { from: 10, to: 4 },
      sortOrder: 1,
    });

    const label = [...root.querySelectorAll<AppInput>("app-input")].find(
      (input) => input.name === "label",
    )!;
    await settled(label);
    expect(label.value).toBe("");
  });

  it("shows the errors and writes nothing when the form is incomplete", async () => {
    await db.rationItems.add(makeRation({ id: "ration-a", label: "Sel" }));
    const el = await mount();
    // The list having loaded means the active horse has too — the add handler
    // has nothing to write against before that.
    await waitFor(el, () => rows(el) === 1);
    await flush(el);

    addForm(el).querySelector("form")!.requestSubmit();
    await flush(el);

    expect(await db.rationItems.count()).toBe(1);
    expect(tab(el).errors.label).toBeTruthy();
    expect(tab(el).errors.quantity).toBeTruthy();
    expect(tab(el).errors.unit).toBeTruthy();
  });

  it("the pencil opens the sheet prefilled with that line, and saving writes only it", async () => {
    await db.rationItems.bulkAdd([
      makeRation({
        id: "ration-a",
        label: "Fib & Fib",
        quantity: 1.5,
        sortOrder: 0,
      }),
      makeRation({
        id: "ration-b",
        label: "Huile de lin",
        quantity: 0.1,
        unit: "L",
        season: DEFAULT_SEASON,
        sortOrder: 1,
      }),
    ]);
    const el = await mount();
    await waitFor(el, () => rows(el) === 2);

    rowButton(el, "Modifier Huile de lin").click();
    await settled(el);
    await settled(sheet(el));
    expect(sheet(el).open).toBe(true);

    const form = editForm(el);
    await settled(form);
    const field = (name: string) =>
      [
        ...form.renderRoot.querySelectorAll<AppInput | AppSelect>(
          "app-input, app-select",
        ),
      ].find((input) => input.name === name)!;
    expect(field("label").value).toBe("Huile de lin");
    expect(field("quantity").value).toBe("0,1");
    expect(field("seasonFrom").value).toBe(String(DEFAULT_SEASON.from));
    expect(field("seasonTo").value).toBe(String(DEFAULT_SEASON.to));

    await typeInto(form.renderRoot, "quantity", "0,2");
    form.requestSubmit();
    await flush(el);

    const a = await db.rationItems.get("ration-a");
    const b = await db.rationItems.get("ration-b");
    expect(b?.quantity).toBe(0.2);
    expect(b?.label).toBe("Huile de lin");
    expect(a?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(sheet(el).open).toBe(false);
  });

  it("the bin asks first: Annuler keeps the line, Supprimer removes it", async () => {
    await db.rationItems.add(makeRation({ id: "ration-a", label: "Sel" }));
    const el = await mount();
    await waitFor(el, () => rows(el) === 1);

    rowButton(el, "Supprimer Sel").click();
    await settled(el);
    dialogButton(el, "Annuler").click();
    await flush(el);
    expect((await db.rationItems.get("ration-a"))?.deletedAt).toBeNull();

    rowButton(el, "Supprimer Sel").click();
    await settled(el);
    dialogButton(el, "Supprimer").click();
    await flush(el);

    await waitFor(el, () => rows(el) === 0);
    expect((await db.rationItems.get("ration-a"))?.deletedAt).not.toBeNull();
  });
});

const BLOBS = await indexedDbStoresBlobs();

describe("customize-view › cheval", () => {
  const card = (el: CustomizeView) =>
    el.querySelector<CustomizeHorse>("customize-horse")!;
  const control = <T extends HTMLElement>(el: CustomizeView, id: string) =>
    card(el).renderRoot.querySelector<T>(`#${id}`)!;

  it("prefills the card, shows the age, and saves an edit", async () => {
    await db.horses.update(HORSE_ID, {
      breed: "Selle Français",
      sireNumber: "00000000A",
    });
    const el = await mount("cheval");
    await waitFor(
      el,
      () =>
        control<HTMLInputElement>(el, "horse-breed")?.value ===
        "Selle Français",
    );

    expect(control<HTMLSelectElement>(el, "horse-sex").value).toBe("jument");
    expect(control<HTMLInputElement>(el, "horse-sireNumber").value).toBe(
      "00000000A",
    );
    expect(
      card(el).renderRoot.querySelector(".item__age")?.textContent,
    ).toMatch(/\d+ ans?/);

    control<HTMLInputElement>(el, "horse-coat").value = "Bai cerise";
    card(el).renderRoot.querySelector("form")!.requestSubmit();
    await flush(el);

    await waitFor(el, () => card(el).status === "Modifications enregistrées.");
    expect((await db.horses.get(HORSE_ID))?.coat).toBe("Bai cerise");
  });

  it("edits the prénom and nom, and refuses a blank prénom", async () => {
    const el = await mount("cheval");
    await waitFor(
      el,
      () =>
        control<HTMLInputElement>(el, "horse-firstName")?.value === "Ladympala",
    );
    expect(control<HTMLInputElement>(el, "horse-lastName").value).toBe("");

    control<HTMLInputElement>(el, "horse-firstName").value = "";
    card(el).renderRoot.querySelector("form")!.requestSubmit();
    await flush(el);
    await waitFor(el, () => card(el).errors.firstName !== undefined);

    control<HTMLInputElement>(el, "horse-firstName").value = "Lady";
    control<HTMLInputElement>(el, "horse-lastName").value = "Coupe Chêne";
    card(el).renderRoot.querySelector("form")!.requestSubmit();
    await flush(el);

    await waitFor(el, () => card(el).status === "Modifications enregistrées.");
    expect(await db.horses.get(HORSE_ID)).toMatchObject({
      firstName: "Lady",
      lastName: "Coupe Chêne",
    });
  });

  const cover = (el: CustomizeView) =>
    card(el).renderRoot.querySelector<HTMLLabelElement>(".cover")!;
  const coverImage = (el: CustomizeView) =>
    cover(el).querySelector<HTMLImageElement>(".cover__image");

  /** A real image, twice as wide as the stored cover's shorter edge allows. */
  const pickPhoto = async (el: CustomizeView) => {
    const canvas = new OffscreenCanvas(4096, 3072);
    canvas.getContext("2d")!.fillRect(0, 0, 4096, 3072);
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([await canvas.convertToBlob()], "photo.png", {
        type: "image/png",
      }),
    );
    const input = cover(el).querySelector("input")!;
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settled(card(el));
  };

  it("offers Ajouter un fichier while there is no photo, and shows the pick before it is saved", async () => {
    const el = await mount("cheval");
    await waitFor(el, () => card(el)?.horse != null);

    expect(cover(el).textContent).toContain("Ajouter un fichier");
    expect(coverImage(el)).toBeNull();

    await pickPhoto(el);

    expect(coverImage(el)?.src).toMatch(/^blob:/);
    expect(await metaRepo.getHorseCover()).toBeUndefined();
  });

  // Saving writes the photo's bytes to IndexedDB — see `indexedDbStoresBlobs`.
  it.skipIf(!BLOBS)(
    "saves the picked photo with the card, resized, and shows the saved one",
    async () => {
      const el = await mount("cheval");
      await waitFor(el, () => card(el)?.horse != null);
      await pickPhoto(el);
      const preview = coverImage(el)!.src;

      card(el).renderRoot.querySelector("form")!.requestSubmit();
      // On the clock rather than `waitFor`'s few ticks: resizing a
      // twelve-megapixel photo outlasts them.
      await vi.waitFor(
        () => expect(card(el).status).toBe("Modifications enregistrées."),
        { timeout: 5000 },
      );

      const saved = await metaRepo.getHorseCover();
      expect(saved?.horseId).toBe(HORSE_ID);
      expect(saved?.blob.type).toBe("image/jpeg");
      const stored = await createImageBitmap(saved!.blob);
      expect([stored.width, stored.height]).toEqual([2048, 1536]);

      await waitFor(el, () => coverImage(el)?.src !== preview);
      expect(coverImage(el)?.src).toMatch(/^blob:/);
      expect(cover(el).querySelector("input")!.files).toHaveLength(0);
    },
  );

  it("writes no photo when the card is saved without a pick", async () => {
    const el = await mount("cheval");
    await waitFor(el, () => card(el)?.horse != null);

    control<HTMLInputElement>(el, "horse-coat").value = "Bai cerise";
    card(el).renderRoot.querySelector("form")!.requestSubmit();
    await waitFor(el, () => card(el).status === "Modifications enregistrées.");

    expect(await metaRepo.getHorseCover()).toBeUndefined();
  });
});

describe("customize-view › categories", () => {
  const switches = (el: CustomizeView) => [
    ...(el
      .querySelector<CustomizeCategories>("customize-categories")
      ?.renderRoot.querySelectorAll<AppSwitch>("app-switch") ?? []),
  ];

  it("lists every category, children included, and switching one off writes it", async () => {
    const el = await mount("categories");
    await waitFor(el, () => switches(el).length === 14);

    // Flat: a child sits in the list like any other row.
    const labels = switches(el).map((one) => one.label);
    expect(labels).toContain("Soins");
    expect(labels).toContain("Massage");
    expect(switches(el).every((one) => one.checked)).toBe(true);

    const veto = switches(el).find((one) => one.label === "Vétérinaire")!;
    veto.renderRoot.querySelector<HTMLInputElement>("input")!.click();

    await waitFor(
      el,
      () =>
        switches(el).find((one) => one.label === "Vétérinaire")?.checked ===
        false,
    );
    expect(
      (await db.categories.where("key").equals("veto").first())?.enabled,
    ).toBe(false);
  });
});

describe("customize-view › categories — the trash", () => {
  const categories = (el: CustomizeView) =>
    el.querySelector<CustomizeCategories>("customize-categories")!;
  const labels = (el: CustomizeView) =>
    [
      ...(categories(el)?.renderRoot.querySelectorAll<AppSwitch>(
        "app-switch",
      ) ?? []),
    ].map((one) => one.label);
  const trash = async (el: CustomizeView, label: string) => {
    categories(el)
      .renderRoot.querySelector<HTMLButtonElement>(
        `button[aria-label="Supprimer « ${label} »"]`,
      )!
      .click();
    // The dialog opens once the posts filed under it are counted.
    await waitFor(el, () => el.querySelector("app-modal[open]") !== null);
    return el.querySelector<AppModal>("app-modal[open]")!;
  };
  const rowOf = (key: string) => db.categories.where("key").equals(key).first();

  it("deletes a category no post is filed under, once confirmed", async () => {
    const el = await mount("categories");
    await waitFor(el, () => labels(el).length === 14);

    const dialog = await trash(el, "Massage");
    expect(dialog.heading).toBe("Supprimer la catégorie ?");
    dialogButton(el, "Supprimer").click();
    await flush(el);

    await waitFor(el, () => !labels(el).includes("Massage"));
    expect((await rowOf("massage"))?.deletedAt).not.toBeNull();
  });

  it("offers to switch off, not delete, a category posts are filed under", async () => {
    await db.posts.add(makePost({ categoryKey: "veto" }));
    const el = await mount("categories");
    await waitFor(el, () => labels(el).length === 14);

    const dialog = await trash(el, "Vétérinaire");
    expect(dialog.heading).toBe("Impossible de supprimer la catégorie");
    expect(dialog.description).toBe(
      "1 évènement est rangé dans « Vétérinaire ».",
    );
    dialogButton(el, "Désactiver").click();
    await flush(el);

    const veto = await rowOf("veto");
    expect(veto).toMatchObject({ enabled: false, deletedAt: null });
  });

  it("only tells, with one button, when that category is already off", async () => {
    await db.posts.add(makePost({ categoryKey: "veto" }));
    const el = await mount("categories");
    await waitFor(el, () => labels(el).length === 14);
    await categoriesRepo.setEnabled((await rowOf("veto"))!.id, false);
    await waitFor(
      el,
      () =>
        [
          ...categories(el).renderRoot.querySelectorAll<AppSwitch>(
            "app-switch",
          ),
        ].find((one) => one.label === "Vétérinaire")?.checked === false,
    );

    await trash(el, "Vétérinaire");
    const buttons = [
      ...el.querySelectorAll<HTMLButtonElement>(
        "app-modal[open] .confirm-dialog__button",
      ),
    ].map((button) => button.textContent?.trim());
    expect(buttons).toEqual(["Fermer"]);

    dialogButton(el, "Fermer").click();
    await flush(el);
    expect(el.querySelector("app-modal[open]")).toBeNull();
    expect((await rowOf("veto"))?.deletedAt).toBeNull();
  });
});

describe("customize-view — a write that fails", () => {
  const switches = (el: CustomizeView) => [
    ...(el
      .querySelector<CustomizeCategories>("customize-categories")
      ?.renderRoot.querySelectorAll<AppSwitch>("app-switch") ?? []),
  ];

  it("says so, and puts the category switch back where the database has it", async () => {
    const el = await mount("categories");
    await waitFor(el, () => switches(el).length === 14);
    const put = vi
      .spyOn(db.categories, "put")
      .mockRejectedValue(new DOMException("plein", "QuotaExceededError"));

    const veto = () => switches(el).find((one) => one.label === "Vétérinaire")!;
    veto().renderRoot.querySelector<HTMLInputElement>("input")!.click();

    await waitFor(
      el,
      () =>
        el
          .querySelector(".customize-view__error")
          ?.textContent?.includes("stockage") ?? false,
    );
    await waitFor(el, () => veto().checked);
    put.mockRestore();
  });
});

describe("customize-view — the saved message", () => {
  it("lands in a status region that was already there", async () => {
    const el = await mount("cheval");
    const card = () => el.querySelector<CustomizeHorse>("customize-horse")!;
    await waitFor(el, () => card()?.horse !== null);
    const region = card().renderRoot.querySelector('[role="status"]');
    expect(region).not.toBeNull();

    card().renderRoot.querySelector("form")!.requestSubmit();
    await waitFor(
      el,
      () =>
        region?.textContent?.includes("Modifications enregistrées") ?? false,
    );

    expect(card().renderRoot.querySelector('[role="status"]')).toBe(region);
  });
});

describe("customize-view — coming back to a tab", () => {
  it("does not show the last visit's saved message again", async () => {
    const el = await mount("cheval");
    const card = () => el.querySelector<CustomizeHorse>("customize-horse")!;
    await waitFor(el, () => card()?.horse !== null);
    card().renderRoot.querySelector("form")!.requestSubmit();
    await waitFor(el, () => card().status === "Modifications enregistrées.");

    el.tab = "ration";
    await settled(el);
    el.tab = "cheval";
    await settled(el);

    expect(card().status).toBe("");
  });
});
