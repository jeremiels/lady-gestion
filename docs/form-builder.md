# Custom Event Types — User-Facing Form Builder

> **Renamed in schema v13.** Event types are now **categories** and events are
> **posts**: `EventTypeDef` → `Category` (table `categories`), `HorseEvent` →
> `Post` (table `posts`, `type` → `categoryKey`), `archived` → `enabled`
> (inverted, and honoured everywhere — see the Catégories tab of Personnaliser
> mon interface). The design below predates the rename and keeps its original
> wording.

## Status — 2026-10-15: the builder exists (step 4)

What shipped, and where it differs from the design below:

- **The categories are hers after the first install.** `reconcileCategories`
  used to write `BUILT_IN_CATEGORIES` over every device's built-ins at each
  launch; it is now `seedCategoriesOnFirstInstall`, which seeds an empty table
  and nothing else. The array is the model a new install starts from — so the
  practitioners' names in it can go once this is live on her phone: her rows
  keep them, and a restore brings them back.
- **Links to the app.** A field's _value_ feeding a feature is a field `role`
  (`budget`, `counterparty`, beside `workActivity`/`followUp`/`reminder`); the
  _nature_ of a post is a category flag (`isAppointment`, `acceptsAttachments`).
  Schema v16 named the roles on the fields the app used to find by id
  (`amountCents`, `counterparty`); the budget, the search, the share and the
  card now read `amountOf`/`counterpartyOf`.
- **The editor** is a page, `/profile/interface/categories/<id>` (or `…/new`),
  reached from each row of Personnaliser › Catégories: Apparence (nom, catégorie
  parente, icône, couleur), Dans l’application (three switches), Champs du
  formulaire — one row per field with a drag handle, each opened in
  `field-sheet` (nom, obligatoire, choix, valeur par défaut, lien), added from
  `field-kind-sheet`. A draft until Enregistrer; leaving with changes asks.
  The parent picker edits that draft too (`reparent`, its options from
  `canBeParentOf`), and `saveCategory` writes it — not a write of its own.
- **Nothing she entered is lost**: removing a field keeps its values on the
  posts (an edit carries them over), and the detail card now shows every filled
  field, in form order (`postInfoRows`).
- A category can be deleted only while no post is filed under it; otherwise the
  switch hides it. The trash on each row of the Catégories tab asks first, and
  offers Désactiver instead when posts are filed under it.
- A field leaves the form from the trash on its row, or from its sheet; only
  Date, Nom and Travail's activity cannot (`isProtectedField`). A notification
  needs no Heure de début beside it: without that row, ticking it asks for the
  time inside the block (`formFieldsOf`, `post-form.ts`), still stored in
  `Post.time`.
- The week strip on the Accueil shows what a category flag says
  (`inWeekStrip`, the switch « Récap de la semaine »): the work type by its
  activity, any other by its label. Schema v17 set it on installed devices and
  on v16 backup files: on for Travail, Cours and Concours. The same step took
  Heure de début off Cures and Traitement, whose notification asks for its own
  time.

Not done: a preview of the form from the builder, editing the follow-up and
notification blocks' own choices, free units, reordering categories.

## Context

Event types (`veto`, `marechal`, `dentiste`, `osteo`, `cours`, `alimentation`, `achat`, `pension`, `travail`) and the fields their form shows used to be a closed, compile-time TypeScript configuration (`src/types/event.types.ts`: `EVENT_TYPE_META`, `EVENT_FORM_SPEC`, `EVENT_FORM_VARIANT`). Adding or changing a type required a code change and a release.

The goal is to let end users, from within the app, create their own event types and edit any type — including the built-ins — choosing its label/icon/color and which fields its form shows, with real custom fields (text, number, date, yes/no, choice list), not just toggles on today's fixed slots. This turns event types from a TypeScript union into user data, which is a substantial architectural change (confirmed by research: 5+ call sites read the static tables, 3 places hardcode specific type literals for dashboard behavior, and the DB had no generic field bag).

**Refreshed 2026-09-06** against commit `c60fc47` ("add combobox + update travail form"), which landed after the original research and touched the exact files this plan targets:

