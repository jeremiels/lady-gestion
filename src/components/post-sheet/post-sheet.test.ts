import { html } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "../../commons/features.ts";
import { db } from "../../data/db.ts";
import {
  BUILT_IN_CATEGORY_ROWS,
  HORSE_ID,
  makeDocument,
  makePost,
  makeCategory,
  makeHorse,
  resetDb,
} from "../../data/__tests__/factories.ts";
import * as activitiesRepo from "../../data/repositories/activities.repo.ts";
import { indexedDbStoresBlobs } from "../__tests__/blob-storage.ts";
import { fixture, settled, waitFor } from "../__tests__/fixture.ts";
import type { AppCombobox } from "../app-combobox/app-combobox.ts";
import type { AppInput } from "../app-input/app-input.ts";
import type { AppSelect } from "../app-select/app-select.ts";
import type { AppUnitSelect } from "../app-unit-select/app-unit-select.ts";
import type { AppCheckbox } from "../app-checkbox/app-checkbox.ts";
import type { Post } from "../../data/types.ts";
import { enablePush } from "../../pwa/push.ts";
import "./post-sheet.ts";
import type { PostSheet } from "./post-sheet.ts";

// Stands in for the browser's permission prompt and push subscription, which
// a test cannot answer. Only ticking "Créer une notification" reaches it.
vi.mock("../../pwa/push.ts", () => ({ enablePush: vi.fn() }));

/**
 * The submit path, and specifically what a *failed* submit shows.
 *
 * This form is `novalidate` — it has to be, the reader in `data/forms.ts` owns
 * the rules — so nothing the platform does will reveal anything. For a while
 * nothing else did either: `readForm` produced every message, each reached its
 * field as `error`, and not one was displayed, because a field only shows a
 * message once it is `touched` and only a blur or a native `invalid` event set
 * that. Pressing "Enregistrer" on an empty form appeared to do nothing at all.
 *
 * That failure was invisible to the rest of the suite: `form-control.test.ts`
 * covers a field told it is invalid, and every field here *was* told. What was
 * missing was anyone asking whether the user could see it.
 */

/** Mounts the sheet and waits for its horse — `#onSubmit` bails out without one. */
const openSheet = async () => {
  const el = await fixture<PostSheet>(html`<post-sheet open></post-sheet>`);

  // The horse arrives through a `LiveQuery`, which settles a tick or two after
  // mount. The submit button is disabled until it does, so that is the signal
  // to wait on rather than reaching into the controller.
  const button = () => el.renderRoot.querySelector('button[type="submit"]')!;
  for (let i = 0; i < 20 && button().hasAttribute("disabled"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settled(el);
  }
  expect(button().hasAttribute("disabled"), "the horse never loaded").toBe(
    false,
  );

  return el;
};

const submit = async (el: PostSheet) => {
  const form = el.renderRoot.querySelector("form")!;
  form.requestSubmit();
  await settled(el);
  // `#onSubmit` is async and the reveal awaits another update after it.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settled(el);
  return form;
};

const fieldNamed = <T extends Element>(form: HTMLFormElement, name: string) =>
  form.querySelector<T>(`[name="${name}"]`)!;

/** Picks a value the way a user does, so the sheet's own state follows. */
const pick = async (el: PostSheet, name: string, value: string) => {
  const field = fieldNamed<AppSelect>(
    el.renderRoot.querySelector("form")!,
    name,
  );
  const select = field.renderRoot.querySelector("select")!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await settled(el);
};

const fill = async (el: PostSheet, name: string, value: string) => {
  const field = fieldNamed<AppInput>(
    el.renderRoot.querySelector("form")!,
    name,
  );
  const input = field.renderRoot.querySelector("input")!;
  input.value = value;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true }),
  );
  await settled(field);
};

/**
 * Types a suggestion's label into the Nom combobox and leaves the field, the
 * way a user picks one without reaching for the mouse. Blurring is what
 * resolves the typed label back to the option's stored value — see
 * `AppCombobox#commit` — so a built-in's French label ends up submitting its
 * key, exactly as clicking the suggestion would.
 */
