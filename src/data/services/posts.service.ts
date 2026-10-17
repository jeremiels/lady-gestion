import { isIsoDate, todayISO, type IsoDate } from "../dates.ts";
import { BASE_FIELD_IDS, fieldById, fieldWithRole } from "../categories.ts";
import {
  followUpDate,
  formatWorkActivity,
  hasCustomTitle,
  parseFollowUpValue,
  statusForDate,
  type WorkActivity,
  type WorkSession,
} from "../posts.ts";
import { controlsOf, formFieldsOf } from "../post-form.ts";
import { db } from "../db.ts";
import { DEFAULT_CURRENCY } from "../money.ts";
import * as documentsRepo from "../repositories/documents.repo.ts";
import * as postsRepo from "../repositories/posts.repo.ts";
import type { CustomFieldDef, Category, Post, NewRecord } from "../types.ts";

/**
 * Composing and writing an event record.
 *
 * The first module in `src/data/services/`, so it sets what one is: a
 * **command** — the write-side rules for one part of the domain, as plain
 * functions over plain objects. Reads deliberately do not come through here. A
 * view holds a `LiveQuery` over a repository and that is already the right
 * shape; a service standing in between would only be a layer for Dexie's
 * reactivity to see through.
 *
 * What belongs here is everything between "the form parsed" and "the row is
 * written": which column a counterparty lands in, which fields a layout is
 * allowed to contribute at all, what an edit carries over from the record it
 * replaces. All of it used to sit in `post-sheet.ts`'s submit handler, which
 * meant a dialog component owned the definition of an event and the only way to
 * test any of it was to drive a real form in a real browser. It is record
 * arithmetic, and it belongs under the data-layer test rule with the rest of it.
 *
 * The rules a service follows here:
 *
 * - **No state.** Dexie is the store — `live.ts` says so — and a copy held up
 *   here would be a second one, stale from the next write onwards.
 * - **Never called from inside a `LiveQuery` callback.** A command that runs
 *   inside a live query re-triggers the query that ran it.
 * - **It may span repositories, and owns the transaction when it does.** A
 *   repository stays on one table; deleting a horse, or expanding a follow-up
 *   into a real appointment, has no other home. `backup/restore.ts` is the
 *   same kind of thing, kept with the rest of the backup.
 */

/**
 * An event as the entry form describes it — the parsed output of
 * `EVENT_SCHEMA` in `post-sheet.ts`, before anything has been decided about
 * what to store.
 *
 * Deliberately the *form's* shape rather than the record's: `counterparty` has
 * no column yet, the follow-up is still the checkbox and the select rather than
 * an interval, and any of these may arrive filled in from a layout that never
 * asked for them. Taking that as the input is what puts the sorting-out below
 * instead of in every caller.
 */
export type PostInput = {
  /** The type's `key` — validated against the live catalogue by the sheet. */
  type: string;
  /**
   * Every field's answer, keyed by `CustomFieldDef.id`, in one bag.
   *
   * The type's `fields` array describes the whole form — Nom, Date and Note
   * included — so there is nothing left for this type to name individually.
   * Which of these lands on a `Post` column and which in `customFields`
   * is decided below, by `BASE_FIELD_IDS`, not by the form.
   */
  values: Record<string, string | number | boolean | null>;
};

export type SavePostCommand = {
  /**
   * The horse a new event belongs to. Unused when `existing` is set — an event
   * does not change horse, so an edit must not be able to move one.
   */
  horseId: string;
  /** The record being edited, or `null`/absent to create one. */
  existing?: Post | null;
  /**
   * The type `input.type` names, already resolved. Reading it back out of the
   * live catalogue is not this service's job — see the file's own rule above,
   * "No state": the sheet already holds the catalogue in a `LiveQuery` to
   * render the type picker, so it is the one place that resolution belongs.
   */
  type: Category;
  input: PostInput;
  /**
   * Files joined from the form ("Ajouter un fichier"), written with the post
   * so neither can exist without the other. They are uploaded to the Drive
   * afterwards, by the sync (`src/drive/sync.ts`).
   */
  attachments?: NewAttachments;
};

export type NewAttachments = {
  files: File[];
  /** The mirrored folder they are filed in; `null` for the general folder. */
  folderId: string | null;
};

/**
 * Everything an event row holds except its identity and its horse.
 *
 * Derived from the record rather than restated, so a column added to
 * `Post` is a type error here — in the one function that has to decide
 * what to put in it — rather than a field silently left `undefined`.
 */
type PostFields = Omit<NewRecord<Post>, "horseId" | "id">;

/**
 * Creates or updates the event, whichever `existing` calls for — and, when
 * this save ticks "Planifier un rendez-vous", the appointment it asks for
 * (`followUpOf` below), in the same transaction so neither lands alone.
 *
 * Returns the saved event, never the follow-up. `undefined` only in one case:
 * an edit whose record was soft-deleted between being loaded and being saved —
 * `crud.update` reports a missing row that way rather than throwing. There is
 * nothing left to write and nothing for the caller to do about it, so the
 * sheet treats it as a save.
 */
