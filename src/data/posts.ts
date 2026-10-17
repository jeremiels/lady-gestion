import {
  addDays,
  addMonths,
  daysBetween,
  fromIsoDate,
  isIsoDate,
  todayISO,
  type IsoDate,
} from "./dates.ts";
import type { FieldError } from "./forms.ts";
import { foldText } from "./text.ts";
import type { PostStatus, Category, Post } from "./types.ts";

/**
 * Event rules that are neither persistence nor iCalendar.
 *
 * `repositories/posts.repo.ts` owns reading and writing rows; `icalendar.ts`
 * owns the RFC 5545 view of them. This is the small set of decisions the entry
 * forms and the views make about an event's meaning.
 */

/**
 * The status a newly entered event should carry.
 *
 * None of the three entry forms has a status control, because the date already
 * says which one is meant: you schedule a vet visit ahead of time and you log a
 * purchase after the fact. Today counts as `done` — an appointment entered on
 * the day it happened has happened.
 *
 * Only the calendar export reads `planned` and `done`. Lists judge what is
 * still to come by date and time at read time (`postsRepo.listUpcoming`),
 * because a stamp fixed at write time cannot know an appointment entered this
 * morning is for this afternoon.
 */
export const statusForDate = (
  date: IsoDate,
  on: IsoDate = todayISO(),
): PostStatus => (date > on ? "planned" : "done");

/**
 * How long until a care event should be repeated — a six-week farrier cycle, a
 * yearly vaccine booster.
 *
 * Stored as an amount plus a unit rather than a number of days, so "3 mois"
 * survives as three months instead of becoming 90 days and drifting against the
 * calendar. Structured for the same reason `RationSeason` is: the pair is only
 * ever meaningful together, so a half-set value cannot be represented.
 *
 * Recorded when "Planifier un rendez-vous" is ticked, and read by `savePost`
 * (`services/posts.service.ts`) to create that appointment at `followUpDate`.
 */
export type FollowUpUnit = "week" | "month";

export type FollowUpInterval = {
  amount: number;
  unit: FollowUpUnit;
};

/**
 * What was done in a schooling session — the entry form's Nom field on a
 * `travail` event (`#renderActivity` in `post-sheet.ts`).
 *
 * Six built-in keys, short and stable in storage with French labels on screen:
 * the same split `EventTypeKey` makes, where the wording is presentation and may
 * be reworded and the key is what a stored row means.
 *
 * The list is no longer closed. The week strip's day sheet lets the user add
 * their own, and one of those is stored as **its own label, verbatim** — not as
 * an id into the catalogue it came from. Both consequences are the point:
 *
 * - a session stays readable on its own, so deleting a row from the catalogue
 *   (`ActivityItem` in `types.ts`) retires a chip and never orphans an event;
 * - nothing joins — `day-card` and `PostDetailView` keep the shape they had
 *   when this was a closed union.
 *
 * What it gives up is what the closed list used to buy: two spellings of
 * "carrière" are now two activities. `activityChoices` below is what stops that
 * happening by accident.
 */
export type BuiltInActivity =
  | "balade"
  | "baladeApied"
  | "carriere"
  | "longe"
  | "tap"
  | "liberte"
  | "plat"
  | "trotting"
  | "repos";

/**
 * A built-in key, or a label the user typed.
 *
 * `(string & {})` rather than a bare `string`: the union keeps editor completion
 * on the built-ins, which widening to `string` would silently drop.
 */
export type WorkActivity = BuiltInActivity | (string & {});

/** In the order the sheet offers them. */
const WORK_ACTIVITY_LABELS: Record<BuiltInActivity, string> = {
  balade: "Balade",
  baladeApied: "Balade à pied",
  carriere: "Carrière",
  longe: "Longe",
  tap: "TAP",
  liberte: "Liberté",
  plat: "Plat",
  trotting: "Trotting",
  repos: "Repos",
};

/** Derived from the table above, so the list and the labels cannot drift. */
export const WORK_ACTIVITIES = Object.keys(
  WORK_ACTIVITY_LABELS,
) as BuiltInActivity[];

/**
 * A `Map` rather than indexing the `Record` above.
 *
 * That record's keys are literal, so reading it with an arbitrary
 * `WorkActivity` needs a cast — and the cast would type a miss as `string`
 * instead of `undefined`, which is the exact value the fallback below is built
 * on. The one that type-checks is the one that lies.
 */
const LABELS: ReadonlyMap<string, string> = new Map(
  Object.entries(WORK_ACTIVITY_LABELS),
);