const pickActivity = async (el: PostSheet, label: string) => {
  const field = fieldNamed<AppCombobox>(
    el.renderRoot.querySelector("form")!,
    "activity",
  );
  const input = field.renderRoot.querySelector("input")!;
  input.value = label;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true }),
  );
  await settled(field);
  input.dispatchEvent(new Event("blur"));
  await settled(field);
};

/**
 * The saved row, once the repository write has landed — `fixture`'s `waitFor`
 * takes a synchronous predicate and this condition has to await the database.
 */
const savedPost = async () => {
  for (let i = 0; i < 20 && (await db.posts.count()) === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const [stored] = await db.posts.toArray();
  return stored;
};

/** What the user can actually read under a field, or `''` if nothing is shown. */
const errorTextOf = (
  field: AppCombobox | AppInput | AppSelect | AppUnitSelect,
) => {
  const node = field.renderRoot.querySelector('[part="error"]');
  return node?.hasAttribute("hidden") ? "" : (node?.textContent?.trim() ?? "");
};

beforeEach(async () => {
  await resetDb();
  await db.horses.add(makeHorse());
});

describe("post-sheet submit", () => {
  it("shows a message on every required field left empty", async () => {
    const el = await openSheet();

    // With no type picked the sheet draws only the type select: a type's own
    // `fields` array is the whole form, so there is no form until there is a
    // type. That one field is what an empty submit can fault.
    let form = await submit(el);
    expect(errorTextOf(fieldNamed<AppSelect>(form, "type"))).not.toBe("");

    // Once a type is chosen, its required rows fault the same way. `date` is
    // prefilled with today, so it parses; `title` is the one left empty.
    await pick(el, "type", "veto");
    form = await submit(el);
    expect(
      errorTextOf(fieldNamed<AppInput>(form, "title")),
      "title should show its message",
    ).not.toBe("");
  });

  it("moves focus to the first field at fault", async () => {
    const el = await openSheet();
    const form = await submit(el);

    // `activeElement` is per-tree — at document level it reports the outermost
    // host — so the sheet's own root is where the focused field shows up.
    expect(el.shadowRoot!.activeElement).toBe(fieldNamed(form, "type"));
  });

  it("shows an error native validity could never have produced", async () => {
    const el = await openSheet();
    let form = el.renderRoot.querySelector("form")!;

    // Pick a type the way a user does, so the sheet's variant state follows.
    const type = fieldNamed<AppSelect>(form, "type");
    const select = type.renderRoot.querySelector("select")!;
    select.value = "veto";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settled(el);

    const title = fieldNamed<AppInput>(
      el.renderRoot.querySelector("form")!,
      "title",
    );
    const input = title.renderRoot.querySelector("input")!;
    input.value = "x".repeat(121);
    input.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true }),
    );
    await settled(title);

    // The point of the case: `text({ maxLength: 120 })` is a rule only
    // `forms.ts` knows. The input carries no `maxlength` attribute, so the
    // browser considers this field perfectly valid and would have fired no
    // `invalid` event for anything to hang a reveal on.
    expect(input.validity.valid).toBe(true);

    form = await submit(el);
    expect(errorTextOf(fieldNamed<AppInput>(form, "title"))).toContain("120");
  });

  it("focuses the first field at fault in document order, not schema order", async () => {
    const el = await openSheet();
    let form = el.renderRoot.querySelector("form")!;

    // The care variant renders `counterparty` between `date` and `amountCents`,
    // but the submit schema declares `amountCents` first — so schema order and
    // document order disagree here, which is exactly the case that matters.
    const type = fieldNamed<AppSelect>(form, "type");
    const select = type.renderRoot.querySelector("select")!;
    select.value = "veto";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settled(el);

    form = el.renderRoot.querySelector("form")!;
    const title = fieldNamed<AppInput>(form, "title");
    const titleInput = title.renderRoot.querySelector("input")!;
    titleInput.value = "Vaccin";
    titleInput.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true }),
    );
    await settled(title);

    // Both of these fail `readForm`: `counterparty` on length, `amountCents` on
    // shape — so both end up in `errors`, and only their position on screen
    // should decide which one gets focus.
    const counterparty = fieldNamed<AppInput>(form, "counterparty");
    const counterpartyInput = counterparty.renderRoot.querySelector("input")!;
    counterpartyInput.value = "x".repeat(121);
    counterpartyInput.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true }),
    );
    await settled(counterparty);

    const amount = fieldNamed<AppInput>(form, "amountCents");
    const amountInput = amount.renderRoot.querySelector("input")!;
    amountInput.value = "abc";
    amountInput.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true }),
    );
    await settled(amount);

    form = await submit(el);

    expect(el.shadowRoot!.activeElement).toBe(fieldNamed(form, "counterparty"));
  });

  it("keeps the sheet-level alert region mounted before it has anything to say", async () => {
    const el = await openSheet();

    // A live region has to be in the accessibility tree before its contents
    // change, so this one is never conditional and never hidden — only what is
    // inside it changes. Rendering it into existence alongside its message is
    // the shape screen readers announce as nothing.
    const region = el.renderRoot.querySelector(".post-form__error-region")!;
    expect(region).not.toBeNull();
    expect(region.getAttribute("role")).toBe("alert");
    expect(region.hasAttribute("hidden")).toBe(false);
    expect(region.textContent?.trim()).toBe("");
  });
});