export const savePost = ({
  horseId,
  existing = null,
  type,
  input,
  attachments,
}: SavePostCommand): Promise<Post | undefined> => {
  const fields = postFields(type, input, existing);
  return db.transaction(
    "rw",
    [db.posts, db.documents, db.documentBlobs],
    async () => {
      const saved = existing
        ? await postsRepo.update(existing.id, fields)
        : await postsRepo.create({ horseId, ...fields });
      const next = saved && followUpOf(type, saved, existing);
      if (next) await postsRepo.create(next);
      for (const file of saved ? (attachments?.files ?? []) : []) {
        await documentsRepo.create(
          {
            horseId: saved!.horseId,
            postId: saved!.id,
            folderId: attachments!.folderId,
            name: file.name,
            issuedAt: null,
          },
          file,
        );
      }
      return saved;
    },
  );
};

/**
 * The appointment "Planifier un rendez-vous" asks for: a copy of the saved
 * event, moved on by the picked interval — or `null` when there is none to make.
 *
 * Only on the save that ticks the box. An edit of an event already ticked made
 * its appointment when it was ticked, and another one per later edit would
 * stack duplicates in "Rendez-vous à venir".
 *
 * The copy is left unticked: its own next appointment is not planned yet, and
 * ticking it once it has happened is what plans it. A course (`endDate`) moves
 * its end by the same interval, so a renewed cure keeps its length rather than
 * ending before it starts.
 */
const followUpOf = (
  type: Category,
  saved: Post,
  existing: Post | null,
): NewRecord<Post> | null => {
  const field = fieldWithRole(type, "followUp");
  if (!field || existing?.customFields[field.id]) return null;
  const interval = parseFollowUpValue(saved.customFields[field.id]);
  if (!interval) return null;

  const date = followUpDate(saved.date as IsoDate, interval);
  const endDate = saved.customFields.endDate;
  return {
    horseId: saved.horseId,
    categoryKey: saved.categoryKey,
    title: saved.title,
    date,
    time: saved.time,
    status: statusForDate(date),
    currency: saved.currency,
    location: saved.location,
    notes: saved.notes,
    recurrenceId: saved.recurrenceId,
    customFields: {
      ...saved.customFields,
      [field.id]: null,
      ...(isIsoDate(endDate)
        ? { endDate: followUpDate(endDate, interval) }
        : {}),
    },
  };
};

/**
 * Deletes a post and detaches its documents, in one transaction.
 *
 * The documents are kept: deleting an appointment does not delete its invoice.
 * They stay in the horse's folder with no link to a row no view renders —
 * IndexedDB has no foreign keys, so the cascade is this function or nothing.
 */
export const deletePost = (id: string): Promise<void> =>
  db.transaction("rw", [db.posts, db.documents], async () => {
    await postsRepo.remove(id);
    for (const doc of await documentsRepo.listByPost(id)) {
      await documentsRepo.edit(doc.id, { postId: null });
    }
  });

export type SetDayActivityCommand = {
  horseId: string;
  date: IsoDate;
  /** The `tracksWork` type this session belongs to — resolved by the caller,
   * the same way `SavePostCommand.type` is. */
  type: Category;
  activity: WorkActivity;
  /**
   * The day's session, or `null`/absent when it has none.
   *
   * Passed in rather than looked up here, the same way `SavePostCommand` takes
   * the record it is replacing: the week strip already holds the whole week in
   * a `LiveQuery`, so the row is in hand at the call site and a read from
   * inside a command would be a second source for the same answer.
   */
  existing?: WorkSession | null;
};

/**
 * Records what the horse did on one day — the week strip's day sheet.
 *
 * **Replaces, never appends.** The strip shows one activity per day and the
 * sheet is titled for that day, so a second row would be invisible in the very
 * place it was entered — `workSessionByDate` keeps the day's first session and
 * nothing would ever draw the rest. Tapping a second chip changes the day's
 * activity, which is what the gesture reads as.
 *
 * On an update the title follows the activity **only while it still is the
 * activity**: a session titled by an earlier tap gets the new label, and one
 * the user renamed in the event sheet ("Séance dressage") keeps their wording.
 * `status` is deliberately not recomputed — the date has not moved, and a
 * cancelled session stays cancelled, as `postFields` has it.
 *
 * A cancelled row is not a session, so `workSessionByDate` never hands one over
 * and a day whose only `travail` row was cancelled gets a new one. That is the
 * intent: the horse did work after all.
 *
 * Returns `undefined` under the same single condition `savePost` does — the
 * row was soft-deleted between the week being read and the chip being tapped.
 */
