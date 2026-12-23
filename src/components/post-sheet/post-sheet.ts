import { css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { BaseElement } from "../../commons/base-element.ts";
import { FEATURES } from "../../commons/features.ts";
import {
  type CustomFieldDef,
  splitUnitValue,
  readCategoryForm,
  crossFieldErrors,
  foldAnswers,
  formFieldsOf,
  unitNameOf,
  LiveQuery,
  type WorkActivity,
  activeHorseQuery,
  activitiesRepo,
  documentFoldersRepo,
  documentsRepo,
  folderOptions,
  formatFileSize,
  metaRepo,
  activityChoices,
  byLabel,
  childrenOf,
  postsService,
  categoriesRepo,
  errorMessage,
  fieldWithRole,
  findCategory,
  formatWorkActivity,
  todayISO,
  fromCents,
  horsesRepo,
  matchActivity,
  rootsOf,
  type ResolvedCategory,
} from "../../data/index.ts";
import { withoutReminders } from "../../data/categories.ts";
import type {
  ActivityItem,
  DocumentFolder,
  Post,
  StoredDocument,
} from "../../data/types.ts";
import { syncDrive } from "../../drive/sync.ts";
import { enablePush, type PushRefusal } from "../../pwa/push.ts";
import type { AppSelectOption } from "../app-select/app-select.ts";

import "../app-bottom-sheet/app-bottom-sheet.ts";
import "../app-combobox/app-combobox.ts";
import "../app-input/app-input.ts";
import "../app-icon/app-icon.ts";
import "../app-select/app-select.ts";
import "../app-checkbox/app-checkbox.ts";
import "../app-unit-select/app-unit-select.ts";

/**
 * Creating and editing an event.
 *
 * One sheet, whose fields come from the picked type's own `fields` list — a
 * care appointment (vet, farrier, dentist, osteopath) has a practitioner and
 * can record a repeat interval; a purchase has a merchant; a `workActivity`
 * type has the kind of work that was done; a type with none of those needs
 * none of it. The fields are on the `Category` rows `#categories` reads live,
 * so a type's shape and its label/icon/theme stay one row rather than two
 * tables that could drift.
 *
 * Setting `event` switches it to edit: same fields, same reader, prefilled
 * from the record and saved with `update` instead of `create`. A second form
 * would have been a second place for the per-type rules to drift.
 *
 * @fires sheet-close - No detail. Fired on dismissal and after a successful
 * save; the owner clears `open` in response.
 */
/** What the reminder box says when it had to untick itself. */
const PUSH_REFUSALS: Record<PushRefusal, string> = {
  "not-installed":
    "Installez l’application sur l’écran d’accueil pour recevoir des notifications.",
  denied: "Les notifications sont refusées dans les réglages de l’appareil.",
  unavailable: "Les notifications sont indisponibles pour le moment.",
};

@customElement("post-sheet")
export class PostSheet extends BaseElement {
  @property({ type: Boolean, reflect: true }) open = false;

  /** The record being edited, or `null` to create a new one. */
  @property({ attribute: false }) post: Post | null = null;

  /** `''` until a type is picked; the select is `required`, so submit is blocked. */
  @state() private type: string = "";
  /** Which `reveals` checkboxes are ticked, by field id. */
  @state() private revealed: Record<string, boolean> = {};
  /**
   * Keyed by control name; absent means that field is fine.
   *
   * A bare `string` key rather than a union of the schema's names, because the
   * schema is now built from the picked type's `fields` and has no compile-time
   * shape. What a union bought — a mistyped `this.errors.titel` failing to
   * compile — is bought instead by `fieldControls`, which is the only thing
   * that names a type's controls, for both the markup and the reader.
   */
  @state() private errors: Record<string, string> = {};
  @state() private saveError = "";
  /**
   * Raised before the save's first `await` and lowered when it fails or the
   * sheet closes, so a second tap on Enregistrer while the first is writing
   * adds nothing.
   */
  @state() private saving = false;
  /**
   * Why ticking "Créer une notification" was undone, by field id. A hint
   * rather than an `error`: an error would block the submit, and the post
   * itself is still worth saving without its reminder.
   */
  @state() private pushNotice: Record<string, string> = {};
  /** Files picked with "Ajouter un fichier", written with the post on save. */
  @state() private attachments: File[] = [];
  /**
   * The folder they go to, as the form's select says; `undefined` until the
   * user picks one, which means the folder her last attachment went to.
   */
  @state() private attachmentFolder: string | null | undefined = undefined;

  @query("form") private formEl?: HTMLFormElement;

  /** The form's key — see `#startFresh`. */
  #generation = 0;

  #horse = new LiveQuery(this, () => horsesRepo.getActive());

  /** The event-type catalogue — the type picker and every field's presence,
   * label and requiredness now come from here rather than a compile-time
   * table. */
  #categories = new LiveQuery<ResolvedCategory[]>(this, async () => {
    const types = await categoriesRepo.listEnabled();
    return FEATURES.reminders ? types : withoutReminders(types);
  });

  /**
   * The horse's own activities — same catalogue the week strip's quick day
   * sheet reads and writes (`activity-sheet.ts`), so a label typed in either
   * place shows up as a suggestion in the other.
   */
  /** What the post already has joined, listed above the new ones. */
  #attached = new LiveQuery<StoredDocument[]>(this, () =>
    this.post ? documentsRepo.listByPost(this.post.id) : [],
  );

  /** Where an attachment can be filed: the mirrored Drive folders. */
  #folders = new LiveQuery<DocumentFolder[]>(this, () =>
    documentFoldersRepo.list(),
  );

  #lastAttachmentFolder = new LiveQuery(this, () =>
    metaRepo.get<string | null>("attachmentFolderId"),
  );

  #customActivities = activeHorseQuery<ActivityItem[]>(
    this,
    (horseId) => activitiesRepo.listByHorse(horseId),
    [],
  );

  /**
   * The `customFields` key the *record's own* type uses for its activity —
   * not the currently selected type, so switching type mid-edit does not
   * change which value `#activityChoices`/`#renderActivity` reads back.
   * Falls back to `"activity"`, the id every seeded `tracksWork` type uses,
   * on the tick before the catalogue's `LiveQuery` settles.
   */
  get #recordActivityFieldId(): string {
    const recordType =
      this.post &&
      findCategory(this.#categories.value ?? [], this.post.categoryKey);
    return (
      (recordType && fieldWithRole(recordType, "workActivity")?.id) ??
      "activity"
    );
  }

  /**
   * The activities the combobox suggests — the built-ins, and the one on
   * the record being edited.
   *
   * The last is the one case that still bites: an activity whose catalogue
   * row has since been retired, or was never in the catalogue at all, is
   * still on the event, and without it here the field would open blank on a
   * session that plainly has one.
   *
   * Deliberately built-ins only otherwise — the horse's wider custom
   * catalogue used to fill this list too, but `#knownActivities` below is
   * where that still matters: it is what a freshly typed activity is checked
   * against before being added as a new row, so this field no longer
   * *offering* a custom activity doesn't mean retyping one creates a
   * duplicate.
   */
  get #activityChoices(): WorkActivity[] {
    const choices = activityChoices([]);
    const stored = this.post?.customFields[this.#recordActivityFieldId];
    const current = typeof stored === "string" ? stored : null;
    return current !== null && !choices.includes(current)
      ? [...choices, current]
      : choices;
  }

  /**
   * The built-ins plus the horse's whole custom catalogue — what a freshly
   * typed activity is checked against before it is saved as a new catalogue
   * row, so retyping an existing custom activity finds it instead of adding
   * a duplicate.
   */
  get #knownActivities(): WorkActivity[] {
    const custom = (this.#customActivities.value ?? []).map(
      (item) => item.label,
    );
    return activityChoices(custom);
  }

  static componentStyles = css`
    :host {
      display: contents;
    }

    /* Fields sit straight on the sheet background rather than each getting its
       own card — the ration sheet is the one that wants cards. Inputs are
       tinted a shade darker than the surface so they still read as recessed. */
    .post-form {
      display: flex;
      flex-direction: column;
      gap: var(--spacing-16);
      --app-input-background: var(--color-input-drawer);
      --app-select-background: var(--color-input-drawer);
      --app-select-border-color: transparent;
      --app-combobox-background: var(--color-input-drawer);
    }

    /* Height, deliberately, and it is the one place in this codebase that
       animates a layout property. There is no transform that substitutes: the
       sheet is bottom-anchored (\`inset: auto 0 0 0\`), so revealing this field
       moves the sheet's top edge and everything above it, and that motion IS
       the thing being explained. It is one wrapper with two children, run once
       per checkbox tap. \`interpolate-size: allow-keywords\` — set on \`:root\` in
       \`layers/reset.css\` and inherited in here through the host — is what lets
       \`auto\` interpolate; where it is unsupported the declaration is dropped
       and the field appears instantly, exactly as it does today. */
    .post-form__follow-up {
      display: flex;
      flex-direction: column;
      gap: var(--spacing-16);
      height: auto;
      /* So the select does not spill out of the wrapper mid-open. The clip
         margin leaves room for \`app-select\`'s focus ring, which sits at
         \`outline-offset: 2px\`. */
      overflow: clip;
      overflow-clip-margin: var(--spacing-4);
      transition: height var(--duration-medium) var(--easing-out);
    }

    /* Arrives with the space, not into it: without this the gap opens on an
       empty box and the field lands a beat later. */
    .post-form__follow-up app-select {
      transition: opacity var(--duration-medium) var(--easing-out);
    }

    @starting-style {
      .post-form__follow-up app-select {
        opacity: 0;
      }
    }

    /* The amount grows, the unit stays exactly as wide as "mL"/"kg"/"L" need —
       matching how the two read together in the mockup. */
    .post-form__quantity {
      display: flex;
      align-items: flex-end;
      gap: var(--spacing-16);
      background-color: var(--color-white);
      padding: var(--spacing-12);
      border-radius: var(--radius-16);

      app-input {
        background-color: var(--color-white);
        padding: 0;
        border-radius: var(--radius-16);
      }
    }

    .post-form__quantity app-input {
      flex: 1;
      min-width: 0;
    }

    /* The live region itself, always in the DOM and never hidden — see the note
       on render(). display:contents is what lets it be permanent without
       costing anything: an empty box here would still draw one of
       .post-form's gaps under the last field. */
    .post-form__error-region {
      display: contents;
    }

    .post-form__error {
      margin: 0;
      font-size: var(--font-size-sm);
      font-weight: 500;
      color: var(--color-danger);
    }

    .post-form__attachments {
      display: grid;
      gap: var(--spacing-12);
    }

    .post-form__files {
      display: grid;
      gap: var(--spacing-8);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .post-form__file {
      display: flex;
      align-items: center;
      gap: var(--spacing-8);
      min-height: 2.75rem;
      padding: 0 var(--spacing-12);
      border-radius: var(--radius-12);
      /* A card like the fields above it: the sheet's own background is
         --color-page. */
      background: var(--color-white);
    }

    .post-form__file-name {
      flex: 1;
      min-width: 0;
      font-weight: 600;
      /* File names have no spaces to break on. */
      overflow-wrap: anywhere;
    }

    .post-form__file-size {
      font-size: var(--font-size-sm);
      color: var(--color-brown-light);
    }

    .post-form__file-remove {
      appearance: none;
      display: grid;
      place-items: center;
      width: 2rem;
      height: 2rem;
      padding: 0;
      border: none;
      background: none;
      color: var(--color-brown-dark);
      cursor: pointer;
    }

    /* The dashed full-width button the design ends these forms with. */
    .post-form__attach {
      display: block;
      padding: var(--spacing-16);
      // border: 1px dashed var(--color-brown-light);
      border-radius: var(--radius-16);
      color: var(--color-brown-light);
      font-weight: 600;
      font-size: 0.813rem;
      text-align: center;
      cursor: pointer;
      background-image: url("data:image/svg+xml,%3csvg width='100%25' height='100%25' xmlns='http://www.w3.org/2000/svg'%3e%3crect width='100%25' height='100%25' fill='none' rx='16' ry='16' stroke='%23333' stroke-width='1' stroke-dasharray='4%2c 8' stroke-dashoffset='0' stroke-linecap='square'/%3e%3c/svg%3e");
    }

    .post-form__attach:focus-within {
      outline: var(--focus-ring);
      outline-offset: var(--focus-ring-offset);
    }

    .post-form__attach input {
      position: absolute;
      width: 1px;
      height: 1px;
      opacity: 0;
      pointer-events: none;
    }

    .post-form__submit {
      appearance: none;
      width: 100%;
      background: var(--color-brown-dark);
      color: var(--color-white);
      border: none;
      border-radius: var(--radius-8);
      padding: var(--spacing-12) var(--spacing-16);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }

    .post-form__submit:disabled {
      background: var(--color-brown-disabled);
      cursor: not-allowed;
    }
  `;

  /** The picked type, resolved from the live catalogue — `null` before one is
   * picked, or for the tick before the catalogue's `LiveQuery` settles. */
  get #type(): ResolvedCategory | null {
    return this.type
      ? (findCategory(this.#categories.value ?? [], this.type) ?? null)
      : null;
  }

  /**
   * Every opening starts from the stored record.
   *
   * In `willUpdate` rather than `render`, because `type` and `revealed`
   * decide *which fields exist* — assigning them during render would be a
   * write inside the render pass. Only on opening, not on a new `post`: an
   * owner's `LiveQuery` re-emitting mid-edit must not undo the user's picks.
   */
  protected willUpdate(changed: PropertyValues<this>) {
    if (changed.has("open") && this.open) this.#startFresh();
  }

  /**
   * Back to what `post` says — blank when creating — in both halves at once.
   *
   * The state-backed controls are assigned here. The plain inputs are
   * prefilled from `post` in the template, but Lit does not re-push a
   * `.value` that has not changed, so an abandoned or already-saved edit would
   * stay on screen; bumping `#generation`, the form's key, rebuilds them
   * instead.
   */
  #startFresh() {
    this.#generation += 1;
    this.type = this.post?.categoryKey ?? "";
    this.attachments = [];
    this.attachmentFolder = undefined;
    // Reads `post`, which a Dexie write does not signal.
    this.#attached.refresh();

    const recordType =
      this.post &&
      findCategory(this.#categories.value ?? [], this.post.categoryKey);
    // A checkbox opens ticked when the record stored something under it.
    this.revealed = Object.fromEntries(
      (recordType?.fields ?? [])
        .filter((field) => field.reveals?.length)
        .map((field) => [field.id, this.post?.customFields[field.id] != null]),
    );
    this.errors = {};
    this.saveError = "";
    this.pushNotice = {};
  }

  /**
   * One of the picked type's fields, drawn where its `fields` array puts it.
   *
   * The four blocks below used to be four lines in `render()`, in one sequence
   * every type shared — so a type could list Budget before its counterparty and
   * the form would still draw the counterparty first. A type's field list is
   * meant to be the single statement of what its form shows; this makes it the
   * statement of the order too, which was the half still written in the
   * template.
   *
   * `workActivity` is the one kind not drawn here: it doubles as the record's
   * title, so `render()` places it at the top of the form where `#renderTitle`
   * would otherwise be, rather than among the optional fields.
   */
  #renderField(field: CustomFieldDef): unknown {
    // No `default:` on purpose: every branch names a `FieldControl`, so adding
    // a control is a compile error here rather than a field that silently
    // renders as something else.
    switch (field.control) {
      case "checkbox":
        return this.#renderCheckbox(field);
      case "combobox":
        return this.#renderCombobox(field);
      case "select":
        return this.#renderSelect(field);
      case "money":
      case "number":
      case "date":
      case "time":
      case "text":
        return this.#renderInput(field);
    }
  }

  // `select-change` / `checkbox-change`, not the native `change`: that one is
  // `composed: false` and never leaves the field's shadow root.
  #onTypeChange = (event: CustomEvent<{ value: string }>) => {
    this.type = event.detail.value;
    // Leaving a type that offers a follow-up takes it with it, so a hidden
    // checkbox can't smuggle an interval onto another type.
    // Leaving a type takes its revealed state with it, so a hidden checkbox
    // cannot smuggle a value onto another type.
    const ids = new Set((this.#type?.fields ?? []).map((field) => field.id));
    this.revealed = Object.fromEntries(
      Object.entries(this.revealed).filter(([id]) => ids.has(id)),
    );
  };

  /**
   * Closes and tells the owner, once. Bound to the inner bottom sheet's own
   * `sheet-close`, which is composed and would otherwise reach the owner too,
   * as a second one — hence the `stopPropagation` and the `open` guard, the
   * same shape as `activity-sheet`'s.
   */
  #close = (event?: Event) => {
    event?.stopPropagation();
    if (!this.open) return;

    this.open = false;
    this.dispatchEvent(
      new CustomEvent("sheet-close", { bubbles: true, composed: true }),
    );
  };

  /**
   * Reads the form and hands the answers to `postsService.savePost`.
   *
   * The reading is type-independent — `EVENT_SCHEMA` covers every field any
   * type's fields can call for, and one the current type omits arrives absent,
   * which each parser already reads as blank. The picked type is consulted for
   * two things here, and only because they cannot be deferred: `type`'s
   * whitelist depends on the live catalogue, which does not exist at module
   * scope, and on a `workActivity` type the activity is required and Nom is
   * not — the one case where that pair is reversed — so both parsers have to
   * be chosen before the type is read back.
   *
   * Everything the type decides on the way *out* — which field a counterparty
   * lands in, whether a follow-up or an activity may be written at all, what
   * an edit carries over — is the service's, and it re-derives the fields from
   * the type actually being saved. This component composed the record itself
   * until then, which put ~50 lines of what an event *is* inside a dialog and
   * left them reachable only from a browser suite.
   */
  #onSubmit = async (submitEvent: SubmitEvent) => {
    submitEvent.preventDefault();
    if (this.saving) return;

    const horse = this.#horse.value;
    if (!horse) {
      this.saveError = "Aucun cheval sélectionné.";
      return;
    }

    const types = this.#categories.value ?? [];
    const type = this.#type;
    const activityField = type
      ? fieldWithRole(type, "workActivity")
      : undefined;
    const priorChoices = this.#knownActivities;

    const result = readCategoryForm(
      submitEvent.target as HTMLFormElement,
      // The live catalogue's keys, so the picker cannot submit a type that has
      // since been switched off or deleted.
      types.map((candidate) => candidate.key),
      // The picked type's own list *is* the form — Nom, Date and Note included —
      // which is why `travail`, whose combobox doubles as a Nom, is never asked
      // for one.
      type?.fields ?? [],
    );

    if (!result.ok) {
      this.errors = result.errors;
      void this.#focusFirstError();
      return;
    }

    const resolvedType = findCategory(types, result.categoryKey)!;

    // The rules no single control can check — an amount without its unit, an
    // end date before its start — against the type actually being saved rather
    // than whichever one the form last drew.
    const crossErrors = crossFieldErrors(resolvedType, result.values);
    if (Object.keys(crossErrors).length > 0) {
      this.errors = { ...this.errors, ...crossErrors };
      void this.#focusFirstError();
      return;
    }

    const answers = foldAnswers(resolvedType, result.values);

    const attachments = resolvedType.acceptsAttachments ? this.attachments : [];
    const folderId = this.#attachmentFolderId;

    this.saving = true;
    try {
      await postsService.savePost({
        horseId: horse.id,
        existing: this.post,
        type: resolvedType,
        input: { type: result.categoryKey, values: answers },
        attachments: { files: attachments, folderId },
      });
    } catch (error: unknown) {
      this.saveError = errorMessage(error, "Enregistrement impossible.");
      this.saving = false;
      return;
    }

    // A freshly typed activity — one `priorChoices` didn't already know —
    // joins the horse's catalogue, so it shows up as a suggestion next time
    // here and as a chip on the week strip, exactly as if it had been added
    // from there instead. Only a suggestion: the post is saved, and failing
    // here would leave the sheet open for an Enregistrer that writes it twice.
    const activity = activityField ? answers[activityField.id] : null;
    if (
      typeof activity === "string" &&
      activity !== "" &&
      !matchActivity(activity, priorChoices)
    ) {
      await activitiesRepo
        .add({ horseId: horse.id, label: activity })
        .catch((error: unknown) =>
          console.error("Activité non ajoutée au catalogue", error),
        );
    }

    // Remembered for the next form, and sent to the Drive now rather than at
    // the next foreground return. Neither can fail the save: the files are
    // already on the device with the post.
    if (attachments.length > 0) {
      void metaRepo.set("attachmentFolderId", folderId).catch(() => {});
      void syncDrive(true);
    }

    // Lowered only now: until the sheet closes, Enregistrer must not write
    // the post a second time.
    this.saving = false;
    this.#close();
  };

  /**
   * Moves to the first field the form reader rejected.
   *
   * Showing the messages is not this method's job and no longer needs to be:
   * setting `errors` sets each field's `error`, and `FormControl.setExternalError`
   * treats an app-supplied message as something to display at once rather than
   * something waiting on the user's turn. This form is `novalidate` — it has to
   * be, the reader in `forms.ts` owns the rules — so nothing else was ever going
   * to reveal them, and for a while nothing did: the submit button appeared to
   * do nothing at all.
   *
   * Focus is what remains, and it is what replaces the per-field `role="alert"`
   * this used to rely on. An assertive region on every field announces on every
   * blur; focusing the offending field announces its label, its state and its
   * message, in that order, and only when it matters.
   *
   * The `await` is for the fields' `error` to have reached them — they are
   * rendered from this element's own update, so it has to land first.
   */
  async #focusFirstError() {
    await this.updateComplete;

    // Document order, which is the only order that means anything here: the
    // keys of `errors` come out in schema order, and the schema does not match
    // the layout — `counterparty` is declared after `amountCents` but always
    // rendered above it. `querySelector` answers with the first
    // match in tree order, so the DOM settles the question for free and the two
    // orders can never drift again. `delegatesFocus` lands on the native
    // control inside the field's shadow root.
    const selector = Object.keys(this.errors)
      .map((name) => `[name="${name}"]`)
      .join(",");
    if (selector) this.formEl?.querySelector<HTMLElement>(selector)?.focus();
  }

  /**
   * The type picker's options: roots alphabetically, each one that has
   * children followed by them inside a native `<optgroup>`.
   *
   * The parent appears as the first option *inside its own group*, because a
   * parent is a selectable type like any other — an event can be filed under
   * `Santé` without picking which kind. Putting it above the group instead
   * would read as a separate entry that happens to share a name with the
   * heading below it.
   *
   * A catalogue with no children yields no `group` at all, so this is the same
   * flat list `byLabel` produced before types could nest.
   */
  #typeOptions(): AppSelectOption[] {
    const catalogue = this.#categories.value ?? [];

    return byLabel(rootsOf(catalogue)).flatMap((root) => {
      const children = byLabel(childrenOf(catalogue, root.id));
      if (children.length === 0) {
        return [{ value: root.key, label: root.label }];
      }

      return [root, ...children].map((type) => ({
        value: type.key,
        label: type.label,
        group: root.label,
      }));
    });
  }

  render() {
    const type = this.#type;
    const options = this.#typeOptions();
    const event = this.post;

    // `.post-form__error-region` is mounted with the form and never hidden —
    // only its contents change. A live region has to be in the accessibility
    // tree *before* what is inside it changes, and `hidden` (like `display:
    // none`) takes it back out, so toggling one is indistinguishable from
    // inserting a fully-formed `role="alert"` element: typically announced as
    // nothing at all. Same shape as `app-update-toast`'s `.toast-region`.
    //
    // This is the one assertive region in the sheet. The fields themselves
    // carry no live-region role: their message reaches the user through
    // `aria-describedby`, read on focus, and `#focusFirstError` below puts them
    // on the field that has one.
    return html`
      <app-bottom-sheet
        heading=${event ? "Modifier l’évènement" : "Nouvel évènement"}
        description=${
          event
            ? "Mettre à jour les informations"
            : "Ajouter un soin, une séance ou un achat"
        }
        .open=${this.open}
        @sheet-close=${this.#close}
      >
        ${keyed(
          this.#generation,
          html`<form
            id="post-form"
            class="post-form"
            novalidate
            @submit=${this.#onSubmit}
          >
            <app-select
              label="Type"
              name="type"
              placeholder="Choisir un type"
              .options=${options}
              .value=${this.type}
              .error=${this.errors.type ?? ""}
              required
              @select-change=${this.#onTypeChange}
            ></app-select>

            ${
              /* The whole form, in the order the type's own `fields` array lists
               it. Nothing else is drawn: Nom, Date and Note are rows in that
               array like any other, which is what lets a type state its entire
               form in one place — save the notification's Heure, which
               formFieldsOf adds when the form has no Heure de début row. */
              type
                ? repeat(
                    formFieldsOf(type.fields),
                    (field) => field.id,
                    (field) => this.#renderField(field),
                  )
                : nothing
            }
            ${
              FEATURES.documents && type?.acceptsAttachments
                ? this.#renderAttachments()
                : nothing
            }

            <div class="post-form__error-region" role="alert">
              ${this.saveError ? html`<p class="post-form__error">${this.saveError}</p>` : nothing}
            </div>
          </form>`,
        )}

        <button
          slot="footer"
          class="post-form__submit pressable"
          type="submit"
          form="post-form"
          ?disabled=${this.#horse.value === undefined || this.saving}
          aria-busy=${this.saving}
        >
          Enregistrer
        </button>
      </app-bottom-sheet>
    `;
  }

  /** The picked folder, or the last one used while it still exists. */
  get #attachmentFolderId(): string | null {
    const folders = this.#folders.value ?? [];
    const wanted =
      this.attachmentFolder !== undefined
        ? this.attachmentFolder
        : (this.#lastAttachmentFolder.value ?? null);
    return wanted !== null && folders.some(({ id }) => id === wanted)
      ? wanted
      : null;
  }

  /**
   * "Ajouter un fichier", on the types that take files (`acceptsAttachments`):
   * what the post already has, what was just picked, and where it will be
   * filed in the Drive.
   *
   * A label around a hidden file input rather than a button that clicks one:
   * iOS opens its picker (Prendre une photo, Photothèque, Choisir un fichier)
   * only from a real user activation, and a label's is one. `image/heic` is
   * left out on purpose, so iOS hands a photo over as JPEG.
   */
  #renderAttachments() {
    const attached = this.#attached.value ?? [];
    const folders = this.#folders.value ?? [];

    return html`
      <div class="post-form__attachments">
        ${
          attached.length + this.attachments.length > 0
            ? html`<ul class="post-form__files">
                ${attached.map(
                  (doc) => html`<li class="post-form__file">
                    <span class="post-form__file-name">${doc.name}</span>
                    <span class="post-form__file-size"
                      >${formatFileSize(doc.size)}</span
                    >
                  </li>`,
                )}
                ${this.attachments.map(
                  (file, index) => html`<li class="post-form__file">
                    <span class="post-form__file-name">${file.name}</span>
                    <span class="post-form__file-size"
                      >${formatFileSize(file.size)}</span
                    >
                    <button
                      class="post-form__file-remove pressable"
                      type="button"
                      aria-label=${`Retirer ${file.name}`}
                      @click=${() => {
                        this.attachments = this.attachments.filter(
                          (_, other) => other !== index,
                        );
                      }}
                    >
                      <app-icon icon="close"></app-icon>
                    </button>
                  </li>`,
                )}
              </ul>`
            : nothing
        }
        ${
          this.attachments.length > 0 && folders.length > 0
            ? html`<app-select
                label="Dossier"
                .options=${folderOptions(folders)}
                .value=${this.#attachmentFolderId ?? ""}
                @select-change=${(event: CustomEvent<{ value: string }>) => {
                  this.attachmentFolder = event.detail.value || null;
                }}
              ></app-select>`
            : nothing
        }
        <label class="post-form__attach pressable">
          Ajouter un fichier
          <input
            type="file"
            multiple
            accept="application/pdf,image/jpeg,image/png"
            @change=${(event: Event) => {
              const input = event.target as HTMLInputElement;
              this.attachments = [...this.attachments, ...(input.files ?? [])];
              input.value = "";
            }}
          />
        </label>
      </div>
    `;
  }

  /**
   * Whatever the record stored for this field, as text.
   *
   * The four base rows read their `Post` column rather than the bag —
   * they are fields in the type's array like any other, but they are not
   * `customFields` entries. A new event's date opens on today: every other
   * control — Nom and Note included — opens blank unless its field carries a
   * `defaultValue`, but a date picker with nothing in it is a field the user
   * has to fill in to say "now".
   *
   * `defaultValue` only ever applies to a *new* event (`event` undefined) —
   * editing an existing one always shows what's actually stored, including a
   * field the user genuinely left empty.
   */
  #stored(field: CustomFieldDef): string {
    const event = this.post;
    const fallback = event ? "" : (field.defaultValue?.toString() ?? "");
    if (field.id === "title") return event?.title ?? fallback;
    if (field.id === "notes") return event?.notes ?? fallback;
    if (field.id === "date") return event?.date ?? todayISO();
    if (field.id === "time") return event?.time ?? "";

    const value = event?.customFields[field.id];
    if (value !== null && value !== undefined) return String(value);
    return event ? "" : (field.defaultValue?.toString() ?? "");
  }

  /**
   * `text`, `number`, `money`, `date` and `time` — one `app-input`, configured from the
   * field rather than from its id.
   *
   * A `units` field draws a second control beside it: the amount and the unit
   * are one value, stored concatenated, so they are one field here too.
   */
  #renderInput(field: CustomFieldDef) {
    const numeric = field.control === "money" || field.control === "number";
    const event = this.post;
    const split = field.units
      ? splitUnitValue(
          event?.customFields[field.id] ??
            (event ? undefined : field.defaultValue),
        )
      : null;

    const input = html`
      <app-input
        flat
        label=${field.label}
        name=${field.id}
        type=${
          field.control === "date" || field.control === "time"
            ? field.control
            : "text"
        }
        inputmode=${numeric ? "decimal" : nothing}
        ${
          /* An empty `pattern` attribute is a pattern that matches only the
              empty string, so it must be absent rather than blank on a text
              field — with it, anything the user types is invalid. */ ""
        }
        pattern=${numeric ? "[0-9]+([.,][0-9]+)?" : nothing}
        suffix=${field.suffix ?? nothing}
        .value=${
          split
            ? split.amount
            : field.control === "money"
              ? this.#storedAmount(field)
              : this.#stored(field)
        }
        .error=${this.errors[field.id] ?? ""}
        ?required=${field.required}
      ></app-input>
    `;

    if (!field.units) return input;

    return html`
      <div class="post-form__quantity">
        ${input}
        <app-unit-select
          label="Unités"
          name=${unitNameOf(field)}
          .options=${field.units.map((unit) => ({ value: unit, label: unit }))}
          .value=${split?.unit ?? ""}
          .error=${this.errors[unitNameOf(field)] ?? ""}
        ></app-unit-select>
      </div>
    `;
  }

  /** Cents are stored as an integer and shown as a decimal. */
  #storedAmount(field: CustomFieldDef): string {
    const event = this.post;
    const value =
      event?.customFields[field.id] ?? (event ? undefined : field.defaultValue);
    return typeof value === "number" ? String(fromCents(value)) : "";
  }

  /**
   * A checkbox, plus whatever it reveals while ticked.
   *
   * The revealed fields are the same `#renderField` as any other, so a
   * checkbox can hang a select, an input or another checkbox off itself
   * without this method knowing which.
   */
  #renderCheckbox(field: CustomFieldDef) {
    const on = this.revealed[field.id] ?? this.#stored(field) !== "";

    return html`
      <div class="post-form__follow-up">
        <app-checkbox
          label=${field.label}
          name=${field.id}
          ?checked=${on}
          help-text=${this.pushNotice[field.id] ?? ""}
          @checkbox-change=${(event: CustomEvent<{ checked: boolean }>) => {
            this.revealed = {
              ...this.revealed,
              [field.id]: event.detail.checked,
            };
            if (field.role === "reminder" && event.detail.checked) {
              void this.#enableReminder(field.id);
            }
          }}
        ></app-checkbox>
        ${
          on
            ? repeat(
                field.reveals ?? [],
                (child) => child.id,
                (child) => this.#renderField(child),
              )
            : nothing
        }
      </div>
    `;
  }

  /**
   * Subscribes this device to push as the reminder box is ticked — the tap is
   * the user gesture iOS requires for the permission prompt. Refused, the box
   * unticks itself and says why, so a reminder that can never arrive is not
   * saved as if it would.
   */
  async #enableReminder(fieldId: string) {
    this.pushNotice = { ...this.pushNotice, [fieldId]: "" };
    const refusal = await enablePush();
    if (!refusal) return;
    this.revealed = { ...this.revealed, [fieldId]: false };
    this.pushNotice = { ...this.pushNotice, [fieldId]: PUSH_REFUSALS[refusal] };
  }

  /** A closed list. */
  #renderSelect(field: CustomFieldDef) {
    return html`
      <app-select
        label=${field.label}
        name=${field.id}
        .options=${field.options ?? []}
        .value=${this.#selectValue(field)}
        .error=${this.errors[field.id] ?? ""}
        ?required=${field.required}
      ></app-select>
    `;
  }

  /**
   * The value a revealed select opens on — what the record stored if it is one
   * of the options, else the first, so the control is never blank while its
   * checkbox is ticked.
   */
  #selectValue(field: CustomFieldDef): string {
    const options = field.options ?? [];
    const parent = this.#type?.fields.find((one) =>
      one.reveals?.some((child) => child.id === field.id),
    );
    const stored = parent ? this.#stored(parent) : this.#stored(field);
    return options.some((option) => option.value === stored)
      ? stored
      : (options[0]?.value ?? "");
  }

  /**
   * An open list — the options plus, when the field asks for them, suggestions
   * from a live catalogue. Typing something in neither has to work: that is
   * what separates this from `select`.
   */
  #renderCombobox(field: CustomFieldDef) {
    const options =
      field.suggestions === "activities"
        ? this.#activityChoices.map((activity) => ({
            value: activity,
            label: formatWorkActivity(activity),
          }))
        : (field.options ?? []);

    return html`
      <app-combobox
        flat
        label=${field.label}
        name=${field.id}
        placeholder="Choisir ou ajouter"
        .options=${options}
        .value=${this.#stored(field)}
        .error=${this.errors[field.id] ?? ""}
        ?required=${field.required}
      ></app-combobox>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "post-sheet": PostSheet;
  }
}