/**
 * The `work` layout — the one whose Nom field is a combobox over the
 * activity rather than free text, whose Budget field is dropped entirely, and
 * whose activity (and the title derived from it) has to be dropped again on
 * the way out when the user changes their mind about the type.
 */
describe("post-sheet — the travail layout", () => {
  it("shows the Nom combobox and hides Nom’s text field and Budget for Travail", async () => {
    const el = await openSheet();
    await pick(el, "type", "travail");

    const form = el.renderRoot.querySelector("form")!;
    const activity = fieldNamed<AppCombobox>(form, "activity");
    expect(activity).not.toBeNull();
    expect(activity.label).toBe("Nom");
    expect(form.querySelector('[name="title"]')).toBeNull();
    expect(form.querySelector('[name="amountCents"]')).toBeNull();
    expect(form.querySelector('[name="counterparty"]')).toBeNull();
    expect(form.querySelector('[name="followUp"]')).toBeNull();

    // And it leaves with the layout: a care event has its own Nom field and a
    // Budget again, and no more activity to record.
    await pick(el, "type", "veto");
    const restored = el.renderRoot.querySelector("form")!;
    expect(restored.querySelector('[name="activity"]')).toBeNull();
    expect(restored.querySelector('[name="title"]')).not.toBeNull();
    expect(restored.querySelector('[name="amountCents"]')).not.toBeNull();
  });

  it("refuses to save a Travail with no name picked", async () => {
    const el = await openSheet();
    await pick(el, "type", "travail");

    const form = await submit(el);

    // The message comes from `forms.ts`, not from a copy in the sheet — the
    // parser is simply the required overload on this layout.
    expect(errorTextOf(fieldNamed<AppCombobox>(form, "activity"))).not.toBe("");
    expect(await db.posts.count()).toBe(0);
  });

  it("stores the activity key and derives the record’s Nom from its label", async () => {
    const el = await openSheet();
    await pick(el, "type", "travail");
    await pickActivity(el, "Longe");

    await submit(el);

    expect(await savedPost()).toMatchObject({
      categoryKey: "travail",
      customFields: { activity: "longe" },
      title: "Longe",
    });
  });

  it("adds nothing to the catalogue when a built-in is picked", async () => {
    const el = await openSheet();
    await pick(el, "type", "travail");
    await pickActivity(el, "Balade à pied");

    await submit(el);

    expect(await savedPost()).toMatchObject({
      customFields: { activity: "baladeApied" },
    });
    expect(await activitiesRepo.listByHorse(HORSE_ID)).toEqual([]);
  });

  it("keeps the Nom suggestions to the built-ins, not the horse’s custom catalogue", async () => {
    await activitiesRepo.add({ horseId: HORSE_ID, label: "Voltige" });

    const el = await openSheet();
    await pick(el, "type", "travail");

    // The horse's own catalogue is a second, independent `LiveQuery` —
    // `openSheet` only waits for the horse itself, so give it a chance to
    // settle before asserting on its absence from the suggestion list;
    // otherwise this would pass even if the filtering below regressed.
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await settled(el);
    }

    const combobox = fieldNamed<AppCombobox>(
      el.renderRoot.querySelector("form")!,
      "activity",
    );
    expect(combobox.options.map((option) => option.label)).toEqual([
      "Balade",
      "Balade à pied",
      "Carrière",
      "Liberté",
      "Longe",
      "Plat",
      "Repos",
      "TAP",
      "Trotting",
    ]);
  });

  it("drops the activity and its derived title when the type is changed away from Travail", async () => {
    const el = await openSheet();
    await pick(el, "type", "travail");
    await pickActivity(el, "Longe");

    // Changing the type takes the field off screen, but a value the layout no
    // longer shows must not reach the record either — and it brings back the
    // Nom text field, which a create now has to fill in from scratch.
    await pick(el, "type", "cours");
    await fill(el, "title", "Séance du matin");

    await submit(el);

    const saved = await savedPost();
    expect(saved).toMatchObject({ categoryKey: "cours" });
    // `cours` has no `workActivity` field at all, so the key is absent rather
    // than present-and-null — `veto` (with a field but nothing entered) would
    // be the `null` case instead.
    expect(saved?.customFields.activity).toBeUndefined();
  });
});