- `EVENT_FORM_SPEC` gained an `amount: boolean` — `work` was the one layout with no Budget field (`amountCents` is nulled server-side when `spec.amount` is false). Amount is **no longer a universally-fixed base field**; treat it like `counterparty`/`followUp`/`activity` — a per-type-configurable field.
- The work layout's activity field ("Nom") now renders via a new reusable `src/components/app-combobox/app-combobox.ts` — reuse this component for the generic `'choice'`/`'workActivity'` field kinds in the new field-builder UI instead of `app-select`.
- `PostInput.title` is now `string | null` and derived specially for `work`-layout events: `postFields` in `posts.service.ts` synthesizes `title` from `formatWorkActivity` when `spec.activity` is true, rather than reading a separate title field. Any generic field-bag redesign must preserve this synthesis rule for whichever type carries the `workActivity` field kind.

## Status — 2026-09-08

Steps 1–3 of the build order below shipped in commit `a63615e` ("refactor data schema types"): the data model, the schema v6 migration, `categories.repo.ts`, and `post-sheet.ts`/`PostDetailView.ts`/`budget.ts` reading fields dynamically off the live type catalogue. The app behaves identically to before that commit for the 13 seeded types. **Steps 4 and 5 — the type-management UI and the backup/migration hardening pass — have not started.**

**Refreshed 2026-09-09** — schema v8 gave `Category` an optional parent
(`parentId`), capped at one level, with a child inheriting its parent's theme
always and its icon when it has none of its own. Everything that _reads_ the
catalogue was moved onto it (grouped picker, subtree filter chips, budget
roll-up); nothing yet _writes_ it, because that is step 4's editor. See
"Parent/child hierarchy" below.

One design note for whoever picks up step 4: the shipped field-lookup helpers are split in two — `fieldWithRole` (safe only for `followUp`/`workActivity`, which are singleton-by-construction) and `fieldById` (for the general-purpose kinds — `text`, `cents`, `bool` — where a type could in principle carry more than one field of the same kind). A field-builder UI that lets a user add a _second_ `text` or `cents` field to a type is exactly the case `fieldById` exists for; do not reintroduce a kind-based lookup for a fixed slot once that UI exists.

**Refreshed 2026-09-09** — the `CustomFieldDef` shape below is the original v6 plan and no longer matches what shipped. The semantic `kind` union (`followUp`/`workActivity`/`quantity` as distinct kinds) was replaced by a presentation-only `control: FieldControl` (`'text' | 'number' | 'money' | 'checkbox' | 'select' | 'combobox' | 'date'`) plus composable modifiers — `role` (`'workActivity' | 'followUp'`, for the two behaviours non-form code still needs to find), `reveals` (fields shown while a checkbox is ticked), `units` (a unit picker beside the value) and `suggestions` (named live-data suggestions on top of `options`). `fieldOfKind` was renamed `fieldWithRole` to match. See the doc comments on `FieldControl`/`CustomFieldDef` in `src/data/types.ts` for the real shape, and `src/data/post-form.ts` for how it parses and folds to a stored scalar.

## Non-goals for v1

- Drag-to-reorder types (new types simply append after existing ones; reordering can be a follow-up).
- Any multi-user/server sync (out of scope — app is fully local/offline; only the existing manual JSON backup needs updating).
- Letting a field change its `kind` once created (would be a lossy conversion) — deleting and re-adding is enough for v1.

## Data model (`Category`, `CustomFieldDef`, schema v6)

New table `eventTypes` (bumped `SCHEMA_VERSION` in `src/data/db.ts` to 6, new `db.version(6).stores(...)`):

```
eventTypes: 'id, key, order, archived, updatedAt'
```

```ts
interface Category extends BaseRecord {
  key: string; // stable slug, generated at creation, immutable — this is what Post.categoryKey stores
  label: string;
  icon: IconName;
  theme: ThemeKey;
  isBuiltIn: boolean; // true for the seeded defaults; informative only, does NOT block editing
  isAppointment: boolean; // drives dashboard "upcoming appointments" list — replaces hardcoded APPOINTMENT_TYPES
  tracksWork: boolean; // drives week-strip day-activity tracking — replaces hardcoded 'travail' checks
  archived: boolean; // soft-delete: hidden from pickers, still resolves for historical events
  order: number; // explicit stable order (drives budget donut/legend order)
  fields: CustomFieldDef[]; // extra fields beyond the fixed base fields
}

interface CustomFieldDef {
  id: string; // stable key into Post.customFields, immutable after creation
  kind: FieldKind; // 'text' | 'number' | 'cents' | 'bool' | 'isoDate' | 'choice' | 'followUp' | 'workActivity'
  label: string;
  required: boolean;
  options?: string[]; // choice-kind only
}
```