/** A built-in key resolves to its French label; a user's activity is its own. */
export const formatWorkActivity = (activity: WorkActivity): string =>
  LABELS.get(activity) ?? activity;

/**
 * The built-ins and the given custom labels, alphabetically by their
 * displayed label — so a custom activity takes its place among the built-ins
 * rather than always trailing them, and the list stays scannable as it grows.
 *
 * Deduplicated on what each choice *reads as* rather than on what it stores, so
 * a user who types "Trotting" gets the built-in `trotting` back instead of a
 * second chip spelling the same word.
 */
export const activityChoices = (custom: string[]): WorkActivity[] => {
  const choices: WorkActivity[] = [...WORK_ACTIVITIES];
  const seen = new Set(
    choices.map((choice) => foldText(formatWorkActivity(choice))),
  );

  for (const label of custom) {
    const key = foldText(label);
    // A label that *is* a built-in key (`baladeApied`) reads as that built-in.
    if (key === "" || seen.has(key) || LABELS.has(label)) continue;
    seen.add(key);
    choices.push(label);
  }

  return choices.sort((a, b) =>
    formatWorkActivity(a).localeCompare(formatWorkActivity(b), "fr-FR"),
  );
};

/**
 * The choice a typed label already stands for, or `null` when it is a new one.
 *
 * The sheet's input and its chips must not be able to disagree: typing the name
 * of a chip already on screen has to select that chip, not write a second
 * activity that renders identically to it.
 *
 * A choice given as itself matches first: the Nom combobox submits a picked
 * built-in's key (`baladeApied`), which no label reads as.
 */
export const matchActivity = (
  label: string,
  choices: WorkActivity[],
): WorkActivity | null => {
  const exact = choices.find((choice) => choice === label);
  if (exact !== undefined) return exact;

  const key = foldText(label);
  if (key === "") return null;

  return (
    choices.find((choice) => foldText(formatWorkActivity(choice)) === key) ??
    null
  );
};

/**
 * All-day sessions before timed ones, then by start time.
 *
 * The same rule `compareOccurrences` applies in `icalendar.ts`, and stated again
 * rather than shared because that one sorts `CalendarEvent`s, which carry no
 * activity. It is needed at all because the repository returns rows in
 * `[horseId+date]` index order — by day, then by whatever IndexedDB kept — so
 * without it "the first session of the day" is not a stable answer.
 */
const compareSessions = (a: Post, b: Post): number => {
  if (a.time === null || b.time === null) {
    if (a.time !== b.time) return a.time === null ? -1 : 1;
    return 0;
  }
  return a.time.localeCompare(b.time);
};

/**
 * A `travail`-like row that actually says what was done — what the strip
 * draws. `activity` is a real property here, populated by `workSessionByDate`
 * from whichever `customFields` key the row's own type uses for it: events
 * have no fixed column for it.
 */
export type WorkSession = Post & { activity: WorkActivity };

/**
 * Whether a session's title is its own rather than the one its activity
 * gives it — renamed in the post sheet, so a chip tap must leave it alone.
 */
export const hasCustomTitle = (session: WorkSession): boolean =>
  session.title !== formatWorkActivity(session.activity);

/**
 * Whether a session holds anything a tap on the day's chip would lose beyond
 * the activity itself. A `tracksWork` form writes only the activity, the date
 * and a note, so a note and a renamed title are the whole list.
 */
export const sessionHasDetails = (session: WorkSession): boolean =>
  Boolean(session.notes) || hasCustomTitle(session);

/**
 * The session each day's activity comes from — the dashboard's week strip.
 *
 * One entry per day, the day's first session, so a cell keeps a fixed height
 * whatever the horse did. Cancelled events are skipped, as they are in
 * `occurrencesByDate`: a cancelled session did not happen and must not be the
 * one thing the week shows.
 *
 * The row rather than just its activity, because the strip's sheet now edits
 * what the strip shows: tapping a chip on a day that already has a session has
 * to update that row, not add a second one no view would ever draw.
 *
 * `types` says which type(s) track work (`tracksWork`) and are shown on the
 * strip (`inWeekStrip`), and which `customFields` key each uses for the
 * activity — generic over the type rather than hardcoded to `"travail"`. Pure,
 * over rows and types the caller already fetched — the shape `budget.ts` uses,
 * and what puts this under the data-layer test rule rather than a component
 * suite.
 */