/**
 * `alimentation`'s quantity field — a decimal amount next to `app-unit-select`
 * (mL/kg/L), required together even though neither is required on its own at
 * the schema level (see `quantityPairErrors` in `data/posts.ts`).
 */
describe("post-sheet — the alimentation quantity field", () => {
  const pickUnit = async (el: PostSheet, value: string) => {
    const field = fieldNamed<AppUnitSelect>(
      el.renderRoot.querySelector("form")!,
      "quantity-unit",
    );
    const radios = [
      ...field.renderRoot.querySelectorAll<HTMLInputElement>(".option__input"),
    ];
    radios.find((input) => input.value === value)!.click();
    await settled(el);
  };

  it("shows the quantity row only for Alimentation", async () => {
    const el = await openSheet();
    await pick(el, "type", "veto");
    let form = el.renderRoot.querySelector("form")!;
    expect(form.querySelector('[name="quantity"]')).toBeNull();
    expect(form.querySelector('[name="quantity-unit"]')).toBeNull();

    await pick(el, "type", "alimentation");
    form = el.renderRoot.querySelector("form")!;
    expect(form.querySelector('[name="quantity"]')).not.toBeNull();
    expect(form.querySelector('[name="quantity-unit"]')).not.toBeNull();
  });

  it("refuses a quantity typed with no unit picked", async () => {
    const el = await openSheet();
    await pick(el, "type", "alimentation");
    await fill(el, "title", "Foin");
    await fill(el, "quantity", "40");

    const form = await submit(el);

    expect(
      errorTextOf(fieldNamed<AppUnitSelect>(form, "quantity-unit")),
    ).not.toBe("");
    expect(await db.posts.count()).toBe(0);
  });

  it("refuses a unit picked with no quantity typed", async () => {
    const el = await openSheet();
    await pick(el, "type", "alimentation");
    await fill(el, "title", "Foin");
    await pickUnit(el, "mL");

    const form = await submit(el);

    expect(errorTextOf(fieldNamed<AppInput>(form, "quantity"))).not.toBe("");
    expect(await db.posts.count()).toBe(0);
  });

  it("saves the amount and unit concatenated when both are filled in", async () => {
    const el = await openSheet();
    await pick(el, "type", "alimentation");
    await fill(el, "title", "Foin");
    await fill(el, "quantity", "40");
    await pickUnit(el, "mL");

    await submit(el);

    expect((await savedPost())?.customFields.quantity).toBe("40 mL");
  });

  it("is not required on its own — Alimentation saves fine with neither filled in", async () => {
    const el = await openSheet();
    await pick(el, "type", "alimentation");
    await fill(el, "title", "Foin");

    await submit(el);

    expect((await savedPost())?.customFields.quantity).toBeNull();
  });

  it("prefills the amount and the unit when editing a record that has one", async () => {
    const event = makePost({
      categoryKey: "alimentation",
      customFields: { quantity: "1,5 L" },
    });
    const el = await fixture<PostSheet>(
      html`<post-sheet open .post=${event}></post-sheet>`,
    );
    // The type catalogue is its own `LiveQuery`, settling on its own tick —
    // unlike `openSheet`'s wait for the horse, there is no submit button
    // disabled state to poll here, so wait on the field this test is about.
    await waitFor(
      el,
      () => el.renderRoot.querySelector('[name="quantity"]') !== null,
    );

    const form = el.renderRoot.querySelector("form")!;
    const amountInput = fieldNamed<AppInput>(
      form,
      "quantity",
    ).renderRoot.querySelector("input")!;
    expect(amountInput.value).toBe("1.5");
    expect(fieldNamed<AppUnitSelect>(form, "quantity-unit").value).toBe("L");
  });
});

