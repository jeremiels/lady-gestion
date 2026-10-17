import { html } from "lit";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../data/db.ts";
import {
  addDays,
  categoriesRepo,
  startOfWeek,
  todayISO,
} from "../../data/index.ts";
import {
  makePost,
  makeHorse,
  resetDb,
} from "../../data/__tests__/factories.ts";
import { fixture, settled, waitFor } from "../__tests__/fixture.ts";
import "./week-strip.ts";
// The strip imports the sheet on the first tap; loading it here as well keeps
// that import to a resolved module, so a tap lands within one waitFor.
import "../activity-sheet/activity-sheet.ts";
import type { WeekStrip } from "./week-strip.ts";

/**
 * The dashboard's week, and the sheet behind it.
 *
 * These first two cases came from `HomeView.test.ts`, where the strip used to
 * live. They moved rather than being rewritten: the strip is a shadow-DOM
 * component now, so a `querySelectorAll` from the light-DOM view no longer
 * reaches the cards — which is the only thing about them that changed.
 */

const mount = () => fixture<WeekStrip>(html`<week-strip></week-strip>`);

const cardsOf = (el: WeekStrip) => [
  ...el.renderRoot.querySelectorAll("day-card"),
];
const buttonsOf = (el: WeekStrip) => [
  ...el.renderRoot.querySelectorAll<HTMLButtonElement>(".week__day"),
];
const sheetOf = (el: WeekStrip) =>
  el.renderRoot.querySelector("activity-sheet");

/** Taps a day and waits for the sheet the strip loads and mounts behind it. */
const tap = async (el: WeekStrip, index: number) => {
  buttonsOf(el)[index]!.click();
  await waitFor(el, () => sheetOf(el)?.open === true);
};

beforeEach(async () => {
  await resetDb();
  await db.horses.add(makeHorse());
});

