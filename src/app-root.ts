import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
// The dashboard is the landing route, so it is imported statically — code
// splitting it would only add a round trip to the first paint. Every other view
// is pulled in by its route's `load()` below.
import "./views/HomeView";
import { LightElement } from "./commons/base-element.ts";
import { Router } from "./commons/controllers/router.ts";
import {
  horsesRepo,
  initData,
  isDatabaseOpen,
  LiveQuery,
  onReadError,
  liveQueriesSettled,
  watchDatabase,
} from "./data/index.ts";
import { BackupActions } from "./commons/backup-actions.ts";
import { initDoubleTapGuard } from "./commons/double-tap-guard.ts";
import { FEATURES } from "./commons/features.ts";
import { initPwa } from "./pwa/index.ts";
import { initDriveAuth } from "./drive/auth.ts";
import { initDriveBackup } from "./drive/backup.ts";
import { initDriveSync } from "./drive/sync.ts";
import { appHref } from "./commons/base-path.ts";
import {
  categoryEditorRouteOf,
  customizeRouteOf,
  customizeTransitionType,
  horsePath,
  horseRouteOf,
  horseTransitionType,
  isLateral,
  SECTIONS,
  type Section,
} from "./commons/sections.ts";
import "./components/navigation/nav-bar.ts";
import "./components/navigation/nav-item.ts";
import "./components/app-icon/app-icon.ts";
import "./components/app-update-toast/app-update-toast.ts";

type Route = {
  /** The feature this page belongs to; switched off, the path is a 404. */
  feature?: keyof typeof FEATURES;
  /** Matches a full pathname. */
  match: (path: string) => boolean;
  /** Appended before " · Ladympala.cc" in `document.title`. */
  title: string;
  /**
   * Pulls in the view's module before it is rendered. Omitted where the view is
   * imported statically above.
   *
   * Awaited by `Router` inside the `navigate` intercept handler, which is
   * already an async boundary — so route-level code splitting costs no
   * machinery here beyond this one field. The module registers its own element
   * via `@customElement` as a side effect, exactly as the static imports did.
   *
   * Every chunk is precached by the service worker, so this stays a local cache
   * read offline rather than a network hop.
   */
  load?: () => Promise<unknown>;
  /**
   * Receives the matched pathname, which is how a route with an id in it gets
   * that id to its view — nothing else parses the URL.
   */
  render: (path: string) => TemplateResult;
};

/** `/posts/<id>`. Also how the view's id is sliced back off the path. */
const POST_DETAIL_PREFIX = "/posts/";
const DOCUMENT_FOLDER_PREFIX = "/documents/";

/**
 * Where the `+` sits in the bar — between Activités and Budget.
 *
 * Named rather than an index into `SECTIONS`, because it is a composition
 * decision about the bar and not a property of any section. It is not a
 * destination: it opens the event sheet, so it has no route and nothing for the
 * Navigation API to intercept.
 */
const ADD_BUTTON_BEFORE = "budget";

/** The one section whose nav link is per-horse — see `#sectionHref`. */
const HORSE_SECTION = "horses";

/**
 * How long a route change may hold the old page on screen while the incoming
 * view's queries answer — see `#viewSettled`. IndexedDB answers in a few
 * milliseconds; the cap only stops a query that never answers from stalling a
 * navigation. Past it, the view is captured as it stands and fills in on
 * screen.
 */
const ROUTE_SETTLE_MS = 150;

/**
 * The same wait for the screen the app opens on, which also covers opening
 * the database. Longer, because a cold start has more to do before the first
 * answer — past it, the screen is shown as it stands.
 */
const FIRST_SETTLE_MS = 300;

/**
 * The latest the first screen is shown, counted from app-root connecting,
 * whatever the database is doing — see `contentReady`.
 */
const FIRST_SCREEN_MAX_MS = 1500;

/**
 * The route table.
 *
 * A list rather than a `switch`, so adding `/posts/:id` is a new entry with
 * its own matcher instead of another branch in a chain — and so the 404 below
 * can be a real miss rather than the `default:` case silently rendering the
 * dashboard under whatever URL the user actually asked for.
 */