describe("a field's defaultValue", () => {
  /**
   * A type with one `defaultValue` on each of a `text` and a `money` field —
   * the two read sites that don't funnel through `#stored` and needed their
   * own fallback (`#storedAmount`; the `units` split doesn't apply here).
   */
  const withDefaultedType = () =>
    db.categories.add(
      makeCategory({
        id: "event-type-defaulted",
        key: "defaulted",
        label: "Testé",
        fields: [
          {
            id: "note",
            control: "text",
            label: "Note",
            required: false,
            defaultValue: "Pré-rempli",
          },
          {
            id: "amountCents",
            control: "money",
            label: "Budget",
            required: false,
            suffix: "€",
            defaultValue: 1234,
          },
        ],
      }),
    );

  it("opens a new event's fields prefilled with their defaultValue", async () => {
    await withDefaultedType();
    const el = await openSheet();
    await pick(el, "type", "defaulted");

    const form = el.renderRoot.querySelector("form")!;
    expect(
      fieldNamed<AppInput>(form, "note").renderRoot.querySelector("input")!
        .value,
    ).toBe("Pré-rempli");
    expect(
      fieldNamed<AppInput>(form, "amountCents").renderRoot.querySelector(
        "input",
      )!.value,
    ).toBe("12.34");
  });

  it("never overrides an existing event's own value, including a blank one", async () => {
    await withDefaultedType();
    const event = makePost({
      categoryKey: "defaulted",
      customFields: { note: "", amountCents: null },
    });
    const el = await fixture<PostSheet>(
      html`<post-sheet open .post=${event}></post-sheet>`,
    );
    await waitFor(
      el,
      () => el.renderRoot.querySelector('[name="note"]') !== null,
    );

    const form = el.renderRoot.querySelector("form")!;
    expect(
      fieldNamed<AppInput>(form, "note").renderRoot.querySelector("input")!
        .value,
    ).toBe("");
    expect(
      fieldNamed<AppInput>(form, "amountCents").renderRoot.querySelector(
        "input",
      )!.value,
    ).toBe("");
  });
});

