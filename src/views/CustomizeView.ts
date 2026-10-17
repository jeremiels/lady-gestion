import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { appHref } from "../commons/base-path.ts";
import { LightElement } from "../commons/base-element.ts";
import { confirmDialog } from "../commons/confirm-dialog.ts";
import { CoverUrl } from "../commons/controllers/cover-url.ts";
import { Today } from "../commons/controllers/today.ts";
import { toCoverBlob } from "../commons/cover-image.ts";
import { goBackOutOf } from "../commons/navigation.ts";
import {
  CUSTOMIZE_TABS,
  customizeTabPath,
  isCustomizePath,
  type CustomizeTab,
} from "../commons/sections.ts";
import {
  LiveQuery,
  activeHorseQuery,
  categoriesRepo,
  categoriesService,
  errorMessage,
  horsesRepo,
  horsesService,
  metaRepo,
  postsRepo,
  profileRepo,
  rationsRepo,
  rationsService,
  readForm,
  text,
  type ResolvedCategory,
} from "../data/index.ts";
import { displayProfile } from "../data/account.ts";
import type { RationItem } from "../data/types.ts";
import { backupToDrive } from "../drive/backup.ts";
import type {
  CategoryDeleteDetail,
  CategoryToggleDetail,
} from "../components/customize-categories/customize-categories.ts";
import {
  HORSE_COVER_FIELD,
  type HorseFieldErrors,
  type HorseSubmitDetail,
} from "../components/customize-horse/customize-horse.ts";
import type { SubnavItem } from "../components/app-subnav/app-subnav.ts";
import type {
  RationAddDetail,
  RationAddErrors,
} from "../components/customize-ration/customize-ration.ts";
import type { RationRowDetail } from "../components/horse-ration/horse-ration.ts";
import type { RationSubmitDetail } from "../components/ration-sheet/ration-sheet.ts";
import {
  PROFILE_FIELDS,
  type ProfileFieldErrors,
  type ProfileSubmitDetail,
} from "../components/customize-profile/customize-profile.ts";

import "../components/app-icon/app-icon.ts";
import "../components/ration-sheet/ration-sheet.ts";
import "../components/app-subnav/app-subnav.ts";
import "../components/customize-profile/customize-profile.ts";
import "../components/customize-ration/customize-ration.ts";
import "../components/customize-categories/customize-categories.ts";
import "../components/customize-horse/customize-horse.ts";

/** Where Retour lands when nothing preceded the section — a cold deep link. */
const PROFILE = "/profile";

const PROFILE_SCHEMA = {
  [PROFILE_FIELDS.firstName]: text({ required: true, maxLength: 80 }),
  [PROFILE_FIELDS.lastName]: text({ maxLength: 80 }),
  [PROFILE_FIELDS.email]: text({ required: true, maxLength: 254 }),
};

/** What `#write` answers when the write failed, whatever it would have returned. */
const FAILED = Symbol("failed");

/**
 * Personnaliser mon interface, and the container for its sub-pages — the same
 * split as `HorseView`: the tab is the URL, handed down by the route table;
 * this owns the query and the save, the tabs are presentational.
 */
@customElement("customize-view")
export class CustomizeView extends LightElement {
  /** Re-renders when the day turns, so the today passed below moves with it. */
  #today = new Today(this);

  @property({ attribute: false }) tab: CustomizeTab = CUSTOMIZE_TABS[0].id;

  @state() private profileErrors: ProfileFieldErrors = {};
  @state() private profileStatus = "";

  @state() private horseErrors: HorseFieldErrors = {};
  @state() private horseStatus = "";

  @state() private rationErrors: RationAddErrors = {};
  @state() private rationSheetOpen = false;
  /**
   * The line the edit sheet was last opened on. Kept after closing so the sheet
   * does not empty while it animates out.
   */
  @state() private rationToEdit: RationItem | null = null;
  @state() private rationEditErrors: RationAddErrors = {};
  /** The line waiting on the delete confirmation, or `null` when it is closed. */
  @state() private rationToDelete: RationItem | null = null;
  @state() private categoryDeleteOpen = false;
  /**
   * The category the delete dialog was last opened on, with how many posts
   * are filed under it — which decides what the dialog offers. Kept after
   * closing so the dialog does not change while it animates out.
   */
  @state() private categoryToDelete: {
    category: ResolvedCategory;
    posts: number;
  } | null = null;
  /** The last write that failed, in the panel's alert region; `''` when none. */
  @state() private actionError = "";
  /** Set while "Ajouter un produit" is saving, so a second tap adds nothing. */
  #addingRation = false;