const ALL_ROUTES: Route[] = [
  {
    match: (path) => path === "/",
    title: "Accueil",
    render: () => html`<home-view></home-view>`,
  },
  {
    match: (path) => path === "/posts",
    title: "Évènements",
    load: () => import("./views/PostsView.ts"),
    render: () => html`<posts-view></posts-view>`,
  },
  {
    // After the exact `/posts` above, so the list keeps its own entry.
    match: (path) => path.startsWith(`${POST_DETAIL_PREFIX}`),
    title: "Évènement",
    load: () => import("./views/PostDetailView.ts"),
    // `keyed` is load-bearing, not decoration: `LiveQuery` subscribes once in
    // `hostConnected` and re-runs only when Dexie writes, so going from one
    // event's page straight to another would reuse this element and leave the
    // previous event on screen. Keying by path builds a fresh one instead.
    // Wrapped in a template because `keyed` returns a directive result, and
    // every route here promises a TemplateResult.
    render: (path) => html`
      ${keyed(
        path,
        html`<post-detail-view
          .postId=${path.slice(POST_DETAIL_PREFIX.length)}
        ></post-detail-view>`,
      )}
    `,
  },
  {
    // Its own section in the bar; the dashboard's budget card is a second way
    // in.
    match: (path) => path === "/budget",
    title: "Dépenses",
    // The only route pulling `d3-shape` and `app-donut-chart`, and a page most
    // sessions never open — the single most worthwhile split here.
    load: () => import("./views/BudgetView.ts"),
    render: () => html`<budget-view></budget-view>`,
  },
  {
    feature: "documents",
    match: (path) => path === "/documents",
    title: "Documents",
    load: () => import("./views/DocumentsView.ts"),
    render: () => html`<documents-view></documents-view>`,
  },
  {
    // `/documents/<folder id>`. Keyed for the reason the post detail is: one
    // folder straight to another must build a fresh element and queries.
    feature: "documents",
    match: (path) => path.startsWith(DOCUMENT_FOLDER_PREFIX),
    title: "Documents",
    load: () => import("./views/DocumentFolderView.ts"),
    render: (path) => html`
      ${keyed(
        path,
        html`<document-folder-view
          .folderId=${path.slice(DOCUMENT_FOLDER_PREFIX.length)}
        ></document-folder-view>`,
      )}
    `,
  },
  {
    match: (path) => path === "/profile",
    title: "Profil",
    load: () => import("./views/ProfileView.ts"),
    render: () => html`<profile-view></profile-view>`,
  },
  {
    // `/profile/interface` and `/profile/interface/<tab>`; an unknown tab falls
    // through to the 404. Not `keyed`, like the horse page: switching tabs
    // keeps the same element and its queries.
    match: (path) => customizeRouteOf(path) !== null,
    title: "Personnaliser mon interface",
    load: () => import("./views/CustomizeView.ts"),
    render: (path) =>
      html`<customize-view
        .tab=${customizeRouteOf(path)!.tab}
      ></customize-view>`,
  },
  {
    // `/profile/interface/categories/<id>`, or `…/new`. Keyed, like the post
    // detail: one category straight to another builds a fresh draft.
    match: (path) => categoryEditorRouteOf(path) !== null,
    title: "Catégorie",
    load: () => import("./views/CategoryEditorView.ts"),
    render: (path) => html`
      ${keyed(
        path,
        html`<category-editor-view
          .categoryId=${categoryEditorRouteOf(path)!.categoryId}
        ></category-editor-view>`,
      )}
    `,
  },
  {
    // `/horse`, `/horse/<id>` and `/horse/<id>/<tab>`; an unknown tab falls
    // through to the 404. The bare `/horse` is reachable because the nav item
    // renders it until the active horse has resolved. The id only builds the
    // sub-nav's links for now: the app is single-horse and `HorseView` reads
    // `horsesRepo.getActive()`. Wire it through to the data before a second
    // horse can exist.
    //
    // Deliberately not `keyed`: switching tabs keeps the same element, so its
    // `LiveQuery`s stay subscribed and the cover is not rebuilt. Key on the id
    // alone once it selects the horse.
    match: (path) => horseRouteOf(path) !== null,
    title: "Fiche du cheval",
    load: () => import("./views/HorseView.ts"),
    render: (path) => {
      const route = horseRouteOf(path)!;
      return html`<horse-view
        .horseId=${route.horseId}
        .tab=${route.tab}
      ></horse-view>`;
    },
  },
];

const ROUTES = ALL_ROUTES.filter(
  ({ feature }) => feature === undefined || FEATURES[feature],
);