describe("the type picker", () => {
  /**
   * Files one built-in type under another, the way the form builder saves it.
   *
   * Pick a leaf that the shipped catalogue leaves alone. Nesting `veto` or
   * `alimentation`, which have children of their own, builds a
   * three-deep chain `canBeParentOf` refuses and `#typeOptions`, which
   * looks one hop down, cannot draw.
   */
  const nest = async (childKey: string, parentKey: string) => {
    const child = BUILT_IN_CATEGORY_ROWS.find((t) => t.key === childKey)!;
    const parent = BUILT_IN_CATEGORY_ROWS.find((t) => t.key === parentKey)!;
    await db.categories.put({ ...child, parentId: parent.id, theme: null });
  };

  const typeSelect = (el: PostSheet) =>
    el.renderRoot.querySelector<AppSelect>('app-select[name="type"]')!;

  const waitForOptions = async (el: PostSheet) =>
    waitFor(el, () => typeSelect(el).options.length > 0);

  it("groups the shipped catalogue's nested types under their parent", async () => {
    const el = await openSheet();
    await waitForOptions(el);

    const options = typeSelect(el).options;
    // Still one option per type: nesting moves a parent into a heading of its
    // own rather than adding an entry for it.
    expect(options).toHaveLength(14);
    expect(
      options
        .filter((option) => option.group !== undefined)
        .map((option) => [option.group, option.value]),
    ).toEqual([
      ["Alimentation", "alimentation"],
      ["Alimentation", "cures"],
      ["Soins", "soins"],
      ["Soins", "massage"],
      ["Soins", "osteo"],
      ["Vétérinaire", "veto"],
      ["Vétérinaire", "traitement"],
    ]);
  });

  it("puts a group's children under their parent's heading", async () => {
    await nest("marechal", "soins");
    await nest("dentiste", "soins");

    const el = await openSheet();
    await waitForOptions(el);

    const grouped = typeSelect(el)
      .options.filter((option) => option.group === "Soins")
      .map((option) => option.value);
    // The parent first, because a parent is a selectable type in its own
    // right — an event can be filed under Soins without picking which kind.
    // Its children follow alphabetically, the order the picker uses
    // throughout — the two this test adds alongside the two the catalogue
    // already ships under Soins (`massage`, `osteo`).
    expect(grouped).toEqual([
      "soins",
      "dentiste",
      "marechal",
      "massage",
      "osteo",
    ]);
  });

  it("draws each group as a native optgroup", async () => {
    await nest("marechal", "soins");

    const el = await openSheet();
    await waitForOptions(el);
    await settled(typeSelect(el));

    const groups = [...typeSelect(el).renderRoot.querySelectorAll("optgroup")];
    // The three the catalogue ships with, in the roots' own alphabetical
    // order — `marechal` joins `Soins`, an existing group, rather than
    // creating a new one.
    expect(groups.map((group) => group.label)).toEqual([
      "Alimentation",
      "Soins",
      "Vétérinaire",
    ]);
    // `soins` itself, plus its two shipped children (`massage`, `osteo`) and
    // the one this test added (`marechal`).
    expect(
      groups.find((group) => group.label === "Soins")?.children,
    ).toHaveLength(4);
  });

  it("keeps every type selectable, children included", async () => {
    const el = await openSheet();
    await waitForOptions(el);

    expect(typeSelect(el).options.map((option) => option.value)).toContain(
      "cures",
    );
  });
});

describe("post-sheet — notification and its time", () => {
  beforeEach(() => {
    FEATURES.reminders = true;
  });
  afterEach(() => {
    FEATURES.reminders = false;
  });

  const tickReminder = async (el: PostSheet) => {
    const box = fieldNamed<AppCheckbox>(
      el.renderRoot.querySelector("form")!,
      "reminder",
    );
    box.renderRoot.querySelector("input")!.click();
    await settled(el);
    // `#enableReminder` awaits the subscription before it can untick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settled(el);
    return box;
  };

  it("asks a cure for a time only inside a ticked notification, and saves it", async () => {
    vi.mocked(enablePush).mockResolvedValue(null);
    const el = await openSheet();
    await pick(el, "type", "cures");
    await fill(el, "title", "Magnésium");
    const form = el.renderRoot.querySelector("form")!;
    expect(form.querySelector('[name="time"]')).toBeNull();

    await tickReminder(el);
    expect(fieldNamed<AppInput>(form, "time").label).toBe("Heure");
    await fill(el, "time", "08:30");

    await submit(el);

    expect(await savedPost()).toMatchObject({
      time: "08:30",
      customFields: { reminder: "10min" },
    });
  });

  it("reveals the delay once push is on, and wants a time to count from", async () => {
    vi.mocked(enablePush).mockResolvedValue(null);
    const el = await openSheet();
    await pick(el, "type", "traitement");
    await fill(el, "title", "Vermifuge");
    await tickReminder(el);

    const form = await submit(el);

    expect(form.querySelector('[name="reminder-offset"]')).not.toBeNull();
    expect(errorTextOf(fieldNamed<AppInput>(form, "time"))).toBe(
      "Indiquez une heure pour la notification.",
    );
    expect(await db.posts.count()).toBe(0);
  });

  it("stores the delay picked", async () => {
    vi.mocked(enablePush).mockResolvedValue(null);
    const el = await openSheet();
    await pick(el, "type", "cures");
    await fill(el, "title", "Magnésium");
    await tickReminder(el);
    await fill(el, "time", "08:30");
    await pick(el, "reminder-offset", "24h");

    await submit(el);

    expect((await savedPost())?.customFields.reminder).toBe("24h");
  });

  it("unticks itself and says why when push cannot be switched on", async () => {
    vi.mocked(enablePush).mockResolvedValue("not-installed");
    const el = await openSheet();
    await pick(el, "type", "cures");

    const box = await tickReminder(el);

    const form = el.renderRoot.querySelector("form")!;
    expect(form.querySelector('[name="reminder-offset"]')).toBeNull();
    expect(box.checked).toBe(false);
    expect(
      box.renderRoot.querySelector('[part="hint"]')?.textContent?.trim(),
    ).toBe(
      "Installez l’application sur l’écran d’accueil pour recevoir des notifications.",
    );
  });
});