export const setDayActivity = ({
  horseId,
  date,
  type,
  activity,
  existing = null,
}: SetDayActivityCommand): Promise<Post | undefined> => {
  const title = formatWorkActivity(activity);
  // Guaranteed by `type.tracksWork` being true, by construction: a
  // `tracksWork` type always carries exactly one `workActivity` field.
  const fieldId = fieldWithRole(type, "workActivity")?.id ?? "activity";

  if (!existing) {
    return postsRepo.create({
      horseId,
      ...dayActivityFields(type, fieldId, date, activity, title),
    });
  }

  // Merged rather than replaced: `existing.customFields` may hold other keys
  // in principle, and a plain overwrite would drop them.
  const customFields = { ...existing.customFields, [fieldId]: activity };
  return postsRepo.update(
    existing.id,
    hasCustomTitle(existing) ? { customFields } : { customFields, title },
  );
};

/**
 * A session as the sheet creates one: a date, an activity, and nothing else.
 *
 * Spelled out against `PostFields` rather than filled in loosely, for the same
 * reason `postFields` is — the type is derived from the record, so a column
 * added to `Post` fails to compile here instead of arriving `undefined`
 * on every event the strip writes.
 */
const dayActivityFields = (
  type: Category,
  fieldId: string,
  date: IsoDate,
  activity: WorkActivity,
  title: string,
): PostFields => ({
  categoryKey: type.key,
  title,
  date,
  time: null,
  status: statusForDate(date),
  currency: DEFAULT_CURRENCY,
  location: null,
  notes: null,
  recurrenceId: null,
  customFields: { [fieldId]: activity },
});

/**
 * A work session's title, taken from the activity it recorded.
 *
 * On a `workActivity` type the Nom field is the Activité combobox rather than
 * a text field of its own, so the record's title comes from what it holds —
 * formatted the same way `dayActivityFields` derives one from a week-strip
 * tap, so a session reads the same whichever entry point wrote it. `null` when
 * the type has no such field, or the field was left blank.
 */
const workTitle = (
  activityField: CustomFieldDef | undefined,
  customFields: Post["customFields"],
): string | null => {
  if (!activityField) return null;
  const value = customFields[activityField.id];
  return typeof value === "string" && value !== ""
    ? formatWorkActivity(value)
    : null;
};

/**
 * The form's answers, resolved into a row.
 *
 * Not exported. The `.ics` import that `icalendar.ts` anticipates will want
 * exactly this half without the write, and exporting it then is one line —
 * `db.ts` states the rule this follows: add it back with its caller, not before.
 */
const postFields = (
  type: Category,
  input: PostInput,
  existing: Post | null,
): PostFields => {
  const activityField = fieldWithRole(type, "workActivity");
  const text = (id: string): string | null => {
    const value = input.values[id];
    return typeof value === "string" && value !== "" ? value : null;
  };

  // Driven by the type's own field list: a value the form sends for a field
  // this type does not declare never reaches the record, and a field it does
  // declare is always written — as `null` when left blank. An edit that keeps
  // the category carries over what the record holds under a key the category
  // no longer declares — a field since removed in the form builder: taking a
  // field out of a form never erases what was entered in it. Moving the post
  // to another category is the user's own choice of form, and drops them.
  const declared = new Set(type.fields.map((field) => field.id));
  const kept = existing?.categoryKey === type.key ? existing.customFields : {};
  const customFields: Post["customFields"] = Object.fromEntries(
    Object.entries(kept).filter(([key]) => !declared.has(key)),
  );
  for (const field of type.fields) {
    if (BASE_FIELD_IDS.has(field.id)) continue;
    customFields[field.id] = input.values[field.id] ?? null;
  }

  return {
    categoryKey: type.key,
    // A `workActivity` field doubles as the record's title, so a type that has
    // one lists no Nom row at all.
    title: workTitle(activityField, customFields) ?? text("title") ?? "",
    date: (text("date") ?? existing?.date ?? todayISO()) as IsoDate,
    // Written only by a type whose form draws the time — as a row of its own
    // or inside the notification block (`formFieldsOf`); any other type's edit
    // keeps whatever time the record already had, and a new one is all-day.
    time: formFieldsOf(type.fields).flatMap(controlsOf).includes("time")
      ? text("time")
      : (existing?.time ?? null),
    // Derived rather than asked for: the date already says which is meant. A
    // cancelled event is the exception — re-deriving would quietly bring it
    // back to life on any edit that touches nothing else.
    status:
      existing?.status === "cancelled"
        ? existing.status
        : statusForDate(
            (text("date") ?? existing?.date ?? todayISO()) as IsoDate,
          ),
    currency: existing?.currency ?? DEFAULT_CURRENCY,
    location: existing?.location ?? null,
    // Kept, like the time above, when the form has no Note row any more.
    notes: fieldById(type, "notes") ? text("notes") : (existing?.notes ?? null),
    recurrenceId: existing?.recurrenceId ?? null,
    customFields,
  };
};