/**
 * Shown for any path the table doesn't claim.
 *
 * Worth having rather than falling back to the dashboard: the service worker
 * answers every navigation with the cached shell, so a stale or mistyped deep
 * link resolves offline and would otherwise render the dashboard under a URL
 * that means something else entirely.
 */
const NOT_FOUND: Route = {
  match: () => true,
  title: "Page introuvable",
  render: () => html`
    <section class="not-found">
      <hgroup class="section-group">
        <h1 class="section-title" tabindex="-1">Page introuvable</h1>
        <p class="section-subtitle">
          Cette page n’existe pas ou a été déplacée.
        </p>
      </hgroup>
      <a class="not-found__link pressable" href="${appHref("/")}"
        >Retour à l’accueil</a
      >
    </section>
  `,
};

const matchRoute = (path: string): Route | undefined =>
  ROUTES.find((route) => route.match(path));

@customElement("app-root")
export class AppRoot extends LightElement {
  /** Set when `initData()` rejects; replaces the whole view with an explanation. */
  @state() private dataError = "";

  /** Set when a `LiveQuery` failed to read — see `onReadError`. */
  @state() private readError = false;

  /**
   * Another tab or window holds this database across a schema bump — see
   * `watchDatabase`. `superseded` is terminal; `blocked` clears once
   * `initData()` gets past `db.open()`.
   */
  @state() private databaseNotice: "blocked" | "superseded" | null = null;