describe("week-strip", () => {
  it("lays the week out Monday to Sunday and marks today, once", async () => {
    const el = await mount();
    await waitFor(el, () => cardsOf(el).length > 0);

    // 1 is `Date#getDay()` for Monday — the week start `weekGrid` uses.
    const monday = startOfWeek(todayISO(), 1);
    const cards = cardsOf(el);

    expect(cards).toHaveLength(7);
    expect(cards.map((card) => card.date)).toEqual(
      Array.from({ length: 7 }, (_, index) => addDays(monday, index)),
    );
    expect(cards.filter((card) => card.today).map((card) => card.date)).toEqual(
      [todayISO()],
    );
  });

  it("shows this week’s work session on its own day, and nothing else’s", async () => {
    const monday = startOfWeek(todayISO(), 1);
    const wednesday = addDays(monday, 2);

    await db.posts.bulkAdd([
      makePost({
        id: "work",
        categoryKey: "travail",
        date: wednesday,
        customFields: { activity: "trotting" },
      }),
      // Same day, not a session: the strip is about work, not the whole agenda.
      makePost({ id: "care", categoryKey: "veto", date: wednesday }),
      // Next week — outside the range the query asks for.
      makePost({
        id: "next-week",
        categoryKey: "travail",
        date: addDays(monday, 7),
        customFields: { activity: "liberte" },
      }),
    ]);

    const el = await mount();
    await waitFor(el, () => cardsOf(el).some((card) => card.activity));

    const byDate = new Map(cardsOf(el).map((card) => [card.date, card]));
    expect(byDate.get(wednesday)?.activity).toBe("trotting");
    expect([...byDate.values()].filter((card) => card.activity)).toHaveLength(
      1,
    );
  });

  it("shows “Cours” and “Concours” on their days, and nothing else’s", async () => {
    const monday = startOfWeek(todayISO(), 1);
    const wednesday = addDays(monday, 2);
    const saturday = addDays(monday, 5);

    await db.posts.bulkAdd([
      makePost({ id: "lesson", categoryKey: "cours", date: wednesday }),
      makePost({ id: "show", categoryKey: "concours", date: saturday }),
      // A cancelled lesson did not happen — must not light up its day.
      makePost({
        id: "cancelled-lesson",
        categoryKey: "cours",
        date: addDays(monday, 4),
        status: "cancelled",
      }),
    ]);

    const el = await mount();
    await waitFor(
      el,
      () => cardsOf(el).filter((card) => card.category).length === 2,
    );

    const byDate = new Map(cardsOf(el).map((card) => [card.date, card]));
    expect(byDate.get(wednesday)?.category).toBe("Cours");
    expect(byDate.get(saturday)?.category).toBe("Concours");
    expect(
      buttonsOf(el)
        .find((button) =>
          button.getAttribute("aria-label")?.endsWith("Concours"),
        )
        ?.getAttribute("aria-label"),
    ).toMatch(/^Activité du .+ : Concours$/);
  });

  it("leaves out a category switched off the strip", async () => {
    const wednesday = addDays(startOfWeek(todayISO(), 1), 2);
    await categoriesRepo.update("event-type-cours", { inWeekStrip: false });
    await db.posts.bulkAdd([
      makePost({ id: "lesson", categoryKey: "cours", date: wednesday }),
      makePost({
        id: "work",
        categoryKey: "travail",
        date: wednesday,
        customFields: { activity: "trotting" },
      }),
    ]);

    const el = await mount();
    await waitFor(el, () => cardsOf(el).some((card) => card.activity));

    // The work session under it shows instead.
    const card = cardsOf(el).find((one) => one.date === wednesday);
    expect(card?.category).toBeNull();
    expect(card?.activity).toBe("trotting");
  });

  it("shows a user’s own activity by the label it stores", async () => {
    const wednesday = addDays(startOfWeek(todayISO(), 1), 2);
    await db.posts.add(
      makePost({
        id: "work",
        categoryKey: "travail",
        date: wednesday,
        customFields: { activity: "Carrière" },
      }),
    );

    const el = await mount();
    await waitFor(el, () => cardsOf(el).some((card) => card.activity));

    expect(cardsOf(el).find((card) => card.date === wednesday)?.activity).toBe(
      "Carrière",
    );
  });

  it("does not mount the sheet before a day is tapped", async () => {
    const el = await mount();
    await waitFor(el, () => cardsOf(el).length > 0);

    expect(sheetOf(el)).toBeNull();
  });

  it("opens the sheet on the day that was tapped", async () => {
    const el = await mount();
    await waitFor(el, () => buttonsOf(el).length > 0);

    const thursday = addDays(startOfWeek(todayISO(), 1), 3);
    await tap(el, 3);

    expect(sheetOf(el)?.open).toBe(true);
    expect(sheetOf(el)?.date).toBe(thursday);
  });

  it("hands the sheet the session the tapped day is showing", async () => {
    const wednesday = addDays(startOfWeek(todayISO(), 1), 2);
    await db.posts.add(
      makePost({
        id: "work",
        categoryKey: "travail",
        date: wednesday,
        customFields: { activity: "trotting" },
      }),
    );

    const el = await mount();
    await waitFor(el, () => cardsOf(el).some((card) => card.activity));

    await tap(el, 2);

    // The row itself, not a second lookup — the sheet edits what the strip drew.
    expect(sheetOf(el)?.existing?.id).toBe("work");
  });

  it("hands over no session for a day with none", async () => {
    const el = await mount();
    await waitFor(el, () => buttonsOf(el).length > 0);

    await tap(el, 0);

    expect(sheetOf(el)?.existing).toBeNull();
  });

  it("announces which day is expanded, and only that one", async () => {
    const el = await mount();
    await waitFor(el, () => buttonsOf(el).length > 0);

    expect(
      buttonsOf(el).every(
        (button) => button.getAttribute("aria-expanded") === "false",
      ),
    ).toBe(true);

    await tap(el, 3);

    expect(
      buttonsOf(el).map(
        (button) => button.getAttribute("aria-expanded") === "true",
      ),
    ).toEqual([false, false, false, true, false, false, false]);
  });

  it("keeps the sheet mounted after it closes, so it can animate out", async () => {
    const el = await mount();
    await waitFor(el, () => buttonsOf(el).length > 0);

    await tap(el, 3);

    sheetOf(el)!.dispatchEvent(
      new CustomEvent("sheet-close", { bubbles: true, composed: true }),
    );
    await settled(el);

    // Still there, and no longer open — removing it on close would cut the exit
    // animation off at the first frame.
    expect(sheetOf(el)).not.toBeNull();
    expect(sheetOf(el)?.open).toBe(false);
  });
});

describe("week-strip — what a screen reader hears", () => {
  it("names each day with its activity, and today as today", async () => {
    const today = todayISO();
    await db.posts.add(
      makePost({
        id: "work",
        categoryKey: "travail",
        date: today,
        customFields: { activity: "trotting" },
      }),
    );

    const el = await mount();
    await waitFor(el, () => cardsOf(el).some((card) => card.activity));

    const button = buttonsOf(el).find(
      (one) => one.getAttribute("aria-current") === "date",
    )!;
    expect(button.getAttribute("aria-label")).toMatch(
      /, aujourd’hui : Trotting$/,
    );
    expect(
      buttonsOf(el).filter((one) => one.hasAttribute("aria-current")),
    ).toHaveLength(1);
  });
});
