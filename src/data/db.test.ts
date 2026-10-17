import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeCategory, makePost } from "./__tests__/factories.ts";
import { dateField, notesField, timeField } from "./categories.ts";
import { db, SCHEMA_VERSION } from "./db.ts";
import { watchDatabase } from "./index.ts";

/**
 * Opening the database: on a fresh install, on her phone at the version
 * before, and under another tab that moves it to a newer schema.
 */

const DB_NAME = "lady-gestion";

beforeEach(async () => {
  // Every test starts from no database at all, so opening `db` afterwards
  // meets whatever the test wrote rather than a store left by the last one.
  db.close();
  await Dexie.delete(DB_NAME);
});

afterEach(async () => {
  db.close();
  await Dexie.delete(DB_NAME);
});

describe("a fresh install", () => {
  it("opens at the version the backup envelope advertises", async () => {
    await db.open();

    expect(db.verno).toBe(SCHEMA_VERSION);
    // Spelled out rather than read from `db.ts`, or the test would compare
    // the schema against itself.
    expect([...db.backendDB().objectStoreNames].sort()).toEqual([
      "activities",
      "categories",
      "documentBlobs",
      "documentFolders",
      "documents",
      "horses",
      "meta",
      "posts",
      "profiles",
      "rationItems",
    ]);
  });
});

/**
 * The stores a v16 device's IndexedDB has. **Do not** update this to track
 * `STORES`, or the test ends up comparing the schema against itself.
 */
const V16_STORES = {
  horses: "id, firstName, updatedAt",
  posts:
    "id, horseId, date, categoryKey, status, [horseId+date], [horseId+categoryKey], updatedAt",
  documents: "id, horseId, postId, folderId, driveFileId, updatedAt",
  documentFolders: "id, driveFolderId, parentId, updatedAt",
  documentBlobs: "documentId",
  rationItems: "id, horseId, [horseId+sortOrder], updatedAt",
  activities: "id, horseId, updatedAt",
  categories: "id, key, order, updatedAt",
  profiles: "id, updatedAt",
  meta: "key",
};

/**
 * A category as v16 stored it: no `inWeekStrip`, and an Heure de début as
 * the v16 Cures and Traitement had.
 */
const v16Category = (key: string, tracksWork = false) => {
  const { inWeekStrip: _inWeekStrip, ...row } = makeCategory({
    id: key,
    key,
    tracksWork,
    fields: [dateField(), timeField(), notesField()],
  });
  return row;
};

describe("opening a database a v16 device already holds", () => {
  const categories = [
    v16Category("travail", true),
    v16Category("cours"),
    v16Category("concours"),
    v16Category("cures"),
    v16Category("traitement"),
    v16Category("veto"),
  ];
  const posts = [makePost({ id: "post-1", categoryKey: "concours" })];

  beforeEach(async () => {
    const device = new Dexie(DB_NAME);
    device.version(16).stores(V16_STORES);
    await device.open();
    await device.table("categories").bulkAdd(categories);
    await device.table("posts").bulkAdd(posts);
    device.close();
  });

  it("puts Travail, Cours and Concours on the week strip, and nothing else", async () => {
    await db.open();

    expect(db.verno).toBe(SCHEMA_VERSION);
    const rows = await db.categories.orderBy("key").toArray();
    expect(rows.map((row) => [row.key, row.inWeekStrip])).toEqual([
      ["concours", true],
      ["cours", true],
      ["cures", false],
      ["traitement", false],
      ["travail", true],
      ["veto", false],
    ]);
  });

  it("drops Heure de début from Cures and Traitement only", async () => {
    await db.open();

    const rows = await db.categories.orderBy("key").toArray();
    expect(
      Object.fromEntries(
        rows.map((row) => [row.key, row.fields.map((field) => field.id)]),
      ),
    ).toEqual({
      concours: ["date", "time", "notes"],
      cours: ["date", "time", "notes"],
      cures: ["date", "notes"],
      traitement: ["date", "notes"],
      travail: ["date", "time", "notes"],
      veto: ["date", "time", "notes"],
    });
  });

  it("restamps no row, and leaves the posts as they were", async () => {
    await db.open();

    const rows = await db.categories.toArray();
    expect(rows.map((row) => row.updatedAt)).toEqual(
      categories.map((row) => row.updatedAt),
    );
    expect(await db.posts.toArray()).toEqual(posts);
  });
});

describe("another tab upgrading the schema", () => {
  it("reports this tab as superseded and fails its reads", async () => {
    await db.open();
    const superseded = vi.fn();
    watchDatabase({ blocked: () => {}, superseded });

    const newer = new Dexie(DB_NAME);
    newer.version(SCHEMA_VERSION + 1).stores({ meta: "key" });
    await newer.open();
    newer.close();

    expect(superseded).toHaveBeenCalledOnce();
    await expect(db.horses.count()).rejects.toThrow();
  });
});
