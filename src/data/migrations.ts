/**
 * What the last schema bump does to a stored row, declared once and run by
 * both paths that meet a row written before it: the device upgrade in `db.ts`
 * and a backup file's read in `backup/validate.ts` — so a phone that upgrades
 * and a file that is restored land on the same row. A pure function over a
 * plain row, so either caller can run it and its test needs no database.
 */

/**
 * Beside the type that tracks work, the category a v16 install already showed
 * on the week strip — Cours — and Concours, which v17 adds. Addressed by
 * `key`: the one identity a row from any build agrees on.
 */
const V17_WEEK_STRIP_KEYS = new Set(["cours", "concours"]);

/**
 * The categories whose form loses its Heure de début at v17: a cure or a
 * treatment has no start time of its own, and its notification now asks for
 * the time it counts back from inside its block (`formFieldsOf`,
 * `post-form.ts`). Addressed by `key`, like the set above.
 */
const V17_NO_START_TIME_KEYS = new Set(["cures", "traitement"]);

/** A field row whose `id` is `id` — read off an unchecked row. */
const hasId = (field: unknown, id: string): boolean =>
  typeof field === "object" &&
  field !== null &&
  (field as { id?: unknown }).id === id;

/**
 * A v16 category row at v17: it gains `inWeekStrip`, true for the type that
 * tracks work and for Cours and Concours, false for every other; and Cures and
 * Traitement drop their top-level Heure de début (`id: "time"`). A post keeps
 * its `time` column: the notification's Heure reads it back.
 *
 * A row that already has a boolean `inWeekStrip` is at v17 and is returned as
 * it is, so a second run changes nothing and never overrides her choice — an
 * Heure de début she adds back included. `updatedAt` is left alone: a
 * restore's last-write-wins and the automatic backup both read it, and a step
 * every device runs is not an edit. A row whose `fields` is not an array keeps
 * it, for `checkBackup` to judge.
 */
export const categoryRowToV17 = (
  row: Record<string, unknown>,
): Record<string, unknown> => {
  if (typeof row.inWeekStrip === "boolean") return row;

  const key = typeof row.key === "string" ? row.key : null;
  const { fields } = row;
  return {
    ...row,
    inWeekStrip:
      row.tracksWork === true || (key !== null && V17_WEEK_STRIP_KEYS.has(key)),
    ...(key !== null && V17_NO_START_TIME_KEYS.has(key) && Array.isArray(fields)
      ? { fields: fields.filter((field: unknown) => !hasId(field, "time")) }
      : undefined),
  };
};