describe("post-sheet — reopening", () => {
  const valueOf = (el: PostSheet, name: string) =>
    fieldNamed<AppInput>(
      el.renderRoot.querySelector("form")!,
      name,
    ).renderRoot.querySelector("input")!.value;

  // Waits for the horse too: without it a submit bails out before saving.
  const mountEditing = async (post: Post) => {
    const el = await fixture<PostSheet>(
      html`<post-sheet open .post=${post}></post-sheet>`,
    );
    await waitFor(
      el,
      () =>
        el.renderRoot.querySelector('[name="date"]') !== null &&
        !el.renderRoot
          .querySelector('button[type="submit"]')!
          .hasAttribute("disabled"),
    );
    return el;
  };

  const reopen = async (el: PostSheet, post: Post) => {
    el.open = false;
    el.post = post;
    await settled(el);
    el.open = true;
    await settled(el);
    await waitFor(
      el,
      () => el.renderRoot.querySelector('[name="date"]') !== null,
    );
  };

  const saveAndFetch = async (el: PostSheet) => {
    await submit(el);
    await waitFor(el, () => !el.open);
    return (await db.posts.toArray())[0]!;
  };

  it("shows the stored value of a field an earlier edit left alone", async () => {
    const v1 = makePost({ categoryKey: "veto", date: "2026-10-15" });
    await db.posts.add(v1);
    const el = await mountEditing(v1);

    await fill(el, "date", "2026-12-01");
    const v2 = await saveAndFetch(el);
    expect(v2.date).toBe("2026-12-01");

    await reopen(el, v2);
    await fill(el, "notes", "Rappel annuel");
    const v3 = await saveAndFetch(el);
    expect(v3).toMatchObject({ date: "2026-12-01", notes: "Rappel annuel" });

    await reopen(el, v3);
    expect(valueOf(el, "date")).toBe("2026-12-01");
    expect((await saveAndFetch(el)).date).toBe("2026-12-01");
  });

  it("drops an abandoned edit when the sheet is opened again", async () => {
    const post = makePost({ categoryKey: "veto", date: "2026-10-15" });
    await db.posts.add(post);
    const el = await mountEditing(post);

    await fill(el, "date", "2026-12-01");
    await reopen(el, post);

    expect(valueOf(el, "date")).toBe("2026-10-15");
  });
});

describe("post-sheet — changing type mid-entry", () => {
  it("keeps a typed note on its own field instead of sliding it into the next one", async () => {
    const el = await openSheet();
    await pick(el, "type", "pension");
    await fill(el, "notes", "Mois de septembre");

    await pick(el, "type", "achat");

    const form = el.renderRoot.querySelector("form")!;
    const input = (name: string) =>
      fieldNamed<AppInput>(form, name).renderRoot.querySelector("input")!;
    expect(input("notes").value).toBe("Mois de septembre");
    expect(input("counterparty").value).toBe("");
  });
});

describe("post-sheet — while saving", () => {
  it("writes one post when Enregistrer is pressed twice", async () => {
    const el = await openSheet();
    await pick(el, "type", "pension");
    await fill(el, "title", "Pension");

    const form = el.renderRoot.querySelector("form")!;
    form.requestSubmit();
    form.requestSubmit();
    await waitFor(el, () => !el.open);

    expect(await db.posts.count()).toBe(1);
  });

  it("closes on a saved post even when its activity cannot join the catalogue", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const add = vi
      .spyOn(db.activities, "add")
      .mockRejectedValue(new Error("plein"));
    const el = await openSheet();
    await pick(el, "type", "travail");
    await pickActivity(el, "Voltige");

    await submit(el);
    await waitFor(el, () => !el.open);

    expect(await db.posts.count()).toBe(1);
    add.mockRestore();
    quiet.mockRestore();
  });
});