`Post` gains one new column: `customFields: Record<string, string | number | boolean | null>` (`src/data/types.ts`). It replaces the old named columns `providerName`, `vendor`, `followUpInterval`, `activity`, and now also `amountCents`'s per-type presence rule — those become plain entries in the bag (e.g. `customFields.counterparty`, `customFields.followUp`, `customFields.activity`, `customFields.amountCents`). No new Dexie index is needed; the bag is opaque, matching how `notes`/`location` already work.

The fixed base fields common to every type — date, status, location, notes — stay as-is and are not configurable. `amountCents`/`currency` is not one of these anymore (see refresh note above): it's modeled as a per-type optional field like the others, present for every seeded type except `travail`.

Work-activity linkage: `travail`'s activity field is a special case (it's backed by the existing user-editable activities catalogue, `src/components/activity-sheet/`, rendered via `app-combobox`), not a generic `'choice'`. It stays the distinct kind `'workActivity'`, so `tracksWork: true` types can include one such field and:

- the day-sheet write path can find it generically (`type.fields.find(f => f.kind === 'workActivity')`) instead of assuming the type key is `'travail'`.
- `postFields`'s title-synthesis rule (`title = formatWorkActivity(value)` when this field is present and set) is preserved generically off the field's presence, not off a hardcoded type check.

## Migration (`db.ts` v6 upgrade + `snapshot.ts`)

In the same `upgrade()` transaction:

1. Seed the built-in `Category` rows (`isBuiltIn: true`, stable `order`), reconstructed from the old `EVENT_TYPE_META`/`EVENT_FORM_SPEC`/`EVENT_FORM_VARIANT` — e.g. `veto`/`marechal`/`dentiste`/`osteo` get `isAppointment: true` plus a counterparty text field, a follow-up field and an amount field; `travail` gets `tracksWork: true` and a `workActivity` field, no amount field; `cours`/`pension` get an amount field only; `alimentation`/`achat` get a counterparty field plus amount.
2. Walk every existing events row and move `providerName`/`vendor` → `customFields.counterparty`, `followUpInterval` → `customFields.followUp`, `activity` → `customFields.activity`, `amountCents` → `customFields.amountCents` (only for types where the seeded def carries an amount field), then drop the now-unused columns.

Per the documented convention in `snapshot.ts` for migrating `db.version(n).upgrade()` logic, the identical step is shared with `migrateSnapshot` for JSON backup restores (via `migrateEventToCustomFields` in `posts.ts`), and `eventTypes` is added to `RECORD_TABLES` in `db.ts` so it's automatically included in backup export/import/seed-clear.

## Repository & reactive registry

- `src/data/repositories/categories.repo.ts` — CRUD via the existing generic `crud()` helper, mirroring `activities.repo.ts`. `listAll()` follows the same `LiveQuery` pattern already used for live updates in components.
- The static `EVENT_TYPE_META`/`eventType`/`EVENT_TYPES`/`EVENT_FORM_SPEC` exports in `event.types.ts` are replaced by small runtime helpers in `categories.ts` operating on a fetched `Category[]`.

## Form (post-sheet.ts)