  #profile = new LiveQuery(this, () => profileRepo.get());
  #horse = new LiveQuery(this, () => horsesRepo.getActive());
  #cover = new CoverUrl(this);
  #rations = activeHorseQuery<RationItem[]>(
    this,
    (horseId) => rationsRepo.listByHorse(horseId),
    [],
  );

  /** Every category, switched off or not — the one list that shows both. */
  #categories = new LiveQuery(this, () => categoriesRepo.listResolved());

  // Out of the whole section, like HorseView, rather than to a fixed link:
  // every tab switch pushes an entry, and a pushed `/profile` would have
  // Profil's own Retour step back into this page, endlessly.
  #goBack = () => goBackOutOf(isCustomizePath, PROFILE);

  protected willUpdate(changed: PropertyValues<this>) {
    // A message belongs to the visit it answered: back on a tab later, an old
    // "Modifications enregistrées." or a stale error would describe nothing
    // on screen.
    if (!changed.has("tab")) return;
    this.actionError = "";
    this.profileStatus = "";
    this.profileErrors = {};
    this.horseStatus = "";
    this.horseErrors = {};
    this.rationErrors = {};
  }

  /**
   * Runs one write and answers its result, or `FAILED` after showing why in
   * the panel's alert region — so a handler reports success only on one.
   */
  async #write<T>(
    fallback: string,
    write: () => Promise<T>,
  ): Promise<T | typeof FAILED> {
    this.actionError = "";
    try {
      return await write();
    } catch (error: unknown) {
      this.actionError = errorMessage(error, fallback);
      return FAILED;
    }
  }

  #onCategoryToggle = async (event: CustomEvent<CategoryToggleDetail>) => {
    const { id, enabled } = event.detail;
    const saved = await this.#write("Modification impossible.", () =>
      categoriesRepo.setEnabled(id, enabled),
    );
    // The switch already moved under the finger. Re-reading hands the list a
    // new array, and its `live()` binding puts the switch back where the
    // database says it is.
    if (saved === FAILED) this.#categories.refresh();
  };

  #onCategoryDelete = async (event: CustomEvent<CategoryDeleteDetail>) => {
    const category = this.#categories.value?.find(
      (type) => type.id === event.detail.id,
    );
    if (!category) return;
    const posts = await this.#write("Suppression impossible.", () =>
      postsRepo.countByCategory(category.key),
    );
    if (posts === FAILED) return;
    this.categoryToDelete = { category, posts };
    this.categoryDeleteOpen = true;
  };

  #closeCategoryDelete = () => {
    this.categoryDeleteOpen = false;
  };

  /**
   * Deletes a category no post is filed under; switches off one that has
   * posts, which hides it and them without erasing anything — the dialog only
   * offers that much. `deleteCategory` checks again, in its own transaction,
   * for a post filed since the dialog opened.
   */
  #confirmCategoryDelete = async () => {
    const target = this.categoryToDelete;
    this.categoryDeleteOpen = false;
    if (!target) return;
    const { category, posts } = target;

    if (posts > 0) {
      await this.#write("Modification impossible.", () =>
        categoriesRepo.setEnabled(category.id, false),
      );
      return;
    }
    const deleted = await this.#write("Suppression impossible.", () =>
      categoriesService.deleteCategory(category.id),
    );
    if (deleted === false) {
      this.actionError =
        "Des évènements utilisent cette catégorie : elle ne peut plus être supprimée.";
    }
  };

  #onProfileSubmit = async (event: CustomEvent<ProfileSubmitDetail>) => {
    this.profileStatus = "";
    const result = readForm(event.detail.data, PROFILE_SCHEMA);
    if (!result.ok) {
      this.profileErrors = result.errors;
      return;
    }

    this.profileErrors = {};
    const saved = await this.#write("Enregistrement impossible.", () =>
      profileRepo.save(result.value),
    );
    if (saved !== FAILED) this.profileStatus = "Modifications enregistrées.";
  };

  /**
   * Saves the card and, when a photo was picked, the cover with it. The photo
   * is resized before anything is written, so one that cannot be read fails
   * the save whole rather than after the fields went in.
   */
  #onHorseSubmit = async (event: CustomEvent<HorseSubmitDetail>) => {
    const horse = this.#horse.value;
    if (!horse) return;

    const { form } = event.detail;
    const picked = new FormData(form).get(HORSE_COVER_FIELD);

    this.horseStatus = "";
    const result = await this.#write("Enregistrement impossible.", async () => {
      const cover =
        picked instanceof File && picked.size > 0
          ? await toCoverBlob(picked)
          : null;
      const saved = await horsesService.saveHorseProfile(horse, form);
      if (saved.ok && cover) {
        await metaRepo.setHorseCover(horse.id, cover);
        // Its copy in her Drive, now rather than at the next return to the app.
        void backupToDrive();
      }
      return saved;
    });
    if (result === FAILED) return;
    if (!result.ok) {
      this.horseErrors = result.errors;
      return;
    }

    this.horseErrors = {};
    this.horseStatus = "Modifications enregistrées.";
  };

  #onRationAdd = async (event: CustomEvent<RationAddDetail>) => {
    const horse = this.#horse.value;
    if (!horse || this.#addingRation) return;

    const { form } = event.detail;
    this.#addingRation = true;
    const result = await this.#write("Ajout impossible.", () =>
      rationsService.addRation(horse.id, form),
    );
    this.#addingRation = false;
    if (result === FAILED) return;
    if (!result.ok) {
      this.rationErrors = result.errors;
      return;
    }

    this.rationErrors = {};
    form.reset();
  };

  #onRationEdit = (event: CustomEvent<RationRowDetail>) => {
    this.rationEditErrors = {};
    this.rationToEdit =
      this.#rations.value?.find((ration) => ration.id === event.detail.id) ??
      null;
    this.rationSheetOpen = this.rationToEdit !== null;
  };

  #closeRationSheet = () => {
    this.rationSheetOpen = false;
  };

  /**
   * Hands the sheet's form to `rationsService.updateRation`, against the line
   * the sheet was opened on. A failed parse leaves the sheet open with its
   * errors; a failed write closes it, so the reason — shown in the panel — is
   * not hidden behind it.
   */
  #onRationSubmit = async (event: CustomEvent<RationSubmitDetail>) => {
    const ration = this.rationToEdit;
    if (!ration) return;

    const result = await this.#write("Enregistrement impossible.", () =>
      rationsService.updateRation(ration, event.detail.form),
    );
    if (result !== FAILED && !result.ok) {
      this.rationEditErrors = result.errors;
      return;
    }

    this.rationSheetOpen = false;
  };

  #onRationDelete = (event: CustomEvent<RationRowDetail>) => {
    this.rationToDelete =
      this.#rations.value?.find((ration) => ration.id === event.detail.id) ??
      null;
  };

  #closeDeleteModal = () => {
    this.rationToDelete = null;
  };

  #confirmRationDelete = async () => {
    const ration = this.rationToDelete;
    this.rationToDelete = null;
    if (ration) {
      await this.#write("Suppression impossible.", () =>
        rationsRepo.remove(ration.id),
      );
    }
  };

  render() {
    return html`
      <section class="customize-view">
        <header class="customize-view__header">
          <button
            class="customize-view__back pressable pressable--small"
            type="button"
            aria-label="Retour"
            @click=${this.#goBack}
          >
            <app-icon icon="chevronLeft"></app-icon>
          </button>
          <h1 class="page-title" tabindex="-1">Personnaliser mon interface</h1>
        </header>
        <app-subnav
          label="Sections de personnalisation"
          .items=${this.#subnavItems()}
        ></app-subnav>
        <div class="customize-view__panel">${this.#renderTab()}</div>
        <!-- Always mounted, so a failure is announced when its text lands. -->
        <div class="customize-view__error-region" role="alert">
          ${
            this.actionError
              ? html`<p class="customize-view__error">${this.actionError}</p>`
              : nothing
          }
        </div>
      </section>
    `;
  }

  #subnavItems(): SubnavItem[] {
    return CUSTOMIZE_TABS.map((tab) => ({
      href: appHref(customizeTabPath(tab.id)),
      label: tab.label,
      current: tab.id === this.tab,
    }));
  }

  #renderTab() {
    switch (this.tab) {
      case "profil":
        return html`<customize-profile
          .profile=${displayProfile(this.#profile.value)}
          .errors=${this.profileErrors}
          status=${this.profileStatus}
          @profile-submit=${this.#onProfileSubmit}
        ></customize-profile>`;
      case "ration":
        return this.#renderRation();
      case "categories":
        return this.#renderCategories();
      case "cheval":
        return html`<customize-horse
          .horse=${this.#horse.value ?? null}
          .cover=${this.#cover.for(this.#horse.value?.id) ?? null}
          .errors=${this.horseErrors}
          status=${this.horseStatus}
          @horse-submit=${this.#onHorseSubmit}
        ></customize-horse>`;
    }
  }

  #renderCategories() {
    const target = this.categoryToDelete;
    const open = this.categoryDeleteOpen;
    const posts = target?.posts ?? 0;
    const label = target?.category.label ?? "";
    const filed = `${posts} évènement${posts > 1 ? "s sont rangés" : " est rangé"} dans « ${label} ».`;

    return html`
      <customize-categories
        .categories=${this.#categories.value ?? []}
        @category-toggle=${this.#onCategoryToggle}
        @category-delete=${this.#onCategoryDelete}
      ></customize-categories>
      ${
        posts === 0
          ? confirmDialog({
              heading: "Supprimer la catégorie ?",
              description: `« ${label} » et son formulaire seront supprimés.`,
              open,
              cancel: "Annuler",
              confirm: "Supprimer",
              onCancel: this.#closeCategoryDelete,
              onConfirm: this.#confirmCategoryDelete,
            })
          : target?.category.enabled
            ? confirmDialog({
                heading: "Impossible de supprimer la catégorie",
                description: filed,
                lines: [
                  "Désactivée, elle est masquée partout avec ses évènements, sans rien effacer.",
                ],
                open,
                cancel: "Annuler",
                confirm: "Désactiver",
                onCancel: this.#closeCategoryDelete,
                onConfirm: this.#confirmCategoryDelete,
              })
            : confirmDialog({
                heading: "Impossible de supprimer la catégorie",
                description: filed,
                lines: [
                  "Elle est déjà désactivée : elle et ses évènements sont masqués partout.",
                ],
                open,
                cancel: "Fermer",
                onCancel: this.#closeCategoryDelete,
              })
      }
    `;
  }

  #renderRation() {
    const rations = this.#rations.value ?? [];
    const toDelete = this.rationToDelete;

    return html`
      <customize-ration
        .rations=${rations}
        .today=${this.#today.value}
        .errors=${this.rationErrors}
        @ration-add=${this.#onRationAdd}
        @ration-edit=${this.#onRationEdit}
        @ration-delete=${this.#onRationDelete}
      ></customize-ration>
      <ration-sheet
        .open=${this.rationSheetOpen}
        .ration=${this.rationToEdit}
        .errors=${this.rationEditErrors}
        @ration-submit=${this.#onRationSubmit}
        @sheet-close=${this.#closeRationSheet}
      ></ration-sheet>
      ${confirmDialog({
        heading: "Supprimer le produit ?",
        description: toDelete
          ? `« ${toDelete.label} » sera retiré de la ration.`
          : "",
        open: toDelete !== null,
        cancel: "Annuler",
        confirm: "Supprimer",
        onCancel: this.#closeDeleteModal,
        onConfirm: this.#confirmRationDelete,
      })}
    `;
  }
}
