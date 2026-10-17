import { css, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { live } from "lit/directives/live.js";
import { BaseElement } from "../../commons/base-element.ts";
import { appHref } from "../../commons/base-path.ts";
import { customizeFormStyles } from "../../commons/customize-form.styles.ts";
import { categoryEditorPath } from "../../commons/sections.ts";
import { byOrder, type ResolvedCategory } from "../../data/categories.ts";

import "../app-icon/app-icon.ts";
import "../app-switch/app-switch.ts";

export type CategoryToggleDetail = { id: string; enabled: boolean };
export type CategoryDeleteDetail = { id: string };

/**
 * The Catégories tab of Personnaliser mon interface: every category, one row
 * each — its label, a switch, a pencil opening it in the form builder and a
 * trash — under "Nouvelle catégorie".
 *
 * Flat on purpose, children listed at the same level as their parent: a
 * parent's switch does not reach its children, so a tree would suggest a
 * cascade that does not exist. Switching one off hides it, and every post
 * filed under it, from the whole UI; nothing is deleted.
 *
 * Presentational — the owning view holds the catalogue, writes the flag and
 * asks before a deletion.
 *
 * @fires category-toggle - `{ id, enabled }`.
 * @fires category-delete - `{ id }`, a row's trash was tapped.
 */
@customElement("customize-categories")
export class CustomizeCategories extends BaseElement {
  /** The whole resolved catalogue, disabled rows included. */
  @property({ attribute: false }) categories: ResolvedCategory[] = [];

  static componentStyles = [
    customizeFormStyles,
    css`
      .item {
        grid-template-columns: minmax(0, 1fr) auto auto;
      }

      .new {
        display: block;
        padding: var(--spacing-12) var(--spacing-16);
        border-radius: var(--radius-8);
        background: var(--color-brown-dark);
        color: var(--color-white);
        font-weight: 600;
        text-align: center;
        text-decoration: none;
      }

      .edit,
      .delete {
        display: grid;
        place-items: center;
        width: 2.25rem;
        height: 2.25rem;
        border-radius: var(--radius-8);
        color: var(--color-brown-dark);
      }

      .delete {
        appearance: none;
        padding: 0;
        border: none;
        background: none;
        cursor: pointer;
      }

      .new:focus-visible,
      .edit:focus-visible,
      .delete:focus-visible {
        outline: var(--focus-ring);
        outline-offset: var(--focus-ring-offset);
      }

      .edit app-icon,
      .delete app-icon {
        --icon-size: 1rem;

        padding: 0;
      }
    `,
  ];

  #onToggle = (id: string) => (event: CustomEvent<{ checked: boolean }>) => {
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<CategoryToggleDetail>("category-toggle", {
        detail: { id, enabled: event.detail.checked },
        bubbles: true,
        composed: true,
      }),
    );
  };

  #onDelete(id: string) {
    this.dispatchEvent(
      new CustomEvent<CategoryDeleteDetail>("category-delete", {
        detail: { id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    return html`
      <section class="section">
        <a class="new pressable" href=${appHref(categoryEditorPath(null))}>
          Nouvelle catégorie
        </a>
        <ul class="list">
          ${repeat(
            byOrder(this.categories),
            (category) => category.id,
            (category) => html`
              <li class="item">
                <app-switch
                  label=${category.label}
                  .checked=${live(category.enabled)}
                  @switch-change=${this.#onToggle(category.id)}
                ></app-switch>
                <a
                  class="edit pressable pressable--small"
                  href=${appHref(categoryEditorPath(category.id))}
                  aria-label=${`Modifier « ${category.label} »`}
                >
                  <app-icon icon="pen"></app-icon>
                </a>
                <button
                  class="delete pressable pressable--small"
                  type="button"
                  aria-label=${`Supprimer « ${category.label} »`}
                  @click=${() => this.#onDelete(category.id)}
                >
                  <app-icon icon="trash"></app-icon>
                </button>
              </li>
            `,
          )}
        </ul>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "customize-categories": CustomizeCategories;
  }
}