export const workSessionByDate = (
  events: Post[],
  types: Category[],
): Map<IsoDate, WorkSession> => {
  const activityFieldIdByType = new Map(
    types
      .filter((type) => type.tracksWork && type.inWeekStrip)
      .map(
        (type) =>
          [
            type.key,
            type.fields.find((field) => field.role === "workActivity")?.id,
          ] as const,
      )
      .filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

  const sessions = events
    .flatMap((event) => {
      const fieldId = activityFieldIdByType.get(event.categoryKey);
      if (!fieldId || event.status === "cancelled") return [];

      const activity = event.customFields[fieldId];
      if (typeof activity !== "string" || activity === "") return [];

      return [{ ...event, activity } satisfies WorkSession];
    })
    .sort(compareSessions);

  const byDate = new Map<IsoDate, WorkSession>();
  for (const session of sessions) {
    if (!byDate.has(session.date)) byDate.set(session.date, session);
  }
  return byDate;
};

/**
 * The label each day of the week strip shows in place of a work activity: the
 * category of the day's first event filed under a type shown on the strip
 * (`inWeekStrip`) that does not track work — a lesson, a competition.
 *
 * The label and nothing else, because the strip shows nothing about the event
 * beyond the fact of it — no coach, no budget. Cancelled events are skipped,
 * as `workSessionByDate` skips them: a cancelled lesson did not happen.
 */
export const weekCategoryByDate = (
  events: Post[],
  types: Category[],
): Map<IsoDate, string> => {
  const labelByKey = new Map(
    types
      .filter((type) => type.inWeekStrip && !type.tracksWork)
      .map((type) => [type.key, type.label]),
  );

  const shown = events
    .filter(
      (event) =>
        labelByKey.has(event.categoryKey) && event.status !== "cancelled",
    )
    .sort(compareSessions);

  const byDate = new Map<IsoDate, string>();
  for (const event of shown) {
    if (!byDate.has(event.date)) {
      byDate.set(event.date, labelByKey.get(event.categoryKey)!);
    }
  }
  return byDate;
};

export const isFollowUpInterval = (
  value: unknown,
): value is FollowUpInterval => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<FollowUpInterval>;
  return (
    typeof candidate.amount === "number" &&
    Number.isInteger(candidate.amount) &&
    candidate.amount > 0 &&
    (candidate.unit === "week" || candidate.unit === "month")
  );
};

/**
 * A stable string for a `<select>` option value — `6w`, `3m`.
 *
 * `FormData` only carries strings, so the structured interval has to survive a
 * round trip through one. Kept short and parseable rather than JSON so a stray
 * value in the DOM is still readable.
 */
export const followUpValue = (interval: FollowUpInterval): string =>
  `${interval.amount}${interval.unit === "week" ? "w" : "m"}`;

/** The inverse of `followUpValue`. Returns `null` for anything unrecognised. */
export const parseFollowUpValue = (value: unknown): FollowUpInterval | null => {
  if (typeof value !== "string") return null;

  const match = /^(\d+)([wm])$/.exec(value);
  if (!match) return null;

  const interval = {
    amount: Number(match[1]),
    unit: match[2] === "w" ? "week" : "month",
  };
  return isFollowUpInterval(interval) ? interval : null;
};

/**
 * The day a follow-up falls on: `2026-06-15` + 6 weeks is `2026-07-27`. Months
 * go through `addMonths`, so "3 mois" from 31 January lands on 30 April rather
 * than rolling into May.
 */
export const followUpDate = (
  from: IsoDate,
  interval: FollowUpInterval,
): IsoDate =>
  interval.unit === "week"
    ? addDays(from, interval.amount * 7)
    : addMonths(from, interval.amount);

/** `{ amount: 6, unit: 'week' }` -> `6 semaines`. `mois` is already invariant. */
export const formatFollowUpInterval = (interval: FollowUpInterval): string => {
  // A year reads as a year; "12 mois" is technically right and nobody says it.
  if (interval.unit === "month" && interval.amount === 12) return "1 an";

  if (interval.unit === "month") return `${interval.amount} mois`;
  return interval.amount === 1 ? "1 semaine" : `${interval.amount} semaines`;
};

/**
 * The categories whose posts are courses — a start, an optional end and a
 * daily dose (`courseFields` in `categories.ts`). Stated by key here rather
 * than as a flag on the row: the two modules must not import each other, and
 * these are the only two built-ins with those fields.
 */
export const COURSE_CATEGORY_KEYS: readonly string[] = ["cures", "traitement"];

export const isCourse = (post: Post): boolean =>
  COURSE_CATEGORY_KEYS.includes(post.categoryKey);