- `EVENT_SCHEMA.type` validation whitelist becomes `oneOf(currentTypeKeys, { required: true })`, computed from the live list at render/submit time instead of the compile-time `EVENT_TYPES` array.
- Once a type is selected, build the type-specific part of the form schema dynamically from `type.fields`: for each `CustomFieldDef`, map `kind` → the matching `data/forms.ts` parser factory (text/decimal/cents/bool/isoDate/oneOf for choice), keyed by `field.id`, branching `required` at runtime (the type-level required overload trick in `forms.ts` doesn't apply to data-driven schemas — that's fine, results are read as `Record<string, unknown>`).
- Rendering: a loop over `type.fields`, one small render function per kind (text → `app-input`, number/decimal → numeric `app-input`, cents → the existing amount-field pattern, bool → `app-switch`, date → the existing date input pattern, choice → `app-combobox` with `field.options`, workActivity → `app-combobox` wired to the activity catalogue, same as today's `#renderActivity`).
- `readForm(formEl, dynamicSchema)`'s result becomes `PostInput.customFields`. The title synthesis rule stays a small post-processing step keyed off `kind === 'workActivity'` rather than off `input.type === 'travail'`.

## Persistence layer (posts.service.ts, data/posts.ts)

- The `postFields`/`eventFormSpec` column-mapping logic is gone; `customFields` is written verbatim from `PostInput.customFields`. Base fields (date/status/location/notes) unchanged.
- `dayActivityFields` and `workSessionByDate`/`workActivityByDate` no longer hardcode `type: 'travail'` / `event.type === 'travail'` — both take the resolved `Category` (or the live type list) and key off `tracksWork`/the type's own `workActivity` field id.
- `APPOINTMENT_TYPES` (the hardcoded Set that used to live in `data/posts.ts`) is replaced by filtering the live type list on `isAppointment`.
- `budget.ts`'s `sumByCategory` iterates the live type list sorted by `order` instead of the fixed `EVENT_TYPES` array, preserving stable donut/legend order; new types append with `order = max + 1`. Since `amountCents` moved into `customFields`, `sumByCategory` reads `customFields.amountCents` for types that carry an amount field, and treats types without one as contributing zero.

## New UI: manage event types (not started)

No existing settings/CRUD screen to copy — build new, reusing existing primitives (`app-bottom-sheet`, `app-chip`, `app-input`, `app-switch`, `app-combobox`, `<app-icon>`):

- Entry point: a "Types d'événements" row on the profile view (today's closest thing to a settings screen), linking to a new `src/views/EventTypesView.ts` — a list of all types (built-in and custom together, no visual distinction beyond an optional "par défaut" badge), sorted by label, tappable to edit; a "+" opens the same editor in create mode.
- Editor: new bottom-sheet component `src/components/event-type-sheet/event-type-sheet.ts` — label input; icon picker (grid over `ICON_NAMES` from `components/app-icon/icons.ts`, rendered with `<app-icon>`); theme picker (swatches over `THEME_KEYS` in `theme/theme.ts`); toggles for `isAppointment`/`tracksWork`; a field-list editor (each row: kind selector + label + required + kind-specific options like choice items or number min/max). No icon/color picker exists anywhere yet, so this is new UI, not a reuse of an existing pattern.
- **Parent picker** — an `<app-select>` "Type parent" whose options are `rootsOf(types)` filtered by `canBeParentOf(types, editedId, candidateId)`, writing through `categoriesRepo.setParent`. The editor is the one place the _policy_ around inheritance lives: hide the theme swatches entirely when `parentId !== null` (a child always takes its parent's colour — that is what makes a group one wedge in the budget ring), and default a **new** child's `icon` to `null` so it inherits, with an explicit "personnaliser" affordance to give it one. This screen must read `categoriesRepo.listAll()`, **not** `listResolved()`: only the raw row still carries the `null` that means "hérité", which is exactly what the swatch has to say.
- Archive vs delete: since `Post.categoryKey` is a direct key reference, hard-deleting a type that has events would orphan their display. Default action is "Archiver" (`archived: true` — hidden from new-event pickers, still resolves for historical events); offer a "Supprimer définitivement" action only when a count query on `posts.repo` confirms zero events reference that key. Either way `categoriesRepo.remove` already promotes the type's children to roots, materialising the presentation they were inheriting, so deleting a parent never repaints its children.

## Parent/child hierarchy (schema v8, shipped)

`Category.parentId: string | null` — an adjacency list, capped at **one level** (a child cannot itself be a parent). By row `id`, not by `key`, unlike `Post.categoryKey`: an event keeps the slug so it survives its type disappearing, whereas a dangling parent link is something to repair. `parentId` is deliberately **unindexed** — it is nullable, and IndexedDB drops null-keyed rows out of an index entirely, so every root would vanish from it.

`icon` and `theme` are nullable with `null` meaning "take my parent's". Nothing reads them directly: `resolveCatalogue` (`data/categories.ts`) fills them in one pass, treats a `parentId` that resolves to nothing as a root, and falls back to `info`/`taupe` for a value this build cannot draw — which also closes a pre-existing crash, since `THEME_META[key]` is a mapped type and an unknown theme from a restored backup used to be a `TypeError` at render.

The helpers, all pure and tested in `src/data/categories.test.ts`: `resolveCatalogue`, `rootsOf`, `childrenOf`, `rootOf`, `subtreeKeys`, `canBeParentOf`. The write paths: `saveCategory` (`categories.service.ts` — the cap checked by `validateCategory`, `theme` cleared on attach and materialised on detach by `reparent` in `category-editor.ts`) and `remove` (`categories.repo.ts`, promotes children).

What consumes it today:

- **Picker** (`post-sheet`) — roots alphabetically; a root with children opens a native `<optgroup>` containing the root itself first, then its children. A parent is a selectable type in its own right.
- **Filter chips** (`PostsView`) — roots only; selecting one takes its whole subtree (`subtreeKeys`) and reveals a second row of its children.
- **Budget** (`budget.ts` `sumByCategory`) — a child's spend rolls into its root's wedge, with the per-child figures kept on `BudgetSlice.children` for the legend's disclosure. Children cannot have wedges of their own: they share their parent's colour, so the ring could not tell them apart.

Two of the 13 built-ins nest as of **schema v9**: `cures` under `alimentation`, `traitement` under `veto`. Both were placeholder types whose icon and theme were borrowed from a neighbour anyway (`pawPrint`/`purple` and `info`/`orange`), so they now carry `icon: null, theme: null` and inherit both — `Cures` draws yellow, `Traitement` pink, and each one's spend rolls into its parent's wedge.

That it needed a migration at all is the point worth keeping: the rows already exist on installed devices, so editing `BUILT_IN_CATEGORIES` alone would have reached only a fresh install. `SCHEMA_V9_NESTINGS` (`data/categories.ts`) is the payload both halves share, frozen — nesting another built-in later takes a new version with its own table, not a line there, because extending it would change what v9 does to every device still upgrading through it.

The remaining 11 are roots. Going further — a `Santé` parent over `veto`/`dentiste`/`osteo`/`soins` — is the same one line each, and the same product decision: it repaints types people are already using and redraws the budget ring.

## Testing & verification

- `src/data/db.test.ts`: extend the upgrade-path test to cover v6 (seeding + column migration) — done.
- New `src/data/repositories/categories.repo.test.ts` mirroring `activities.repo.ts` test conventions — done (v8; it did not actually exist before then, despite this line).
- New `src/data/categories.test.ts` for the pure helpers in `categories.ts` (`fieldWithRole`/`fieldById`/`isAppointmentCategory`/`upcomingAppointments`, plus the v8 hierarchy helpers) — done.
- Component tests once the management UI exists: new `EventTypesView.test.ts` and `event-type-sheet.test.ts`, per the existing `test:components` convention.
- Run `npm run build` (typecheck + oxlint + vite build) and both `npm run test:data` / `npm run test:components`.
- Manual pass via the `run-lady-gestion` skill once the UI exists: create a custom type mixing several field kinds, create/edit an event of that type, edit a built-in type's label/icon/fields, confirm the dashboard/budget donut and week-strip day-activity still work, export a backup then import it into a fresh DB to confirm the v6 migration round-trips.

## Suggested build order

1. ~~Data model + migration + `categories.repo.ts` + seeding (no UI change yet, app still works off the seeded defaults).~~ Done — `a63615e`.
2. ~~Make `categories.ts`'s accessors and `post-sheet.ts` fully dynamic/data-driven for the seeded types (behaves identically to before, including the amount rules from `c60fc47`).~~ Done — `a63615e`.
3. ~~Generalize `APPOINTMENT_TYPES`/`tracksWork`/budget ordering off the new flags.~~ Done — `a63615e`.
4. Build the type-management UI (list + editor, icon/theme pickers, **parent picker**, field-list editor). This is the only step left before the v8 hierarchy is reachable by a user rather than only by code or a restore.
5. Backup/migration hardening + full test pass.
