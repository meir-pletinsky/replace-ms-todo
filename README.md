# AltToDo

A calm, [Microsoft To Do](https://todo.microsoft.com/)-inspired task manager that works **directly on your Google Tasks**. It is a static single-page app: there is no backend, no database and no app account. Your tasks stay in your Google account; the only things the app keeps in your browser are two small sign-in items (see below).

- Live site: <https://alttodo.app/> (the old `https://meir-pletinsky.github.io/replace-ms-todo/` address now redirects there)
- Specification (single source of truth): [`docs/SPEC.md`](docs/SPEC.md)
- Owner checklist for the live OAuth set-up and verification: [`docs/PHASE5-LIVE-VERIFICATION.md`](docs/PHASE5-LIVE-VERIFICATION.md)

> **Status:** Phases 0–4 of the spec are implemented and fully unit/integration tested against fakes. Real Google and Microsoft OAuth are **not configured yet**, so the deployed site shows a clear _"Sign-in is not configured for this deployment yet"_ state. Phase 5 (OAuth wiring and live verification) is done by the owner with [`docs/PHASE5-LIVE-VERIFICATION.md`](docs/PHASE5-LIVE-VERIFICATION.md).

## The one rule

Google Tasks is the **only** persistent data service. The app defines exactly **two** persistent markers, both plain text inside titles that Google Tasks stores itself:

- the literal `⭐ ` (star, then a space) at the start of a **task** title, meaning _Important_;
- the literal `🔄 ` (U+1F504, then a space) at the start of a **list** title, meaning _imported from Microsoft To Do_. The app hides it and shows such lists with a blue icon, but the Google Tasks UI shows it as ordinary text.

Nothing else is persisted anywhere. The one deliberate exception is **staying signed in to Google** (owner decision, spec §1 principle 6): after a successful Google sign-in the app keeps exactly two items in your browser, both written by `src/auth/sessionCache.ts` and removed when you sign out:

- `sessionStorage['alttodo.google.token']`: your Google access token, its expiry, scope and email (valid for about an hour and gone when the tab closes). A reload within that time keeps you signed in; an expired or invalid token is discarded.
- `localStorage['alttodo.google.hint']`: only your email address (not a secret), so a new tab or a later visit can offer **Continue as <email>** and sign in with one click and no account chooser.

The trade-off: while the token is stored, scripts running in the page could read it. The strict CSP, the Tasks-only scope, the tab-scoped `sessionStorage` and the absence of third-party scripts (other than Google Identity Services) are the mitigations. If the browser blocks storage, the app silently keeps everything in memory instead.

Everything else is never persisted:

- no `IndexedDB`, app-set cookies or Cache API, and nothing in `localStorage`/`sessionStorage` besides the two items above: no task data, no Microsoft tokens, no refresh tokens, and no language, theme, view or search state;
- no Google Drive, Sheets, Calendar or Gmail access, no hidden "configuration" task or list, no metadata in notes or titles;
- no custom server, analytics or telemetry.

Reloading the page forgets all UI state and leaves your Google Tasks data untouched. Microsoft tokens live in memory only.

## Features

Supported (all native Google Tasks fields unless noted):

- Task lists: list, create, rename, delete (with confirmation), and tag a list as **imported from Microsoft To Do** (the `🔄 ` title prefix, shown as a blue list icon) from its ⋯ menu.
- Tasks: create, edit title and notes, complete/reopen, delete, **Important** (the `⭐ ` prefix), date-only **due date** (no time, no reminders), one level of **subtasks**.
- Manual ordering with native positions: drag and drop **plus** a full keyboard alternative (Move up / Move down / Make subtask / Remove from parent), and moving tasks between lists.
- Views computed in memory: **All**, **Important**, **Planned** (overdue / today / upcoming), **Completed**, per-list view, search (titles and notes) and view-only sorting.
- The read-only Google `deadline` field is displayed but never modified.
- Export your tasks as JSON or CSV, and re-import the app's own JSON export (preview, list mapping, duplicate warnings).
- One-time, read-only **import from Microsoft To Do** (personal accounts) via Microsoft Graph, with a preview and a downloadable report of anything that cannot be carried over.
- UI in **English, Hebrew (RTL) and Russian**, built with Fluent UI v9, keyboard accessible and tested with axe.

Explicitly **not** supported (they would need storage the app is not allowed to use; see spec §5 and the in-app _About and limitations_ dialog): My Day, list groups, per-list colours/wallpapers/persistent themes, tags and custom priorities, time-of-day reminders, recurring-task editing, notifications while closed, saved filters, attachments/comments, collaboration and assignments, offline editing with replay, cross-device preferences and an import ledger. Tasks assigned from Google Docs/Chat are not shown.

## Constraints worth knowing

- Google's `https://www.googleapis.com/auth/tasks` scope is **sensitive**. Until the app is verified by Google it runs in _Testing_ mode: an "unverified app" warning is shown and only listed test users (max 100) can sign in.
- Google Identity Services tokens last about an hour and have no refresh token. Within that hour a reload keeps you signed in. After it, the app first tries a silent renewal for the remembered account (`login_hint`, no chooser when consent already exists) and, if the browser blocks that or Google needs interaction, falls back quietly to a **Continue as <email>** button or, mid-session, the **Reconnect** banner. A background refresh never opens a sign-in popup on its own. Pending changes are kept in memory and replayed after you reconnect. While the app is in Testing mode, Google may ask you to consent again after about 7 days.
- Only the exact sequence `⭐ ` (U+2B50 + space) at the start of a task title is Important, and only the exact sequence `🔄 ` (U+1F504 + space) at the start of a list title is the imported mark. Native Google Tasks shows both as literal text. Google documents a 1,024-character list-title limit; the app counts the marker against it (so names are limited to 1,021 characters) and treats the real limit as unverified until Phase 5.
- The Microsoft import is not idempotent across sessions (nothing is remembered): running it twice duplicates tasks unless you merge into an existing list and use the duplicate warnings. Lists the import creates carry the `🔄 ` mark, so on a re-import a marked list with the same name is **pre-selected as the destination** instead of "A new list" (you can still change it; unmarked same-name lists are only warned about). To skip lists you already imported, use **Untick lists already in Google Tasks** in the preview (it matches lists by name). Lists imported before the mark existed can be tagged from the list's ⋯ menu.

## Getting started

Requirements: Node.js 22.12 or newer (CI uses Node 24; development is also done on Node 26) and npm.

```sh
npm ci
npm run dev:fake   # whole UI against an in-memory fake Google/Microsoft backend, no OAuth needed
npm run dev        # real adapters; needs the client IDs below
```

### Configuration

Both values are **public identifiers, not secrets**. Never put a client secret in this app.

| Variable                | Purpose                                                                                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth Web client ID. Without it the sign-in screen says it is not configured.                                                           |
| `VITE_MS_CLIENT_ID`     | Microsoft Entra application (client) ID for the Microsoft To Do import. Without it the import wizard says Microsoft sign-in is not configured. |

For local development copy `.env.example` to `.env.local` and fill the values in (`.env`, `.env.local` and other env files are git-ignored). For the deployed site set them as GitHub Actions **repository variables** (see [`docs/PHASE5-LIVE-VERIFICATION.md`](docs/PHASE5-LIVE-VERIFICATION.md)).

## Scripts

| Command                 | What it does                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`           | Vite dev server on <http://localhost:5173> using the real adapters                                                                     |
| `npm run dev:fake`      | Dev server with the fake backend and fake auth (development builds only)                                                               |
| `npm run typecheck`     | `tsc --noEmit` (strict)                                                                                                                |
| `npm run lint`          | ESLint                                                                                                                                 |
| `npm run format`        | Prettier (`format:check` verifies only)                                                                                                |
| `npm test`              | Vitest unit, integration and component tests                                                                                           |
| `npm run test:coverage` | Same with coverage and the thresholds (≥ 90 % lines and branches on `src/domain`, `src/api`, `src/data`, `src/import`; ≥ 80 % overall) |
| `npm run e2e`           | Playwright smoke suite against a fake-mode build served by `vite preview`                                                              |
| `npm run build`         | Type-check and production build into `dist/` (base path `/`)                                                                           |
| `npm run check:bundle`  | Verifies `dist/`: CSP present, only allowed scopes and hosts, no fake backend, no secrets, correct base, icons linked                  |
| `npm run icons`         | Regenerates `public/favicon.ico` and `public/apple-touch-icon.png` from the SVG artwork (needs Playwright's Chromium)                  |
| `npm run verify`        | typecheck, lint, format check, coverage tests, build and bundle check                                                                  |

The first `npm run e2e` needs a browser: `npx playwright install chromium`.

## Testing

Everything runs without any OAuth configuration:

- **Unit** (Vitest + fast-check): the title codec, date and position utilities (including runs under several time zones), tree building, selectors, Graph mappers.
- **Integration** (Vitest + MSW fake Tasks and Graph APIs): pagination, partial failure, PATCH bodies, `previous`/`parent` chains, 401/403/404/429/5xx handling, ambiguous-create reconciliation, serialised mutations, replay after reconnect, account-switch purge.
- **Component** (React Testing Library + vitest-axe): views, rows, details, star behaviour, keyboard reorder, banners, import/export wizards, i18n catalogue completeness, RTL and Russian plurals.
- **Negative scope**: spies assert zero writes to IndexedDB, cookies and the Cache API and that Web Storage only ever receives the two whitelisted Google sign-in items (validated shapes, removed on sign-out); a network guard allows only the expected hosts; source and bundle scans reject Drive/Sheets/Calendar/Gmail scopes, `appDataFolder`, secrets and the fake backend, and allow Web Storage only in `src/auth/sessionCache.ts`.
- **Playwright smoke** (fake mode): sign in, create, star, reorder, complete, import preview, downloads under the CSP, "reload keeps the session but forgets all UI state", "a new tab offers Continue as", and "sign out clears both items".

The acceptance test numbers from spec §11 map to these suites; live checks that need real Google data are listed in the Phase 5 document.

## Architecture

`AuthController` → `TasksApiClient` → `TaskRepository` → selectors → components, each behind an interface so fakes can replace it.

| Folder             | Contents                                                                              |
| ------------------ | ------------------------------------------------------------------------------------- |
| `src/domain`       | Title codec, date and position utilities, tree building, selectors                    |
| `src/api`          | HTTP client (retry, backoff, concurrency cap of 4), Tasks client                      |
| `src/auth`         | Google Identity Services adapter, session coordinator, auto-refresh                   |
| `src/data`         | Repository, in-memory cache, serialised mutation queue                                |
| `src/import`       | Graph client, MSAL adapter, mappers, own-file export/import, import engine and report |
| `src/ui`           | Fluent UI v9 components, views, wizards                                               |
| `src/i18n`         | `en`, `he`, `ru` catalogues                                                           |
| `src/fake`         | In-memory fake Google/Microsoft backends (excluded from production bundles)           |
| `src/safety`       | Negative-scope, CSP/Pages and bundle-checker tests                                    |
| `tools`, `scripts` | CSP definition, the production bundle checker and the icon generator                  |
| `branding`         | The AltToDo logo (SVG and PNGs) used for the OAuth consent screens                    |
| `public`           | Favicon (`favicon.svg` small-size variant, `favicon.ico`) and `apple-touch-icon.png`  |
| `docs`             | The specification, its archived original and the Phase 5 checklist                    |

## Deployment (GitHub Pages)

The site is published at <https://alttodo.app/> by [`.github/workflows/ci.yml`](.github/workflows/ci.yml). The repository's Pages source is **GitHub Actions** and its custom domain is `alttodo.app` (set in the repository's Pages settings; DNS is managed outside this repository). Because the deployment is an Actions artifact, no `CNAME` file is needed or committed, and a deploy does not reset the custom domain. The former project URL `https://meir-pletinsky.github.io/replace-ms-todo/` redirects to the custom domain.

On every push to `main` (and every manual run of the workflow on `main`) it runs: type-check, lint, format check, tests with coverage gates, the production build, the bundle checks and the Playwright smoke suite; if all pass it deploys the `dist/` output to Pages. Pull requests run the same checks without deploying.

- The build works **without** client IDs; the sign-in screen then shows a clear "not configured" message.
- `VITE_GOOGLE_CLIENT_ID` and `VITE_MS_CLIENT_ID` are read from the repository's Actions **variables** (Settings → Secrets and variables → Actions → Variables) at build time. After changing them, run the workflow again (Actions → "CI and deploy" → Run workflow on `main`) to rebuild and redeploy.
- Vite uses the base path `/` (the site is served from the root of its own domain; the dev server and `vite preview` use the same base). Redirect and privacy URLs are derived from `window.location.origin` and `import.meta.env.BASE_URL`, never hard-coded. There is no client-side routing and no `404.html`.
- GitHub Pages cannot set response headers, so the Content-Security-Policy is delivered with a `<meta http-equiv>` tag. `style-src` includes `'unsafe-inline'` because Fluent UI's CSS-in-JS injects styles at runtime (an accepted, documented trade-off); scripts never allow inline code.
- `redirect.html` (the Microsoft sign-in redirect page) and `privacy.html` are part of the build output.
- Build metadata: the sign-in card and the end of the sidebar show `Version <7-character commit hash> · built <date time>` (the hash links to the commit, the time is shown in the viewer's time zone). The values are injected at build time from `GITHUB_SHA` (CI and manual deploys), else `git rev-parse`, else `dev`; the feature stores nothing and makes no request. `npm run check:bundle` verifies them when `GITHUB_SHA` is set.

## Privacy

The app has no server and sends task data only to Google Tasks (and, during the optional import, reads from Microsoft Graph). See [`privacy.html`](privacy.html) (published at `/privacy.html`).

## License

[MIT](LICENSE)