  /**
   * Export and restore on the data-error screen. It stays up after a restore,
   * and the app behind it only reopens on a reload — hence the extra line.
   */
  #recovery = new BackupActions(this, {
    afterRestore: "Rechargez pour rouvrir l’application.",
  });

  @state() private postSheetOpen = false;

  /**
   * False until the screen the app opened on has its first query results, or
   * `FIRST_SETTLE_MS` has gone by. Until then `<main>` is drawn transparent, so
   * a cold start shows that screen once, whole. Shown straight away, the
   * dashboard would appear on "Aucun rendez-vous à venir.", then gain its
   * appointments, its "En cours" block and its horse card one query at a
   * time, each one pushing the cards below it down.
   */
  @state() private contentReady = false;

  /**
   * False until the `+` is pressed for the first time.
   *
   * `post-sheet` is mounted in the shell so the `+` works from every route,
   * but it pulls in every form field — `app-input`, `app-select`,
   * `app-checkbox` and `FormControl` — roughly 10 kB gzip that no route
   * renders until someone actually opens it. Loading it on first use keeps it
   * off the first paint of every session that never adds an event. The chunk
   * is precached, so the wait is a cache read rather than a network hop.
   */
  @state() private postSheetLoaded = false;

  /**
   * The active horse, for the Cheval nav item's link alone — the shell renders
   * nothing else of it. See `#sectionHref`.
   */
  #activeHorse = new LiveQuery(this, () => horsesRepo.getActive());

  /**
   * The Navigation API listener, the path, and the view transition around the
   * DOM swap. The route table stays here; the mechanics live in the controller.
   */
  readonly #router = new Router(this, {
    beforeRender: (path, signal) => this.#prepareRoute(path, signal),
    settle: () => this.#viewSettled(ROUTE_SETTLE_MS),
    afterRender: () => this.#focusHeading(),
    // `horse` on home↔horse-view, so `transitions/horse.css` can give
    // `--horse-card` its shared-element morph only there; `horse-subpage`
    // between two of its tabs, where the cover and sub-nav stay put.
    extraTransitionTypes: (from, to) => {
      const horse = horseTransitionType(from, to);
      const customize = customizeTransitionType(from, to);
      return [
        ...(horse ? [horse] : []),
        ...(customize ? [customize] : []),
        ...(isLateral(from, to) ? ["lateral"] : []),
      ];
    },
  });

  connectedCallback() {
    super.connectedCallback();

    // Never unsubscribed: the shell lives as long as the page.
    onReadError(() => {
      this.readError = true;
    });

    // Before `initData()`, whose `db.open()` is where a block is reported.
    watchDatabase({
      blocked: () => {
        this.databaseNotice ??= "blocked";
      },
      superseded: () => {
        this.databaseNotice = "superseded";
      },
    });

    // Opens the database, resolves the owner id and seeds first-run data.
    // Views subscribe through `LiveQuery`, so they fill in on their own once
    // this resolves — nothing here needs to block the first paint.
    //
    // A rejection is not recoverable and not rare: a full storage quota, Safari
    // in private browsing, a corrupted database or a failed schema upgrade all
    // land here. Without a UI the app renders permanently empty with only a
    // console line to explain it — the worst outcome for an app whose only copy
    // of the user's data is IndexedDB.
    initData()
      .then(() => {
        if (this.databaseNotice === "blocked") this.databaseNotice = null;
        // Reads and writes `meta`, so only once the database is open.
        initDriveAuth();
        if (FEATURES.documents) initDriveSync();
        initDriveBackup();
      })
      .catch((error: unknown) => {
        console.error(
          "Impossible d’initialiser la base de données locale",
          error,
        );
        this.dataError = error instanceof Error ? error.message : String(error);
      });

    // Registers the service worker and asks the browser to stop treating the
    // IndexedDB data as evictable. No-op outside a production build.
    initPwa();

    // Belt and braces for the CSS `touch-action: manipulation` fix (see
    // `double-tap-guard.ts`): Safari doesn't always honour it across a shadow
    // boundary, which is what makes the residual double-tap zoom look random
    // and tied to component edges rather than to any one component.
    initDoubleTapGuard();

    // The route the app was *opened* on never goes through the Navigation API,
    // so nothing else would load its chunk — a cold deep link to /budget
    // would render an undefined element and show an empty page. Static imports
    // used to cover this for free; the split makes it explicit.
    const firstRoute = this.#prepareRoute(this.#router.path);
    void firstRoute.then(() => this.requestUpdate());

    const firstScreen = Promise.allSettled([initData(), firstRoute])
      .then(() => this.updateComplete)
      .then(() => this.#viewSettled(FIRST_SETTLE_MS));
    // Never held back for good: a database that never opens, or a render that
    // throws — already reported where it was thrown — must still leave the
    // screen showing rather than a blank app.
    void Promise.race([
      firstScreen,
      new Promise((resolve) => setTimeout(resolve, FIRST_SCREEN_MAX_MS)),
    ])
      .catch(() => {})
      .then(() => {
        this.contentReady = true;
        this.#prefetchChunks();
      });
  }

  /**
   * Loads every route's chunk and both sheets in the background once the first
   * screen is showing, so the first visit to a screen in a session starts its
   * transition without waiting on a fetch and a compile. A chunk that fails
   * here is simply loaded again by the navigation that needs it.
   *
   * Only once the service worker serves the page, when every chunk is a cache
   * read. Before that — a first visit — each one is a download sharing the
   * network with the photo still coming in, which it measurably delays, for
   * files the worker's install is about to fetch anyway.
   *
   * `requestIdleCallback` is feature-detected rather than assumed: Safari ships
   * it only behind a flag, so there this runs as the next task instead.
   */
  #prefetchChunks() {
    if (!navigator.serviceWorker?.controller) return;

    const load = () => {
      for (const route of ROUTES) void route.load?.().catch(() => {});
      void import("./components/post-sheet/post-sheet.ts").catch(() => {});
      void import("./components/activity-sheet/activity-sheet.ts").catch(
        () => {},
      );
    };
    if ("requestIdleCallback" in window) requestIdleCallback(load);
    else setTimeout(load);
  }

  /**
   * Everything that has to be true before a path can be rendered: its chunk
   * loaded, and the tab labelled. Runs inside the navigate handler, so the view
   * transition does not start until the view is defined.
   */
  async #prepareRoute(path: string, signal?: AbortSignal) {
    const route = matchRoute(path) ?? NOT_FOUND;
    await route.load?.();
    // Superseded while the chunk loaded: the title belongs to the newer route.
    if (signal?.aborted) return;
    document.title = `${route.title} · Ladympala.cc`;
  }

  render() {
    return html`
      <!-- Rendered from SECTIONS, so which item is lit and which section the
           route transition thinks the user is in are the same predicate. -->
      <nav-bar class="navigation">
        ${SECTIONS.map(
          (section) => html`
            ${section.id === ADD_BUTTON_BEFORE ? this.renderAddButton() : nothing}
            <nav-item
              href=${appHref(this.#sectionHref(section))}
              label=${section.label}
              .icon=${section.icon}
              ?active=${section.matches(this.#router.path)}
              ?landing=${this.#router.path === this.#sectionHref(section)}
            ></nav-item>
          `,
        )}
      </nav-bar>

      <!-- Held back until the first screen has its data — see contentReady.
           The error and database screens are never held back. -->
      <main
        class="main-content"
        ?data-pending=${!this.contentReady && !this.dataError && !this.databaseNotice}
      >
        ${this.renderView()}
      </main>

      <!-- Mounted in the shell, not in a view: the + is in the nav bar, so the
           sheet has to be reachable from every route. Rendered only once its
           chunk has arrived — see postSheetLoaded. -->
      ${
        this.postSheetLoaded
          ? html`
              <post-sheet
                .open=${this.postSheetOpen}
                @sheet-close=${this.closePostSheet}
              ></post-sheet>
            `
          : nothing
      }

      <!-- Always mounted, so the alert is announced when its text lands.
           Outside main, which holds only the view. -->
      <div class="read-error-region" role="alert">
        ${
          // Not over the data-error screen, which already says more.
          this.readError && !this.dataError
            ? html`<p class="read-error">
                Certaines données n’ont pas pu être lues.
                <button
                  class="read-error__button pressable"
                  type="button"
                  @click=${() => location.reload()}
                >
                  Recharger
                </button>
              </p>`
            : nothing
        }
      </div>

      <app-update-toast></app-update-toast>
    `;
  }

  /**
   * Where a nav item points: `root`, except for Cheval.
   *
   * That page is per-horse — `/horse/<id>`, the same link `horse-card` renders
   * — so its item needs the active horse, which is why the shell queries for
   * one at all. Until that resolves, one tick on a cold start, the bare
   * `/horse` stands in: the route accepts it and `HorseView` falls back to the
   * active horse itself, so the link is never broken, only less specific.
   */
  #sectionHref(section: Section): string {
    const horseId = this.#activeHorse.value?.id;
    return section.id === HORSE_SECTION && horseId
      ? horsePath(horseId)
      : section.root;
  }

  /**
   * A button, not an anchor: this opens the event sheet rather than navigating,
   * so there is no URL for it and nothing for the Navigation API to intercept.
   * Its place in the bar is `ADD_BUTTON_BEFORE`.
   */
  private renderAddButton() {
    return html`
      <button
        class="nav-button pressable pressable--small"
        type="button"
        aria-label="Ajouter un évènement"
        aria-haspopup="dialog"
        aria-expanded=${this.postSheetOpen ? "true" : "false"}
        @click=${this.openPostSheet}
      >
        <app-icon class="nav-button__icon" icon="plus"></app-icon>
      </button>
    `;
  }

  private openPostSheet = async () => {
    // Both flags land in the same update, so the sheet's first render already
    // has `open` — `ModalDialog.hostUpdated` calls `showModal()` from there and
    // the @starting-style entry animation plays as normal.
    if (!this.postSheetLoaded) {
      await import("./components/post-sheet/post-sheet.ts");
      this.postSheetLoaded = true;
    }
    this.postSheetOpen = true;
  };

  private closePostSheet = () => {
    this.postSheetOpen = false;
  };

  /**
   * Moves focus to the new view's heading.
   *
   * A client-side navigation swaps the page's content but leaves focus on the
   * link that was clicked, so a screen reader announces nothing — this is what
   * a real page load would have done for free.
   *
   * Runs as the router's `afterRender`, so never on first render: the browser
   * has just done it itself, and stealing focus there would fight it. It is
   * also still *inside* the intercept handler, which matters — the Navigation
   * API's default `focusReset: "after-transition"` skips its own reset only
   * when focus moved during the navigation. Doing this afterwards would be
   * undone.
   */
  async #focusHeading() {
    // `app-root`'s own update only guarantees the view *element* exists; its
    // template has not rendered yet, so the heading is not in the DOM until the
    // child's own update settles.
    const view = this.querySelector("main")?.firstElementChild;
    // `instanceof` rather than a structural cast to `{ updateComplete?: ... }`:
    // every view here is a LitElement, and saying so lets the compiler check it
    // instead of being told to trust a shape nothing verifies.
    if (view instanceof LitElement) await view.updateComplete;

    this.querySelector<HTMLElement>("h1")?.focus();
  }

  /**
   * Resolves once the view in `<main>` has rendered with its first query
   * results, or after `budget` ms, whichever comes first.
   *
   * A view's `LiveQuery`s subscribe as it connects and answer a few
   * milliseconds later. Captured before that, the dashboard would slide in on
   * "Aucun rendez-vous à venir." with no horse card for the `--horse-card`
   * morph to land on, and a traversal back to the list would restore its
   * scroll before the rows it scrolls to exist. Loops because an answer can
   * mount a component with queries of its own.
   */
  async #viewSettled(budget: number) {
    const deadline = performance.now() + budget;
    do {
      const view = this.querySelector("main")?.firstElementChild;
      if (view instanceof LitElement) await view.updateComplete;
    } while (await liveQueriesSettled(deadline - performance.now()));
  }

  private renderView() {
    if (this.dataError) return this.renderDataError();
    if (this.databaseNotice) return this.renderDatabaseNotice();
    return (matchRoute(this.#router.path) ?? NOT_FOUND).render(
      this.#router.path,
    );
  }

  /**
   * Shown instead of any view when `initData()` rejected.
   *
   * Carries its own export and restore because every route renders this
   * screen, so the profile page's are out of reach. The export works whatever
   * failed: `exportBackup` reads IndexedDB directly, not through Dexie. A
   * restore writes through Dexie, so it is
   * offered only when the database did open — `initData()` failing later, in
   * `seedCategoriesOnFirstInstall` say — and otherwise disabled, with the reason.
   */
  private renderDataError() {
    const canRestore = isDatabaseOpen();
    return html`
      <section class="data-error">
        <hgroup class="section-group">
          <h1 class="section-title" tabindex="-1">Données inaccessibles</h1>
          <p class="section-subtitle">
            Le stockage local n’a pas pu être ouvert, donc rien ne peut être
            affiché.
          </p>
        </hgroup>

        <div class="container data-error__body">
          <p>
            Cela arrive quand l’espace de stockage est plein, en navigation
            privée, ou si la base locale a été endommagée.
          </p>
          <p class="data-error__hint">
            Essayez de libérer de l’espace puis de recharger. Exportez d’abord
            vos données si c’est encore possible ; si vous avez un fichier de
            sauvegarde, vous pouvez aussi le restaurer ici.
          </p>
          <p class="data-error__detail">${this.dataError}</p>
        </div>

        <div class="data-error__actions">
          <button
            class="data-error__button pressable"
            type="button"
            @click=${() => location.reload()}
          >
            Recharger
          </button>
          <button
            class="data-error__button pressable"
            type="button"
            @click=${this.#recovery.export}
          >
            Exporter les données
          </button>
          <button
            class="data-error__button pressable"
            type="button"
            ?disabled=${!canRestore}
            aria-describedby=${canRestore ? nothing : "data-error-restore-hint"}
            @click=${this.#recovery.restore}
          >
            Restaurer un fichier
          </button>
        </div>
        ${
          canRestore
            ? nothing
            : html`<p class="data-error__hint" id="data-error-restore-hint">
                La restauration a besoin du stockage local, qui ne s’ouvre pas
                pour l’instant : exportez vos données, puis rechargez.
              </p>`
        }
        ${this.#recovery.render({
          region: "data-error__message-region",
          status: "data-error__status",
          error: "data-error__detail",
        })}
      </section>
    `;
  }

  /**
   * Shown instead of any view while another tab or window holds the database
   * across a schema bump. Styled as the data-error screen, but it is not one:
   * the data is intact, and the way out is a reload or closing the other tab.
   */
  private renderDatabaseNotice() {
    const superseded = this.databaseNotice === "superseded";
    return html`
      <section class="data-error">
        <hgroup class="section-group">
          <h1 class="section-title" tabindex="-1">
            ${superseded ? "Nouvelle version ouverte" : "Mise à jour en attente"}
          </h1>
          <p class="section-subtitle">
            ${
              superseded
                ? "L’application a été mise à jour dans un autre onglet ou une autre fenêtre."
                : "L’application est encore ouverte dans un autre onglet ou une autre fenêtre."
            }
          </p>
        </hgroup>

        <div class="container data-error__body">
          <p>
            ${
              superseded
                ? "Rechargez cette page pour continuer. Tout ce qui a été enregistré est conservé."
                : "Fermez-la : la mise à jour se terminera d’elle-même."
            }
          </p>
        </div>

        ${
          superseded
            ? html`<div class="data-error__actions">
                <button
                  class="data-error__button pressable"
                  type="button"
                  @click=${() => location.reload()}
                >
                  Recharger
                </button>
              </div>`
            : nothing
        }
      </section>
    `;
  }
}