describe("post-sheet — closing", () => {
  it("tells its owner once per closing", async () => {
    const el = await openSheet();
    let closes = 0;
    el.parentElement!.addEventListener("sheet-close", () => (closes += 1));

    el.renderRoot
      .querySelector("app-bottom-sheet")!
      .dispatchEvent(
        new CustomEvent("sheet-close", { bubbles: true, composed: true }),
      );
    await settled(el);

    expect(el.open).toBe(false);
    expect(closes).toBe(1);
  });
});

const BLOBS = await indexedDbStoresBlobs();

describe("post-sheet — Ajouter un fichier", () => {
  beforeEach(() => {
    FEATURES.documents = true;
  });
  afterEach(() => {
    FEATURES.documents = false;
  });

  const attachButton = (el: PostSheet) =>
    el.renderRoot.querySelector<HTMLLabelElement>(".post-form__attach");

  const chooseFiles = async (el: PostSheet, ...names: string[]) => {
    const input = attachButton(el)!.querySelector("input")!;
    const transfer = new DataTransfer();
    for (const name of names) {
      transfer.items.add(
        new File(["%PDF-1.4"], name, { type: "application/pdf" }),
      );
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settled(el);
  };

  it("ends the Cures and Traitement forms, and no other", async () => {
    const el = await openSheet();

    await pick(el, "type", "cures");
    expect(attachButton(el)?.textContent).toContain("Ajouter un fichier");
    await pick(el, "type", "traitement");
    expect(attachButton(el)).not.toBeNull();
    await pick(el, "type", "veto");
    expect(attachButton(el)).toBeNull();
  });

  // Saving writes the file's bytes to IndexedDB — see `indexedDbStoresBlobs`.
  it.skipIf(!BLOBS)(
    "lists what was picked, lets one go, and saves the rest with the post",
    async () => {
      const el = await openSheet();
      await pick(el, "type", "cures");
      await fill(el, "title", "Uvemix");

      await chooseFiles(el, "ordonnance.pdf", "erreur.pdf");
      const files = () =>
        [...el.renderRoot.querySelectorAll(".post-form__file")].map(
          (row) => row.querySelector(".post-form__file-name")!.textContent,
        );
      expect(files()).toEqual(["ordonnance.pdf", "erreur.pdf"]);

      el.renderRoot
        .querySelector<HTMLButtonElement>('[aria-label="Retirer erreur.pdf"]')!
        .click();
      await settled(el);
      expect(files()).toEqual(["ordonnance.pdf"]);

      await submit(el);

      const post = await savedPost();
      const documents = await db.documents.toArray();
      expect(documents.map((doc) => [doc.name, doc.postId])).toEqual([
        ["ordonnance.pdf", post!.id],
      ]);
    },
  );
});

describe("post-sheet — documents and reminders switched off", () => {
  it("offers neither, and an edit keeps what the post already holds", async () => {
    const stored = makePost({
      id: "cure-1",
      categoryKey: "cures",
      title: "Magnésium",
      time: "08:30",
      customFields: { reminder: "1h" },
    });
    await db.posts.add(stored);
    await db.documents.add(makeDocument({ id: "doc-1", postId: "cure-1" }));

    const el = await fixture<PostSheet>(
      html`<post-sheet open .post=${stored}></post-sheet>`,
    );
    const form = () => el.renderRoot.querySelector("form")!;
    // The horse too: without it a submit bails out before saving.
    await waitFor(
      el,
      () =>
        form().querySelector('[name="title"]') !== null &&
        !el.renderRoot
          .querySelector('button[type="submit"]')!
          .hasAttribute("disabled"),
    );
    expect(form().querySelector('[name="reminder"]')).toBeNull();
    expect(form().querySelector(".post-form__attachments")).toBeNull();

    await fill(el, "title", "Magnésium bis");
    await submit(el);
    await vi.waitFor(() => expect(el.open).toBe(false));

    expect(await db.posts.get("cure-1")).toMatchObject({
      title: "Magnésium bis",
      time: "08:30",
      customFields: { reminder: "1h" },
    });
    expect((await db.documents.get("doc-1"))?.postId).toBe("cure-1");
  });
});
