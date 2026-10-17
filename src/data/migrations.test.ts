import { describe, expect, it } from "vitest";
import { categoryRowToV17 } from "./migrations.ts";

/**
 * A category row as v16 stored it: no `inWeekStrip`, and an Heure de début
 * between Date and Note, as the v16 Cures and Traitement had.
 */
const v16Row = (key: string, tracksWork = false): Record<string, unknown> => ({
  id: key,
  key,
  label: key,
  tracksWork,
  fields: [{ id: "date" }, { id: "time" }, { id: "notes" }],
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const fieldIds = (row: Record<string, unknown>) =>
  (row.fields as { id: string }[]).map((field) => field.id);

describe("categoryRowToV17", () => {
  it("puts the work type, Cours and Concours on the week strip, and no other", () => {
    expect(categoryRowToV17(v16Row("travail", true)).inWeekStrip).toBe(true);
    expect(categoryRowToV17(v16Row("cours")).inWeekStrip).toBe(true);
    expect(categoryRowToV17(v16Row("concours")).inWeekStrip).toBe(true);
    expect(categoryRowToV17(v16Row("veto")).inWeekStrip).toBe(false);
  });

  it("drops Heure de début from Cures and Traitement, and from no other", () => {
    expect(fieldIds(categoryRowToV17(v16Row("cures")))).toEqual([
      "date",
      "notes",
    ]);
    expect(fieldIds(categoryRowToV17(v16Row("traitement")))).toEqual([
      "date",
      "notes",
    ]);
    expect(fieldIds(categoryRowToV17(v16Row("veto")))).toEqual([
      "date",
      "time",
      "notes",
    ]);
  });

  it("keeps an Heure de début added back after v17", () => {
    const row = { ...v16Row("cures"), inWeekStrip: false };
    expect(categoryRowToV17(row)).toBe(row);
  });

  it("leaves fields it cannot read for checkBackup to judge", () => {
    const row = { ...v16Row("cures"), fields: "abîmé" };
    expect(categoryRowToV17(row).fields).toBe("abîmé");
  });

  it("changes nothing on a second run, nor on a choice already made", () => {
    const once = categoryRowToV17(v16Row("cours"));
    expect(categoryRowToV17(once)).toBe(once);

    const off = { ...v16Row("concours"), inWeekStrip: false };
    expect(categoryRowToV17(off)).toBe(off);
  });

  it("leaves the stamp alone", () => {
    expect(categoryRowToV17(v16Row("cours")).updatedAt).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });
});