/**
 * A cure or a traitement is a course: it starts on the post's `date` and runs
 * until `customFields.endDate` — or, with none set, is still running. `null`
 * for a course with no end, or an end that is not a date at all.
 */
export const courseEndDate = (post: Post): IsoDate | null => {
  const end = post.customFields.endDate;
  return isIsoDate(end) ? end : null;
};

/**
 * Where a course stands today. A course runs from the post's `date` to its
 * `endDate`, so one entered ahead of time has not started yet — it is neither
 * running nor over, and the three states are exclusive.
 */
export type CoursePhase = "upcoming" | "ongoing" | "ended";

export const coursePhase = (post: Post, today: IsoDate): CoursePhase => {
  if (post.date > today) return "upcoming";

  const end = courseEndDate(post);
  return end !== null && end < today ? "ended" : "ongoing";
};

/** Started, and with no end date or one that has not passed yet. */
export const isCourseOngoing = (post: Post, today: IsoDate): boolean =>
  coursePhase(post, today) === "ongoing";

/**
 * The last day a course covers on a calendar: its end date, or today while it
 * has none — a course with no end is drawn up to now, not forever. Never
 * before its own start, so one that has not begun still covers its first day.
 */
export const courseLastDay = (post: Post, today: IsoDate): IsoDate => {
  const last = courseEndDate(post) ?? today;
  return last < post.date ? post.date : last;
};

/** Whether a course covers `day`, by the same bounds its calendar bar uses. */
export const isCourseOnDay = (
  post: Post,
  day: IsoDate,
  today: IsoDate,
): boolean => post.date <= day && day <= courseLastDay(post, today);

/**
 * The "jours actifs" of a course: every day from its start to its end — or to
 * today, while it is still running — both ends counted. `0` for one that has
 * not started yet rather than a negative count.
 */
export const activeDays = (post: Post, today: IsoDate): number => {
  const end = courseEndDate(post);
  const last = end !== null && end < today ? end : today;
  return Math.max(0, daysBetween(post.date, last) + 1);
};

/**
 * `"40 mL"` -> `"40 mL/j"`: the dose a course's `dosage` field stores, read as
 * a daily amount. `null` when there is none to show.
 */
export const formatDosePerDay = (stored: unknown): string | null =>
  typeof stored === "string" && stored.trim() !== "" ? `${stored}/j` : null;

/**
 * A course cannot end before it starts. `{}` when there is no end date, or it
 * falls on or after the start. Keyed by the field's id so the form can put the
 * message under the right control.
 */
export const endDateErrors = (
  start: unknown,
  end: unknown,
): { endDate?: FieldError } =>
  isIsoDate(start) && isIsoDate(end) && end < start
    ? { endDate: "La date de fin précède la date de début." }
    : {};

/**
 * How far ahead of its date and time a reminder goes out, in minutes — keyed
 * by the codes `REMINDER_OPTIONS` (`categories.ts`) offers and
 * `customFields.reminder` stores.
 */
export const REMINDER_OFFSET_MINUTES: Readonly<Record<string, number>> = {
  "10min": 10,
  "1h": 60,
  "12h": 12 * 60,
  "24h": 24 * 60,
  "48h": 48 * 60,
};

/**
 * The instant a reminder goes out, in epoch milliseconds — or `null` when the
 * record has no time to count back from, or the code is not one this build
 * knows.
 *
 * `date` and `time` are read as the device's local wall clock, so the result
 * is an absolute instant: whatever sends it never needs to know a timezone.
 * The offset is real elapsed time, so "1 jour avant" across a clock change is
 * 24 hours, not the same wall-clock time the day before.
 */
export const reminderFireAt = (
  date: unknown,
  time: unknown,
  code: unknown,
): number | null => {
  if (!isIsoDate(date) || typeof time !== "string") return null;
  const offset =
    typeof code === "string" ? REMINDER_OFFSET_MINUTES[code] : undefined;
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (offset === undefined || !match) return null;

  const start = fromIsoDate(date);
  start.setHours(Number(match[1]), Number(match[2]));
  return start.getTime() - offset * 60_000;
};

/**
 * A reminder counts back from the record's time, so ticking the box without
 * one is the error — under the time control, where the fix is.
 */
export const reminderTimeErrors = (
  reminder: unknown,
  time: unknown,
): { time?: FieldError } =>
  reminder === true && (typeof time !== "string" || time === "")
    ? { time: "Indiquez une heure pour la notification." }
    : {};
