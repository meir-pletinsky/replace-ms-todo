# AltToDo — a Microsoft To Do-inspired client for Google Tasks

**Version 5.1 | 18 December 2026 | Implementation specification (corrected V5)**

> **Decisive constraint (unchanged from V5, amended 19 and 20 December 2026):** Google Tasks API is the **only persistent data service**. The **only application-defined persistent markers** are two literal title prefixes: `⭐ ` at the beginning of a **task** title, denoting Important, and `🔄 ` at the beginning of a **task-list** title, denoting "imported from Microsoft To Do" (§3; added 19 December 2026, nothing else is allowed to join them). Do **not** store application metadata in Google Drive (`appDataFolder` or otherwise), Sheets, Calendar, a configuration task/list, notes, descriptions, any other prefixes, IDs encoded in titles, IndexedDB/cookies/Cache API, or a custom backend. Browser Web Storage is limited to the **two Google sign-in items** of principle 6 (§1; added 20 December 2026) and nothing else. The ordinary Google Tasks `notes` field remains available **solely for user-authored notes**. Native list and task fields are not application metadata.

This version corrects V5 against the official Tasks API reference, records the product decisions taken on 18 December 2026, adds the Microsoft To Do import, internationalisation, GitHub Pages hosting and a test strategy. Appendix A lists every change from V5.

Features unable to meet the constraint are explicitly **unsupported**, not simulated by hidden storage.

## 0. Decisions recorded (18 December 2026)

| Topic | Decision |
|---|---|
| App name | **AltToDo** (code/repo name `replace-ms-todo`). Must not contain "Google" or "Microsoft". |
| Microsoft To Do migration | **Read-only, one-time import via Microsoft Graph** (§9.2), personal Microsoft accounts. Permitted exception to "Google only" network access, limited to the import wizard. |
| Google identity | Request `https://www.googleapis.com/auth/tasks` **plus** non-sensitive `openid email profile`, to show the account and detect account switches reliably (§2). |
| UI library | **Fluent UI React v9** (`@fluentui/react-components`). |
| UI languages | **English, Hebrew, Russian** (RTL-aware). |
| Hosting | **GitHub Pages**, deployed by GitHub Actions, served from the root of the custom domain **`https://alttodo.app/`** (changed 19 December 2026 from the project site `https://meir-pletinsky.github.io/replace-ms-todo/`, which now redirects to the custom domain). |
| Git workflow | Commit directly to `main`. |
| Delivery order | Implement and **unit-test everything first** against fakes; configure real Google/Microsoft OAuth afterwards and run the live verification checklist (§12, Phase 5). |
| Defaults assumed (no override requested) | Completing a parent does **not** cascade to subtasks; assigned tasks are not shown (`showAssigned=false`); imported lists get a new Google list, name collisions suffixed `(imported)`; Microsoft "Flagged emails" list is skipped unless ticked in the import preview. |
| Imported-list marker (19 Dec 2026, owner request) | A leading `🔄 ` on a Google **list** title means "imported from Microsoft To Do" (§3). Hidden in the app, shown as a Microsoft-blue list icon; a ⋯-menu toggle tags lists imported by hand earlier; the import wizard pre-selects a marked same-name list as the destination (§9.2). Only the destination is suggested: no new skip-duplicate-tasks logic. |

## 1. Product goal

Create a responsive, accessible static web app inspired by Microsoft To Do, authenticated with a consumer Google account, operating directly on that user's Google Tasks data. Interoperability with the native Google Tasks UI takes priority over feature parity with Microsoft To Do.

**Principles**
1. Google Tasks owns all persisted records and native ordering.
2. A task's existing title stays human-readable in native clients.
3. `⭐ ` (task title) and `🔄 ` (list title, 19 December 2026) are the **only** application-specific persistent conventions.
4. All other supported behaviour is either native Google Tasks functionality or a stateless derived view.
5. Do not silently substitute a different feature for a missing Microsoft To Do feature.
6. Browser memory may hold current UI state and an in-memory cache, but **no persistence** of app-specific preferences or state (including language, theme, view and task data). **One documented exception (20 December 2026, owner decision), for Google sign-in only:** after a successful Google sign-in the app keeps exactly two items and nothing else: (a) `sessionStorage` key `alttodo.google.token`, a single JSON record `{accessToken, expiresAt, scope, email}` (the Google access token, valid for about an hour, scoped to the tab); and (b) `localStorage` key `alttodo.google.hint`, holding only the signed-in email address (a non-secret `login_hint`). Both are removed on sign-out; the token is also removed when it expires, fails validation or is rejected with 401. Microsoft tokens, refresh tokens, task data and every other piece of state are never persisted, and all Web Storage access lives in one module (`src/auth/sessionCache.ts`).
7. No application database, server API, Drive scopes, or background automation.

## 2. Architecture and stack

- Static SPA: **TypeScript (strict) + React + Vite + Fluent UI v9**. Tests: **Vitest, React Testing Library, MSW, fast-check, vitest-axe**, plus a Playwright smoke suite running against fakes (§11).
- Layers: `AuthController` → `TasksApiClient` → `TaskRepository` → selectors/view models → components. Every layer depends on an interface so a fake can replace it.
- Suggested layout: `src/domain` (title codec, date utils, position compare, tree building, selectors), `src/api` (HTTP, retry, Tasks client), `src/auth` (Google, Microsoft, fake), `src/data` (repository, cache, mutation queue), `src/import` (Graph importer, mappers, export/import files), `src/ui`, `src/i18n`, `docs/`.
- In-memory normalised cache keyed by `(taskListId, taskId)`; invalidated/refreshed after mutations.
- In-memory request queue, retry/backoff, abort controller, **concurrency cap of 4 requests** in flight. No persisted mutation queue.
- No PWA offline editing. A service worker is not required; if added it may cache only static build assets and never authenticated responses.
- **Fake mode** (`VITE_FAKE_BACKEND=1`, development/test builds only, stripped from production bundles): in-memory fake auth and fake Tasks backend seeded with sample data so the whole UI and the Playwright smoke suite work before any OAuth configuration. A build-time check must fail if the production bundle contains the fake backend.
- Configuration: `VITE_GOOGLE_CLIENT_ID`, `VITE_MS_CLIENT_ID` (public identifiers, not secrets). **Never embed a client secret.**

### Google Cloud setup (performed after unit-test phases, see Phase 5)

1. Create/select a Google Cloud project; enable Google Tasks API.
2. Configure the OAuth consent screen (app name AltToDo) in **Testing** mode with the owner as a test user. `…/auth/tasks` is a **sensitive scope**: an unverified app shows a warning screen and is limited to 100 test users. Public availability requires Google verification and a published privacy policy (may be hosted on the Pages site).
3. Create a **Web application** OAuth client ID. Authorised JavaScript origins: `https://alttodo.app` (**origin only, no path**) and `http://localhost:5173` for development.
4. Load GIS (`https://accounts.google.com/gsi/client`); initialise the token client with scopes `https://www.googleapis.com/auth/tasks openid email profile`.
5. Obtain the access token after a user gesture; call the Tasks API with `Authorization: Bearer <token>`; read identity from `https://www.googleapis.com/oauth2/v3/userinfo`.
6. Handle consent denial, popup blocked/closed (`error_callback`), expiry, account switching and revocation (`google.accounts.oauth2.revoke` on sign-out).
7. Keep access tokens **in memory**, with the single exception of the Google token record in `sessionStorage` described in §1 principle 6. Microsoft tokens are in memory only (§9.2).

### Session and account handling

- Tokens last about one hour and the GIS token model has no refresh token; renewing needs a GIS token request, which browsers may block as a popup unless it follows a user gesture.
- **Restore on load (20 December 2026).** If the stored token record is well-formed (strict shape, types and size), carries the Tasks scope, and stays valid for at least 5 more minutes, the session is restored silently without a prompt; identity is confirmed with the userinfo call. A 401 on the first Tasks call discards the token and falls through to the hint flow below.
- **Hint flow.** Otherwise, if an email hint exists, the sign-in card shows a primary **"Continue as <email>"** and a secondary **"Use a different account"**. Continue requests a token with `login_hint`: first `prompt: 'none'`, then `prompt: ''` when that fails with an interaction/consent-type error. The same silent attempt is made once on page load without a gesture; if it is blocked or fails for any reason the app falls back quietly to the Continue button with no error banner. "Use a different account" clears the hint and forces the chooser (`prompt: 'select_account'`). A first-ever sign-in sends no hint.
- **Mid-session expiry.** On 401 the app first tries the hinted silent re-auth; only if that fails does it show the **"Session expired — Reconnect"** banner, keeping pending mutations in memory and, after the user reconnects, replaying them (a 401 means the request was not processed, so replay is safe), then performing a full refresh. Outside these cases the app never opens a popup without a user gesture (for example from a background refresh).
- After every (re)connect compare the userinfo `sub` with the previous one. If it differs, discard all in-memory data and any queued mutations before rendering the new account, and replace the hint with the new email.
- Sign-out revokes the token, removes **both** stored items, clears all in-memory data and returns to the plain sign-in screen.
- Storage that is blocked, full or missing degrades silently to in-memory only (no crash, no banner).

### Hosting on GitHub Pages

- Vite `base: '/'`: the site is served from the root of its own custom domain (`alttodo.app`). Page URLs that must be absolute (the MSAL redirect URI, the privacy link) are derived from `window.location.origin` and `import.meta.env.BASE_URL`, never hard-coded.
- No URL routing: view selection is in-memory state (Pages has no SPA fallback and UI state is not persisted). A `404.html` is not required.
- GitHub Pages cannot set response headers, so the Content-Security-Policy is delivered with a `<meta http-equiv>` tag (no `frame-ancestors`; `Cross-Origin-Opener-Policy` cannot be set and is not needed for the GIS popup). Policy intent: `script-src 'self' https://accounts.google.com/gsi/client` (never `'unsafe-inline'` for scripts); `connect-src 'self' https://tasks.googleapis.com https://www.googleapis.com https://accounts.google.com https://graph.microsoft.com https://login.microsoftonline.com`; `frame-src https://accounts.google.com`; `img-src 'self' data: https://*.googleusercontent.com`; `style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style` (Fluent UI's CSS-in-JS needs inline styles; this trade-off is accepted and documented).
- Deploy with a GitHub Actions workflow (build, test, then Pages deploy on push to `main`). Pages source is "GitHub Actions". The Microsoft redirect page `redirect.html` is part of the build output.
- The repository is public; Pages is free.

## 3. Allowed persistent data model

### Native `TaskList`
- `id`, `title`, `updated`, `etag`, and API-managed fields.
- Create, rename, delete and list task lists using native operations. The default list may refuse deletion; surface the API error rather than hard-coding a rule.
- The only application convention on a list is the `🔄 ` imported marker (see "List marker protocol" below). No list-group marker, colour convention, configuration list or custom properties.

### Native `Task`
- `id`, `title`, `notes`, `status`, `due`, `deadline`, `completed`, `deleted`, `hidden`, `parent`, `position`, `updated`, `etag`, `links`, `webViewLink`, `assignmentInfo`.
- `status` is `needsAction` or `completed`.
- **`due` is a date-only scheduled day.** The API discards any time portion and cannot read or write a time of day. It is serialised as an RFC 3339 timestamp at UTC midnight. The app **must treat the `YYYY-MM-DD` part as a calendar date with no time-zone conversion** (§7 date rules).
- **`deadline`** (`{date:{year,month,day}}`) is a separate native field meaning "must be done by". The app **displays it read-only** when present, never writes, clears or overwrites it, and never treats it as `due`.
- `parent` and `position` are read-only in resource bodies; use `tasks.insert`/`tasks.move` query parameters.
- `position` is a digit string compared **lexicographically as a string** (never parsed to a number; values exceed safe integer range).
- `notes`: user content only, maximum **8,192 characters**; assigned-from-Docs tasks cannot have notes. Never append machine metadata.
- `title`: maximum **1,024 characters including the star prefix**. Count in UTF-16 code units (`string.length`), which is conservative.
- At most **2,000 subtasks per task**. Treat nesting as **one level** (as in the native UI): the app creates only one level and renders deeper data it may read without failing; the live spike (Phase 5) confirms the API behaviour.
- Assigned, hidden and repeating tasks have API restrictions (see §6 Move rules).

### Star protocol: the first of two exceptions

| State | Exact stored `title` | Shown in app |
|---|---|---|
| Not important | `Sample Task Title` | `Sample Task Title` |
| Important | `⭐ Sample Task Title` | star control active + `Sample Task Title` |
| Unstarred again | `Sample Task Title` | star control inactive + `Sample Task Title` |

Rules:
- Only the exact leading sequence U+2B50 followed by U+0020 is recognised. `⭐` followed by U+FE0F, other emoji, or `⭐` without a following space are **not** Important (documented limitation).
- Match **once**, at position 0. Do not remove any other emoji or whitespace.
- Toggling on prepends `⭐ ` if absent; toggling off removes **one** exact prefix.
- **Starring requires non-empty title text.** A stored `⭐ ` with nothing after it could be trimmed by a client and silently lose the star, so the star control is disabled for empty titles (tooltip explains why).
- Renaming edits the displayed core title and preserves the star state. If the user types text that itself begins with `⭐ ` into a non-important task, the stored title begins with `⭐ ` and the task becomes Important by the documented convention; the UI **always re-derives state from the server response** after any write instead of trusting local assumptions.
- Inserting a normal task stores exactly the entered plain title.
- If a native client edits the prefix, the app reflects it on the next refresh.
- A legitimate user title beginning with `⭐ ` is interpreted as Important; no escaping or extra metadata is introduced.
- A title with two prefixes is Important; unstarring removes only the first, leaving the second as user content.
- Validate the 1,024 limit **including the prefix** before saving. A failed update reverts the optimistic star UI and reports the failure.

```ts
const STAR = '⭐ ';
export function decodeTitle(raw: string) {
  const important = raw.startsWith(STAR);
  return { important, text: important ? raw.slice(STAR.length) : raw };
}
export function encodeTitle(text: string, important: boolean) {
  return important ? STAR + text : text;
}
export function setStarOnRawTitle(raw: string, important: boolean) {
  const current = decodeTitle(raw);
  return encodeTitle(current.text, important);
}
```

Do not use JSON, base64, URL encoding, zero-width characters, hidden delimiters, task notes, or any other storage trick.

### List marker protocol: the second exception (added 19 December 2026)

A leading `🔄 ` (U+1F504 followed by U+0020) on a **task-list** title means "this list was imported from Microsoft To Do". It lets a later import recognise a list it (or the owner) already imported, without any stored ledger. It is an exact mirror of the star rules, on lists:

| State | Exact stored list `title` | Shown in app |
|---|---|---|
| Not imported | `Groceries` | `Groceries` |
| Imported | `🔄 Groceries` | `Groceries` with a Microsoft-blue list icon, tooltip and screen-reader label "Imported from Microsoft To Do" |

Rules:
- Only the exact leading sequence U+1F504 followed by U+0020 is recognised (not `🔄` + U+FE0F, not `🔁`, not `🔄` without a space). Match **once**, at position 0; a stored `🔄 🔄 X` is the imported list `🔄 X`.
- The marker is **stripped everywhere a list name is displayed** (sidebar, headers, Move-to-list menus, import dialog, search/sort by displayed name, exports) and **preserved on every write**: renaming a list keeps the marker, a list created in the app has none, a list created by the Microsoft import gets it, and the ⋯ menu toggle ("Mark as imported from Microsoft" / "Remove imported mark") adds or removes it with a server-first rename.
- Typed list names are trimmed and any leading `🔄 ` the user types is dropped, so typing the marker never marks a list by accident.
- Validate the 1,024 limit **including the marker**; the app therefore limits names to 1,021 UTF-16 code units. Whether the real API enforces the documented 1,024 limit for list titles is **unverified** (Phase 5).
- Google Tasks and other native clients show the marker as literal text, intentionally.
- Own-file export carries the display name plus an `imported` flag per list (§9.1), not the raw title.

```ts
const IMPORTED_MARKER = '🔄 ';
export function decodeListTitle(raw: string) {
  const imported = raw.startsWith(IMPORTED_MARKER);
  return { imported, name: imported ? raw.slice(IMPORTED_MARKER.length) : raw };
}
export function encodeListTitle(name: string, imported: boolean) {
  return imported ? IMPORTED_MARKER + name : name;
}
```

No further markers may be added without amending this section and the negative-scope tests.

## 4. Feature matrix: supported

| Feature | Behaviour and storage | Constraints |
|---|---|---|
| Google authorisation | GIS token client + Tasks API | Renewal needs a user gesture (§2) |
| List all task lists | `tasklists.list` | Handle pagination |
| Create/rename/delete lists | Native tasklists API | Confirm destructive operations |
| Tag a list as imported from Microsoft To Do | Rename adding/removing the `🔄 ` list-title prefix (§3), from the list's ⋯ menu | Marker hidden in the app; visible as text in native Google Tasks |
| Create/edit/delete tasks | Native tasks API | Validate and surface API errors |
| Complete/reopen tasks | Native `status` | Completion time is API-managed; reopen must null `completed` |
| Important smart view | Filter title prefix `⭐ ` across lists | Star is text in native Google Tasks |
| Notes | Native `notes` | User-authored plain text, ≤ 8,192 chars |
| Scheduled date | Native `due` | Date only, no time or reminder |
| Deadline (read-only) | Native `deadline` | Displayed, never edited |
| Subtasks | Native `parent` | One level; Google API restrictions apply |
| Manual order | Native `position`, `tasks.move` | String-compare positions among siblings |
| Reparent/reorder | `tasks.move` | Keyboard alternative required (§7) |
| Move between lists | `tasks.move` + `destinationTasklist` | Some task types restricted |
| All | Read tasks from every list, merge in memory | No extra persistence |
| Planned | Client-side filter on `due` | Overdue / today / upcoming sections |
| Completed | Client-side filter on status | Fetch hidden completed items |
| Search | Client-side over **loaded** tasks | Never claim global results before all pages load |
| Sort views | Client-side title/date/importance/completed | Does not change native order |
| List task count | Derived from fetched tasks | Clarify completed vs incomplete |
| Refresh/sync | Re-fetch authoritative records | Explicit stale/error indicators |
| Export | Download JSON/CSV of fetched native fields | No persistent metadata |
| Import from export file | Re-create lists/tasks from the app's own export | Preview, mapping, duplicate warnings |
| **Import from Microsoft To Do** | Read-only Graph import (§9.2) | One-time, in-memory tokens, no ledger stored |
| Internationalisation | English, Hebrew, Russian; RTL layout | Language is session state only |

### Smart view definitions

- **Important:** incomplete tasks from all fetched lists whose raw title begins exactly `⭐ `.
- **Planned:** incomplete tasks with a present `due`; group overdue / today / upcoming by comparing the due `YYYY-MM-DD` with the viewer's **local** calendar date (lexical comparison).
- **All:** incomplete tasks across all lists, grouped by list or date as a UI option.
- **Completed:** completed tasks across all lists including hidden ones; visually separate from active tasks.
- **Search:** case-insensitive, locale-aware match against decoded title and user notes, with an option to include completed tasks.
- **List:** top-level tasks in native `position` order with nested subtasks in native sibling order.
- **Outside the List view** subtasks appear as flat rows with a parent-title breadcrumb. **Completing a parent does not cascade**; rows show a `done/total` subtask indicator.

None of these views creates or stores membership metadata.

## 5. Explicitly unsupported features

Out of scope even if Microsoft To Do, Google's first-party UI or an alternative backend can offer them. Do not implement them with local persistence, configuration tasks, encoded titles or notes.

| Feature | Why unsupported |
|---|---|
| **My Day** with manual membership and daily reset | No native membership/date field; also not exposed by Microsoft Graph |
| List groups/folders | No group hierarchy in native tasklist resource |
| Per-list colours, wallpapers, persistent themes | No native fields; theme follows the system and is not persisted |
| Tags, categories, labels, custom priorities | No native fields; `⭐ ` covers only binary Important |
| Reminders at a specific time | `due` has no time; no reminder field |
| Custom recurring-task editing | No recurrence-rule field managed by this app |
| Notifications while the app is closed | Needs background processing |
| Persisted custom sorting independent of native order | Needs extra settings |
| Saved filters, smart lists, saved searches | Need metadata/preferences |
| Pinned tasks separate from Important | No additional marker permitted |
| Rich descriptions, comments, attachments | Not writable native task features |
| Shared lists, collaboration, assignments created by the app | No general collaboration feature |
| Durable offline editing with replay | Would need a persisted queue |
| Cross-device preferences (including UI language) | No allowed persistent place |
| Microsoft creation dates, reminders, repeat rules, categories, steps' timestamps, attachments, linked resources, groups | Cannot round-trip into native fields; reported in a downloadable import report, **never** silently encoded into Tasks |
| Activity audit trail | `updated`/`completed` insufficient |
| Persistent import ledger / "already imported" memory | Would need storage; duplicate warnings are session-only |
| Incremental sync via `updatedMin` | Not needed for v1 (full refresh only) |
| Showing Docs/Chat **assigned** tasks | `showAssigned` is off in v1; this differs from the native UI and is disclosed |

**Nuance:** display available basic fields without claiming to manage unsupported recurrence or reminder data; never infer, rewrite or erase fields the API does not expose. For repeating or assigned tasks, disable incompatible edits instead of risking data loss.

### What is not an unsupported feature

- **Planned** is computed from `due`.
- **Important** uses the permitted `⭐ ` prefix.
- **Manual ordering** is native via `position` + `tasks.move`.
- **Subtasks** are native, though not equivalent to every Microsoft To Do "Steps" workflow.
- **Temporary UI state** (selected view, expanded row, sort dropdown, search query, language, in-memory cache) is allowed but resets on reload.

## 6. REST integration

Base API: `https://tasks.googleapis.com/tasks/v1`. Courtesy quota: 50,000 queries/day per project; avoid polling beyond the rules below.

| Action | Method/path |
|---|---|
| List task lists | `GET /users/@me/lists` |
| Create list | `POST /users/@me/lists` |
| Rename list | `PATCH /users/@me/lists/{listId}` |
| Delete list | `DELETE /users/@me/lists/{listId}` |
| List tasks | `GET /lists/{listId}/tasks` |
| Create task | `POST /lists/{listId}/tasks` (supports `parent`, `previous`) |
| Update task | `PATCH /lists/{listId}/tasks/{taskId}` |
| Delete task | `DELETE /lists/{listId}/tasks/{taskId}` |
| Get task | `GET /lists/{listId}/tasks/{taskId}` |
| Move/reorder | `POST /lists/{listId}/tasks/{taskId}/move` |
| Clear completed | `POST /lists/{listId}/clear` (optional, confirm first) |

### Fetch all tasks safely

1. Page through `tasklists.list` using `nextPageToken`, `maxResults=100`.
2. For each list page through `tasks.list` with `maxResults=100`.
3. Set `showCompleted=true` and `showHidden=true` (first-party completed tasks need `showHidden`); `showDeleted=false`; `showAssigned=false`.
4. Do not label search results or counts complete until every page of every list has loaded.
5. Atomically replace the in-memory snapshot after a successful full refresh; report partial failures (a list that failed to load is shown as failed, never as empty).
6. At most 4 requests in flight.

### Create a normal / important task

```http
POST /tasks/v1/lists/{listId}/tasks
Authorization: Bearer <access-token>
Content-Type: application/json

{"title":"Sample Task Title","notes":"Optional user note","status":"needsAction"}
{"title":"⭐ Sample Task Title","status":"needsAction"}
```

`tasks.insert` places a new task **first** among its siblings unless `previous` is supplied. Importers and any bulk creation must insert sequentially, passing the previously inserted sibling as `previous` (and `parent` for subtasks) to preserve order.

### Field-write rules (PATCH semantics)

- Patch only fields the user changed; never send the full decoded title on non-title edits.
- **Reopen** a task with `{"status":"needsAction","completed":null}`.
- **Clear a due date** with `{"due":null}`. **Set** it as `YYYY-MM-DDT00:00:00.000Z`.
- Never write `position`, `parent` or `deadline` directly.

### Reorder and move

`tasks.move` with `previous=<siblingTaskId>` (omit for first), `parent=<parentTaskId>` for nesting, `destinationTasklist` for list-to-list moves. Restrictions the UI must pre-empt by **disabling** the action (not by failing):
- The `parent` and `previous` tasks must exist in the list and **must not be hidden**.
- **Assigned or repeating tasks** cannot be parents or become subtasks.
- **Completed-and-hidden tasks cannot be nested** and can only be moved to the first position.
- Repeating tasks cannot currently move between lists.
- Respect the 2,000-subtasks-per-task limit.

### Updates and conflicts

- For starring, GET a fresh title immediately before patching to avoid clobbering a native edit.
- Track `etag`/`updated`; use conditional writes only where verified in the live spike. Never claim transactional guarantees.
- Serialise mutations for the same task; undo optimistic UI on failure and re-derive from the response.
- Exponential backoff with jitter on 429/5xx; 401 → reconnect banner (§2); 403 → permission message; 404 → remove stale record.
- **Never retry a creation blindly after an ambiguous timeout**: refresh the list, look for the likely created item, and offer reconciliation to avoid duplicates.
- Sync state indicator: `up to date`, `updating`, `error`.
- Automatic refresh only on explicit user request, window focus (rate-limited, minimum 60 s apart) and a visible-tab interval of at least 5 minutes, **never** while the token is expired or the account state is ambiguous.

## 7. UI specification

### Responsive layout
**Wide:** collapsible left navigation, central task list, optional right details panel. **Narrow:** navigation drawer, full-width rows, details in an accessible sheet.

### Sidebar
- Views: **All**, **Important**, **Planned**, **Completed**.
- User lists below a divider with native names (the `🔄 ` marker stripped) and counters; add list; rename, mark/unmark as imported, clear completed and delete from a context menu. Imported lists use the list icon in a Microsoft To Do blue (about `#2564CF` in light mode, a lighter blue in dark mode, each at least 3:1 against its surface) with a tooltip and a screen-reader label "Imported from Microsoft To Do"; colour is never the only signal.
- Do **not** show My Day, Groups, Reminders, Recurrence, Themes or Tags as functioning items.
- Account chip (name/email/avatar from userinfo), Reconnect, Sign out, language selector, Import and Export entries.

### Task row
- Completion checkbox; star button; decoded title; due-date indicator; subtask count (`done/total`); optional list name; read-only deadline badge when present.
- Drag handle where native manual order is available. **Keyboard/non-drag alternative required** (Move up, Move down, Make subtask, Remove from parent) to satisfy WCAG 2.2 dragging-movements. No drag in computed sorted views unless clearly switching back to Manual.
- Selecting opens details; inline title editing preserves star.

### Details panel
- Editable decoded title and star toggle; date-only picker with clear action (no time picker); user notes editor; subtasks list with add/edit/complete/delete/reorder; move between lists when supported; delete with confirmation and cascade warning; surface API restrictions.

### Search and sorting
- In-memory search across loaded lists, debounced, with a notice while loading is incomplete.
- View-only sorting by title, due date, completion and importance; `Manual` uses native positions and dragging calls the server.

### Date rules (corrected)
- Parse `due` by taking its `YYYY-MM-DD` prefix; **do not** create a local `Date` from the timestamp.
- Format for display with `Intl.DateTimeFormat` using `timeZone: 'UTC'` on a UTC-midnight date built from that prefix, so the same calendar day shows in every time zone.
- "Today" is the viewer's local calendar date; compare dates lexically as `YYYY-MM-DD`.

### Internationalisation and accessibility
- Fluent UI v9 `FluentProvider` with `dir` set from the active language; layout uses logical properties so Hebrew renders right-to-left.
- Catalogues for `en`, `he`, `ru` with ICU plural rules (Russian has three forms). A test fails if any catalogue lacks a key present in `en`.
- Initial language from `navigator.languages`; in-session switcher; **not persisted**.
- Task titles, notes and list names render with `dir="auto"` so mixed Hebrew/Russian/English text lays out correctly regardless of UI direction.
- Keyboard navigation, visible focus, ARIA labels, live-region feedback for mutations, touch targets ≥ 44 px, screen-reader semantics, reduced motion, empty/error/loading states. Theme follows `prefers-color-scheme`; no persisted preference.
- Dates and numbers use the active locale.

## 8. Data integrity and native-client interoperability

- Never replace the full raw title with decoded text during a non-title edit.
- Only the user's explicit star action (or an explicit import of Important) may add/remove the exact `⭐ ` marker. Only the list ⋯-menu toggle, the Microsoft import (when it creates a list) or re-importing an exported list flagged `importedFromMicrosoft` may add or remove the `🔄 ` list marker; a rename always preserves it.
- Native Google Tasks displays both prefixes as literal text, intentionally.
- External native edits to any field are authoritative on refresh.
- Preserve unrecognised native values by using PATCH, never whole-object replacement. `deadline`, `links`, `assignmentInfo` are never modified.
- Do not touch assigned or recurrent tasks beyond clearly supported operations.
- Delete only after explicit confirmation; no hidden migration transforms.

## 9. Migration / import / export

### 9.1 Export and re-import of the app's own file
- User-initiated download of readable JSON (optionally CSV): raw `title`, list/task IDs, `status`, `due` (as `YYYY-MM-DD`), `notes`, parent relationship, order, `deadline` (informational). Format name and version in the header (`alttodo-export` v1). Each list carries its **display name** (without the `🔄 ` marker) and an `importedFromMicrosoft` boolean for that marker; files without the flag read as unmarked, and a list title that still starts with the marker reads as imported, so the marker survives an export and re-import either way. The CSV `list_title` column is the display name.
- Import of that file: preview, list mapping, duplicate warnings, create native lists/tasks only; Important becomes exactly `⭐ `; a list flagged `importedFromMicrosoft` is created with the `🔄 ` marker.

### 9.2 Microsoft To Do import (read-only, via Microsoft Graph)

**Authentication**
- `@azure/msal-browser` auth-code + PKCE in a **popup**, authority `https://login.microsoftonline.com/consumers` (personal accounts), delegated scope **`Tasks.Read` only**. Entra app registration: platform *Single-page application*, redirect URIs `https://alttodo.app/redirect.html` and `http://localhost:5173/redirect.html`, supported account type *Personal Microsoft accounts only*.
- MSAL cache must be **in-memory only** (no `localStorage`/`sessionStorage`; the Google sign-in items of §1 principle 6 are the only Web Storage use in the app and never hold Microsoft data); if the chosen MSAL version cannot guarantee that, implement a minimal PKCE flow instead. Tokens are discarded when the wizard finishes, is cancelled, or the page unloads.
- Microsoft hosts (`login.microsoftonline.com`, `login.live.com` in the popup, `graph.microsoft.com`) may be contacted **only while the Import wizard is open and after the user starts Microsoft sign-in**. Nothing is ever written to Microsoft.

**Read**
- `GET https://graph.microsoft.com/v1.0/me/todo/lists`; tasks via `/me/todo/lists/{id}/tasks` (use `$expand=checklistItems` where supported, otherwise `/checklistItems` per task); follow `@odata.nextLink` until exhausted; retry 429 honouring `Retry-After`.

**Mapping**

| Microsoft | Google Tasks | Notes |
|---|---|---|
| list `displayName` | new task list titled `🔄 <name>` (user may map to an existing list or skip) | The `🔄 ` imported marker (§3) is added to every list the import creates, and a title the user types never doubles it. Name collision default (applied to displayed names, marker ignored): create `"<name> (imported)"`; `wellknownListName=flaggedEmails` skipped unless ticked |
| task `title` | `title` | `importance=high` → prefix `⭐ `; `normal`/`low` → no prefix; overflow of 1,024 (with prefix) is truncated at a code-point boundary and reported |
| `body.content` | `notes` | `contentType=text` verbatim; `html` converted to plain text with an inert `DOMParser` (no script execution), line breaks preserved; overflow of 8,192 truncated and reported; formatting loss reported |
| `status=completed` | `status=completed` | Original `completedDateTime` is dropped (API-managed) and reported |
| other statuses (`notStarted`, `inProgress`, `waitingOnOthers`, `deferred`) | `needsAction` | Non-`notStarted` reported |
| `dueDateTime` | `due` (date only) | Take the date part of `dateTime` as stated, no zone conversion; time of day reported as lost |
| `checklistItems` (Steps) | subtasks (title=`displayName`, `isChecked`→completed) | Inserted in order with `parent` + `previous` |
| `reminderDateTime`/`isReminderOn`, `recurrence`, `categories`, `createdDateTime`, `hasAttachments`, `linkedResources` | **dropped** | Listed in the downloadable import report |

**Destination suggestion (19 December 2026):** when an existing Google list carries the `🔄 ` marker and its displayed name equals a Microsoft list's name (trimmed, Unicode NFKC-normalised, case-insensitive), the preview pre-selects that list as the destination instead of "A new list"; with several matches the first in list order wins. The user can always change it. The existing name-based "Already in Google Tasks" detection and the "Untick lists already in Google Tasks" button stay; the wording says "already imported" for marked matches and "same name" for unmarked ones, and the destination dropdown labels the imported lists. An unmarked same-name list is **not** pre-selected. Only the destination is suggested: there is no new skip-duplicate-tasks logic, so the duplicate warning (same title + due date) is unchanged.

**Wizard flow**: sign in → read → **preview** (lists, counts, mapping choices, duplicate warnings for same title + due in an existing list, truncation and dropped-field summary) → user confirms → sequential, cancellable creation with progress → completion screen with a downloadable report (CSV/JSON) of dropped fields and failures.

**Safety**
- Creation order and idempotency per §6 (`previous` chain; ambiguous timeouts trigger a refresh-and-reconcile, never a blind retry).
- Imports are **not idempotent across sessions** (no ledger may be stored); the wizard warns that running it twice duplicates tasks unless "merge into existing list" with duplicate warnings is chosen. Never auto-delete duplicates.
- Never claim complete fidelity with Microsoft To Do.
- Write concurrency ≤ 2; honour 429 backoff.

## 10. Security, privacy, quotas and error handling

- HTTPS only (Pages), CSP via meta tag (§2), safe text rendering (never `innerHTML` with task text; notes may be linkified with `rel="noopener noreferrer"`).
- Google consent: Tasks plus `openid email profile`. **No** Drive, Sheets, Calendar or Gmail scopes.
- Never write OAuth credentials/tokens to files, telemetry, URLs, DOM, console output, error reports, IndexedDB, cookies, Cache API or persistent logs. The **only** persisted credential is the Google access-token record in `sessionStorage` (§1 principle 6), validated strictly on read, never logged, removed on sign-out/expiry/401. Microsoft tokens and refresh tokens are never persisted.
- No analytics or third-party transmission of task data.
- Confirm list deletion and clear-completed.
- Observe quotas and pagination (§6 refresh rules).
- If a service worker exists it must not cache authenticated responses or task data.
- Clear in-memory user data immediately on sign-out or account switch; sign-out also removes both stored sign-in items.
- Production bundle must contain no secrets and no fake backend.

## 11. Test strategy and acceptance tests

### Automated test strategy (all runnable with no OAuth configured)

- **Unit (Vitest + fast-check):** title codec (property tests: round-trip, single-prefix removal, two-prefix case, emoji/FE0F negative, 1,024 boundary with prefix, empty-title rule), list-title marker codec (same properties for `🔄 `, plus name sanitising and the 1,024 limit counting the marker), date utilities incl. runs under `TZ=America/Los_Angeles`, `Asia/Jerusalem` and `Pacific/Kiritimati`, string-position comparison with 20-digit values, tree building/flattening, selectors, Graph mappers.
- **API client/repository integration (Vitest + MSW fake Tasks API):** pagination, partial failure, PATCH bodies (`completed:null`, `due:null`), `previous`/`parent` chains, move restrictions, 401/403/404/429/5xx behaviour, ambiguous-create reconciliation, serialised per-task mutations, replay after reconnect, account-switch purge.
- **Component tests (RTL + vitest-axe):** views, task row, details panel, star behaviour, keyboard reorder alternative, sign-in/expired banner, import wizard, i18n (`en`/`he`/`ru` catalogue completeness, `dir`, Russian plurals).
- **Negative-scope tests (automated):** a fetch/XHR/WebSocket interceptor asserts only allow-listed hosts are contacted (Google hosts always; Microsoft hosts only inside the import wizard after sign-in starts); spies on `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie`, `caches` assert **zero writes** to `indexedDB`, `document.cookie` and `caches`, and that Web Storage receives **only** the two whitelisted Google sign-in items (`sessionStorage['alttodo.google.token']`, `localStorage['alttodo.google.hint']`) with validated shapes, written only after a successful Google sign-in, never containing task data, Microsoft tokens or refresh tokens, and both removed on sign-out, for the full test suite; a source scan asserts that only `src/auth/sessionCache.ts` touches Web Storage and names exactly those two keys; a source/bundle scan asserts no Drive/Sheets/Calendar/Gmail scope strings and no `appDataFolder`, and that exactly two title markers exist (`⭐ ` for tasks, `🔄 ` for lists), each defined only in its own domain module.
- **Sign-in cache tests (automated, 20 December 2026):** valid, expired, near-expiry (< 5 min), malformed, extra-field and wrong-scope stored tokens; storage that throws (blocked/quota) degrades to memory only; hint-only flow including the `none` → default prompt sequence and a silent failure (popup blocked, consent required) falling back quietly to the Continue button; "Use a different account" forces the chooser and clears the hint; account switch with a mismatched hint purges old data and replaces the hint; 401-on-restore falls back to the hint flow; mid-session expiry tries the silent re-auth before the Reconnect banner; sign-out clears both items.
- **Playwright smoke (fake mode):** sign in (fake), create/star/complete/reorder/import preview; reload keeps the session within its validity but loses all UI state; a new tab with only the hint shows "Continue as <email>" and signs in with one click; sign-out then reload shows the plain sign-in with both items gone.
- **Coverage gates:** ≥ 90 % lines and branches on `src/domain`, `src/api`, `src/data`, `src/import`; ≥ 80 % overall.
- **CI:** type-check, lint, unit/integration, build, bundle checks, then Pages deploy on `main`.

### Title and star (required)

1. A new normal task is written with title exactly `Sample Task Title`.
2. Starring it patches the title to `⭐ Sample Task Title`.
3. Unstarring restores exactly `Sample Task Title`.
4. Refreshing or using another browser reproduces Important from the literal prefix.
5. A task externally edited to begin with `⭐ ` appears important after refresh.
6. Editing notes, due date or completion leaves the raw title untouched.
7. Renaming a star-prefixed task preserves exactly one application-added leading marker.
8. An unrelated emoji, `⭐` without a following space, or `⭐`+U+FE0F is not Important.
9. A title at maximum length fails safely if starring would exceed 1,024 characters.
10. No app-metadata-like strings are ever inserted into title or notes.
33. Starring a task with an empty title is disabled.

### Native functionality (required)

11. All lists and all task pages load; partial API failures are distinguishable from zero tasks.
12. Create, edit, complete, reopen and delete a task; verify in native Google Tasks.
13. Create and rename a list; verify in native Google Tasks.
14. Create and reorder subtasks; verify parent and positions after resynchronising.
15. Drag reorder a task, reload, confirm native order persists.
16. Planned uses `due` only; no reminder-time UI appears.
17. Important/All/Completed are correct across multiple lists.
18. Search includes notes and handles Unicode plus paginated results.
19. Completed tasks from first-party clients are fetched (`showCompleted`+`showHidden`).
20. 401, 403, 404, 429 and 5xx recover without duplicate inserts.
21. Concurrent native edits cause refresh/reconciliation, not silent clobbering.
22. Export/import round-trip preserves only supported native fields, the star convention and the imported-list marker; omissions are reported.
29. A `due` of `2026-12-18T00:00:00.000Z` displays as 18 December in every time zone, and "Planned" grouping uses the local calendar date.
30. Reopening sends `completed:null`; clearing a due date sends `due:null`.
31. Sibling order uses string comparison of `position` (including 20-digit values).
32. A 401 first tries the hinted silent re-auth and, only if that fails, shows the Reconnect banner; no popup is opened by a background refresh; pending mutations are replayed exactly once after reconnect, and an account change (different `sub`) purges all in-memory data and replaces the hint.
34. Move actions are disabled for hidden, assigned, repeating and completed-hidden tasks as per §6.
35. Read-only `deadline` is displayed and never modified by any write.

### Microsoft import (required)

36. Graph fixtures map as specified in §9.2: importance→⭐, Steps→subtasks, html→plain text, due date without zone shift, completion, truncation, dropped-field report.
37. Import creation uses a `previous` chain so order is preserved; an ambiguous timeout does not duplicate.
38. Microsoft tokens are never persisted (in any storage) and Microsoft hosts are contacted only inside the import wizard.

### Imported-list marker (required, added 19 December 2026)

42. The list codec round-trips any name; recognises one leading `🔄 ` only; treats `🔁`, `🔄`+U+FE0F, `🔄` without a space and the task star as plain text; adds and removes the marker idempotently; counts the marker against the 1,024 limit.
43. The marker is never displayed (sidebar, headers, Move-to-list menus, search/sort, exports), is preserved by renaming, is absent from lists created in the app, and typing it does not mark a list.
44. Imported lists show the Microsoft-blue icon with a tooltip and screen-reader label; the icon colour has at least 3:1 contrast on every light and dark surface it can sit on; the ⋯ menu toggle adds and removes the marker server-first and handles errors like other list renames.
45. Lists created by the Microsoft import carry the marker (existing lists are never marked by an import); the own-file export and re-import round-trip it.
46. The import preview pre-selects a marked same-name list as the destination (trim, Unicode and case-insensitive; first of several), does not pre-select an unmarked same-name list, keeps the existing warning, the untick button and the new-list name-collision rule, and labels imported lists in the destination dropdown.
47. Live (Phase 5): the `🔄 ` prefix round-trips through the real Tasks API and the Google Tasks UI shows it as plain text.

### Google sign-in cache (required, added 20 December 2026)

48. After a successful Google sign-in exactly two items exist: `sessionStorage['alttodo.google.token']` (JSON `{accessToken, expiresAt, scope, email}`) and `localStorage['alttodo.google.hint']` (the bare email). Nothing is written before a successful sign-in, on a denied or cancelled sign-in, or without a Tasks-scoped token; nothing else (task data, language, theme, view, Microsoft tokens, refresh tokens) is ever written.
49. On load a well-formed, Tasks-scoped token with at least 5 minutes left restores the session without a prompt; an expired, near-expiry, malformed, oversized, extra-field or wrong-scope record is discarded; a 401 on the first Tasks call discards the token and falls back to the hint flow.
50. With only a hint the sign-in card shows "Continue as <email>" and "Use a different account"; Continue tries `prompt: 'none'` then the default prompt; a silent attempt that fails or is blocked leaves the Continue button with no error banner; "Use a different account" clears the hint and forces the account chooser.
51. Sign-out removes both items; an account switch with a mismatched hint purges old in-memory data and replaces the hint; blocked or throwing storage degrades to in-memory behaviour without a crash or banner; the token never appears in the DOM, a URL, the console or an error report.
52. Live (Phase 5): reload within the hour stays signed in; a new tab shows "Continue as <email>" and signs in with one click and no chooser; the no-gesture silent attempt's behaviour per browser is recorded; sign-out clears both keys in DevTools; GIS `prompt: 'none'` + hint behaviour confirmed (G-spike).

### UX quality (required)

39. `en`/`he`/`ru` catalogues are complete; Hebrew renders `dir="rtl"`; Russian plurals correct; titles use `dir="auto"`.
40. vitest-axe reports no violations on the main views; every drag action has a keyboard alternative.
41. The Pages build uses base `/` (custom domain root), ships a CSP meta tag and `redirect.html`, contains no secrets or fake backend, and no page references the former project path `/replace-ms-todo/`.

### Negative scope checks (required)

23. Network allow-list: only Google Tasks/GIS/userinfo hosts, plus Microsoft hosts inside the import wizard; never Drive, Sheets, Calendar, Gmail or a custom server.
24. No `appDataFolder`, config list/task, JSON/base64 title prefix or notes metadata; exactly two title markers exist (`⭐ ` on tasks, `🔄 ` on lists) and nothing else is encoded in a title.
25. No task/app metadata, Microsoft tokens or refresh tokens in browser persistent storage; the only persisted items are the two Google sign-in items of §1 principle 6 (acceptance 48); no persistent offline queue.
26. No feature labelled My Day, groups, reminder time, recurrence editor or tags in functional UI.
27. Reloading forgets ephemeral UI state (language, theme, view, search) but does not alter Google Tasks data; the Google session itself survives a reload while the token is valid (acceptance 49).
28. Native Google Tasks shows every saved task title as legible text.

### Traceability

| Group | Automated before OAuth | Live check after OAuth (Phase 5) |
|---|---|---|
| Star/codec 1–10, 33 | all | 4, 5, 28 confirm against real Google data |
| Native 11, 16–18, 20, 22, 29–32, 34–35 | all (MSW fake) | 12–15, 19, 21 require real Google data |
| Microsoft 36–38 | all (fixtures) | one real personal-account import dry run |
| List marker 42–46 | all (fake Tasks/Graph) | 47: real Tasks API round trip and Google Tasks UI display; list-title limit spike |
| Sign-in cache 48–51 | all (fake auth, GIS stub, in-memory Storage) | 52: reload, Continue as, silent-attempt per browser, sign-out keys, `prompt:'none'` spike |
| UX 39–41 | all | visual review on desktop and mobile |
| Negative 23–27 | all | 28 manual in native Google Tasks |

## 12. Delivery phases

**Phase 0 — scaffold:** Vite/React/TS strict/Fluent UI v9, ESLint/Prettier, Vitest/RTL/MSW/fast-check/vitest-axe/Playwright, CI, Pages workflow, `docs/`.

**Phase 1 — domain and data:** codec, date and position utilities, tree/selectors, HTTP client with retry/backoff/concurrency, Tasks client, repository, in-memory cache and mutation queue, `AuthController` interface with fake and real (GIS) adapters, fake backend. Complete unit/integration tests.

**Phase 2 — UI:** layout, views, details panel, search/sort, drag + keyboard reorder, i18n (en/he/ru), accessibility, fake-mode demo.

**Phase 3 — import/export:** own-file export/import; Microsoft Graph importer (MSAL adapter behind an interface, Graph client, mappers, wizard, report) tested with fixtures.

**Phase 4 — production safety:** negative-scope tests, CSP, bundle checks, coverage gates, Pages deployment, unsupported-feature disclosure, privacy policy page.

**Phase 5 — OAuth wiring and live verification (with the owner):** create Google Cloud project/consent screen/client ID and Entra app registration, set `VITE_GOOGLE_CLIENT_ID`/`VITE_MS_CLIENT_ID`, run the live checklist and an API-behaviour spike confirming: nesting depth, title trimming, list-title length limit and the `🔄 ` list marker round trip, ETag/`If-Match` support, `completed:null`/`due:null` behaviour, move restrictions, that MSAL leaves no persisted storage, and (20 December 2026) the GIS sign-in-cache behaviour: whether `requestAccessToken({prompt: 'none', login_hint})` returns a token without any UI when consent already exists, which error it returns when it cannot (so `needsInteraction` classification in `src/auth/google.ts` is right), whether a no-gesture attempt is blocked as a popup in Chrome, Edge, Firefox and Safari, and how Testing-mode consent expiry (about 7 days) affects the cached flow. If `prompt: 'none'` does not behave as expected, change `HINT_PROMPTS` in `src/auth/google.ts` (for example to `['']`) and record the change in Implementation notes.

## 13. Definition of done

V5.1 is complete when all supported features work from a static GitHub Pages client against the Google Tasks API, the only custom durable representations are the literal `⭐ ` task-title prefix and the literal `🔄 ` list-title prefix, native ordering is respected, every unsupported metadata-dependent feature is removed or explicitly marked unsupported, the Microsoft import is read-only and leaves nothing persisted, the only Web Storage use is the two documented Google sign-in items (§1 principle 6), all automated acceptance tests and coverage gates pass, and the Phase 5 live checklist has been executed.

## 14. Official references (checked 18 December 2026)

- [Google Tasks REST API](https://developers.google.com/workspace/tasks/reference/rest)
- [Task resource](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks)
- [Tasklist resource](https://developers.google.com/workspace/tasks/reference/rest/v1/tasklists)
- [tasks.list](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/list)
- [tasks.insert](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/insert)
- [tasks.move](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/move)
- [Native task ordering](https://developers.google.com/workspace/tasks/order)
- [Tasks API scopes](https://developers.google.com/workspace/tasks/auth)
- [Tasks API limits](https://developers.google.com/workspace/tasks/limits)
- [Google Identity Services token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)
- [Microsoft Graph To Do API](https://learn.microsoft.com/graph/api/resources/todo-overview)
- [MSAL.js for browser SPAs](https://learn.microsoft.com/entra/identity-platform/tutorial-single-page-app-react-prepare-spa)

## Appendix A — Changes from V5

| # | Area | Change |
|---|---|---|
| 1 | Dates | Date-only `due` handled with no time-zone conversion; write as UTC midnight; clear with `null` |
| 2 | Reopen | Reopen sends `completed:null` |
| 3 | Ordering | `position` compared as string |
| 4 | Limits | Added notes 8,192, 2,000 subtasks/task, 50,000 queries/day, UTF-16 title count, concurrency cap 4 |
| 5 | `deadline` | New native field displayed read-only, never modified |
| 6 | Move rules | Explicit hidden/assigned/repeating/completed-hidden restrictions; UI disables instead of failing |
| 7 | Auth | No automatic popups; Reconnect banner; replay after 401; full refresh after reconnect; account-switch purge using userinfo `sub` |
| 8 | Star | Empty-title rule; derive from server response; FE0F not recognised; documented rename ambiguity |
| 9 | Views | Flat subtask rows with breadcrumb outside List; no cascade completion; `showAssigned=false` disclosed |
| 10 | Accessibility | Keyboard alternative to drag; `dir="auto"` titles; RTL |
| 11 | Testing | Added test strategy, fake mode, coverage gates, negative-scope tooling, traceability, tests 29–41 |
| 12 | Hosting | GitHub Pages: base path, meta CSP, no routing, Actions deploy, correct Google origin |
| 13 | Consent | Sensitive-scope warning, Testing mode, verification notes |
| 14 | Microsoft | Added read-only Graph importer (§9.2) with allow-listed exception to the Google-only network rule |
| 15 | Identity | Added `openid email profile` scopes |
| 16 | Stack/i18n | Fluent UI v9; English/Hebrew/Russian |
| 17 | Bulk creation | `tasks.insert` places new tasks first; importers use a `previous` chain |

## Implementation notes

Decisions and interpretations recorded while implementing Phases 0–4 (18 December 2026). Items marked **(unverified)** rest on an assumption about the real Google or Microsoft service and are on the Phase 5 spike list in `docs/PHASE5-LIVE-VERIFICATION.md`.

### Titles, stars and writes

- 2026-12-18 — Empty titles are rejected on create and rename; typed titles are trimmed. The star control is disabled when the title text is empty (§3 rule), and the editor never stores a bare `⭐ `.
- 2026-12-18 — Rename and star both `GET` a fresh title immediately before the `PATCH` (§6 "Updates and conflicts"); the UI re-derives all state from the server response.
- 2026-12-18 — Reopening always sends `{"status":"needsAction","completed":null}`; clearing a due date sends `{"due":null}`; clearing notes sends `{"notes":null}` **(unverified)**.
- 2026-12-18 — Reorder is **server-first**, not optimistic: the UI waits for `tasks.move` and then re-reads the sibling order. Cross-list moves refresh both lists. Mutations are serialised per list (stricter than the per-task rule in §6) to keep sibling `previous` chains consistent.
- 2026-12-18 — A 403 whose reason is `rateLimitExceeded`, `userRateLimitExceeded` or `quotaExceeded` is treated like 429 (backoff and retry); any other 403 is a permission error.
- 2026-12-18 — If the reconcile fetch after an ambiguous create timeout itself fails, the create surfaces `UnconfirmedCreateError` and is **never** replayed.

### Move, nesting and restricted tasks

- 2026-12-18 — Repeating tasks are detected through an assumed `recurrence` field and assigned tasks through `assignmentInfo` **(unverified; the real field names are a Phase 5 spike item)**.
- 2026-12-18 — Move rules implemented in `src/domain/moveRules.ts`: hidden and completed-hidden tasks may only move to the first position; assigned and repeating tasks cannot be nested or change list; _Make subtask_ is disabled when the task already has subtasks, when the intended parent is itself a subtask, or when the parent already has 2,000 children.
- 2026-12-18 — The app creates only one level of nesting and renders deeper data it may read without failing (§3).
- 2026-12-18 — Completing a parent does not cascade (spec default); whether Google cascades on its side is **unverified**.
- 2026-12-18 — Assigned tasks are never shown (`showAssigned=false`, disclosed in _About and limitations_).

### Fake backend assumptions (to be checked against the real API)

- 2026-12-18 — The fake Tasks server models one level of nesting, refuses deletion of the default list, places inserted tasks first unless `previous` is given, defaults `maxResults` to 20, treats PATCH `completed:null` / `due:null` as "clear the field", and, on `clear`, marks completed tasks hidden while still returning them when `showHidden=true`. "Clear completed" in the UI keeps them visible in _Completed_ and asks for confirmation.

### Authentication and sessions

- 2026-12-18 — A 401 expires the session only if the rejected token is still the current one; the HTTP client reads the token _after_ waiting on the concurrency semaphore.
- 2026-12-18 — Automatic refresh (focus, 5-minute interval) is skipped while writes are pending or parked and while the session is not plainly signed-in; it never opens a popup.
- 2026-12-18 — The account-switch purge (different `sub`) happens synchronously, before any data of the new account is rendered. If a re-sign-in popup is cancelled the GIS adapter reverts to the previous state.
- 2026-12-18 — MSAL is configured with `cacheLocation: 'memoryStorage'`. §9.2 requires that no persistent browser storage is used and that a minimal PKCE flow replaces MSAL if that cannot be guaranteed; the guarantee is **unverified until the Phase 5 live check**. If the live check finds persisted storage, `src/import/microsoftAuth.ts` must be replaced with a minimal PKCE popup adapter before the import is used.
- 2026-12-18 — The MSAL module is loaded with a dynamic `import()` when the import wizard opens, so that the sign-in click opens its popup without an `await` delay (popup-blocker risk, to be checked in Safari in Phase 5). The Microsoft session is disposed right after the data is read, before any Google writes.

### UI

- 2026-12-18 — Icons are inline SVG (no icon package). Details open as a drawer on narrow screens. Language, theme and view selection are never persisted; the initial view is _All_ and search is global across lists. In the list view the _Completed_ section starts collapsed.

### Import and export

- 2026-12-18 — Duplicate detection (same title + due date, §9.2) looks at top-level tasks of the target list only.
- 2026-12-18 — CSV export and the import report CSV neutralise spreadsheet formulas (leading `=`, `+`, `-`, `@`, tab, CR are prefixed with an apostrophe) and are therefore **not** re-importable; only the JSON export is. CSV downloads carry a UTF-8 BOM.
- 2026-12-18 — A Microsoft title that already starts with `⭐ ` is imported with a single star (no double prefix). An empty title is imported as `(untitled)`.
- 2026-12-18 — Completed tasks are created first and then completed; for a parent with steps, the parent is completed after its children. Imports into an existing list append after the last open top-level task. `createdDateTime` is reported once per import rather than per task.
- 2026-12-18 — Export is disabled while the task snapshot is incomplete (a list failed to load). Own-file import limits: 8,000,000 characters, 2,000 lists, 10,000 tasks.
- 2026-12-18 — The Graph client reads `$expand=checklistItems` and falls back to per-task `/checklistItems` on a 400/501 answer. If Graph answers 200 but silently omits `checklistItems`, steps would be lost **(unverified; Phase 5 spike)**. A Graph `@odata.nextLink` is rejected unless its origin is `https://graph.microsoft.com`.
- 2026-12-18 — If the Google session expires during an import, the import stops (state `stopped`) and the report marks the task in flight as `task_unconfirmed`. The wizard cannot be closed (Esc or outside click) while an import runs. A new list whose name collides gets the suffix `(imported)`, the default being `My Tasks (imported)`.
- 2026-12-19 — While reading Microsoft To Do, a list whose tasks Graph refuses (403, 404, 400, 5xx or a malformed answer) no longer aborts the whole import: the preview names the list and the HTTP status, the rest is imported, and the report gets a `list_unreadable` entry. Sign-in expiry, throttling, network errors and cancelling still stop the read, as does the case where no list at all can be read. After an import, the wizard lists by name (up to 10) the lists that were unreadable, failed or were skipped, and the failed or unconfirmed tasks; the full list stays in the downloadable report.
- 2026-12-19 — To make a repeat import easy without storing anything, the preview marks each list whose name already exists in Google Tasks (same name, or the same name with the `(imported)` / `(imported N)` suffix) and offers one button, "Untick lists already in Google Tasks", that unticks them. Lists the user deliberately sent to an existing list are left ticked. The default selection is unchanged (every list is ticked except flagged email), because silently unticking a list that merely shares a name with an unrelated Google list would drop it from the import.

### Imported-list marker (owner request, 2026-12-19)

- 2026-12-19 — The owner wanted lists imported from Microsoft To Do to be recognisable, and a re-import to suggest the matching list. A literal `🔄 ` (U+1F504 plus one space) at the start of a Google TaskList title now means "imported from Microsoft To Do". This is the **second and last** custom durable representation after the task-title `⭐ ` prefix; §0, §1, §3, §4, §7, §8, §9, §11 and §13 were amended in place and a "List marker protocol" subsection was added to §3. Nothing else is encoded in a list title.
- 2026-12-19 — Codec and hiding: `src/domain/listMarker.ts` mirrors the star codec (`decodeListTitle`, `encodeListTitle`, `setImportedOnRawListTitle`, `isImportedListTitle`). Only one leading marker is recognised. The repository snapshot exposes `ListView` (`TaskList` plus `imported`) whose `title` is already the display name, so the sidebar, headers, Move-to-list menus, search and sort, the import dialog and the exports never see the prefix. Writes keep it: renaming a list preserves the marker, a list created in the app has none, and a list created by the Microsoft import gets it. A leading marker typed by the user in a list name is dropped (`sanitizeListName`), so it cannot silently mark a list; the lone name `🔄` stays a legitimate plain name. A title that someone hand-wrote as `🔄 🔄 X` displays as `🔄 X`.
- 2026-12-19 — Length: Google documents a 1,024-character title limit for task lists. Real enforcement is **unverified (Phase 5 spike)**. The marker takes 3 UTF-16 code units, so the app caps a list name at 1,021 and reports `too_long` before sending, counting the marker. If the real limit turns out to be lower, only the two constants in `listMarker.ts` change.
- 2026-12-19 — Toggle: the list ⋯ menu has "Mark as imported from Microsoft" and "Remove imported mark", implemented as a server-first rename that adds or removes the marker (404 handling like any list rename, no request if nothing changes), with a live-region announcement. This lets the owner tag lists imported before the marker existed.
- 2026-12-19 — Appearance: an imported list's sidebar icon is `#2564CF` in light mode and `#5B9CF3` in dark mode (`src/ui/importedColor.ts`), both at least 3:1 against every Fluent light or dark surface the icon can sit on (asserted in `App.imported.test.tsx`). Colour is not the only signal: the icon has a tooltip and a visually hidden label "Imported from Microsoft To Do" (translated into Hebrew and Russian).
- 2026-12-19 — Re-import suggestion: a marked existing list whose display name equals a Microsoft list name (trim, NFKC, case-insensitive; the first in list order if several) is pre-selected as the destination instead of "A new list". An unmarked same-name list is not pre-selected, and the existing "Already in Google Tasks" warning, the untick button and the duplicate-task warning are unchanged (owner decision: only the destination is suggested, no new skip-duplicate logic). The dropdown labels marked lists "imported". For new lists the name-collision suffix is applied to display names. Names are normalised for matching only; the stored name is not altered.
- 2026-12-19 — Own-file export: each list has an optional boolean `importedFromMicrosoft` and a `title` that is the display name; `EXPORT_VERSION` stays 1 because the field is optional. Reading is tolerant: a file without the flag reads as unmarked, and a list title that still starts with the marker reads as imported. A Microsoft import always marks the lists it creates; a file import marks only flagged lists. The CSV `list_title` column is the display name. The field is named `importedFromMicrosoft` rather than reusing the marker text so the source scan can keep each marker literal in a single module.
- 2026-12-19 — Scans: `src/safety/sourceScan.test.ts` now asserts that exactly two title markers exist: the `🔄` literal may appear in non-test source only in `domain/listMarker.ts`, `i18n/` and `fake/`, the `⭐` literal only in `domain/title.ts`, `i18n/` and `fake/`, and `STAR` and `IMPORTED_MARKER` are each defined exactly once, in those domain modules. The About dialog, `privacy.html` and the README now describe both markers.

### Version footer (owner request, 2026-12-20)

- 2026-12-20 — The sign-in card and the end of the sidebar show a muted line `Version <hash> · built <date time>` so a deploy can be checked at a glance. It is build metadata, not state: nothing is persisted and no request is made. Vite `define` injects `__BUILD_INFO__` (`tools/buildInfo.ts`): the 7-character short hash and the full SHA come from `GITHUB_SHA` (CI and manual workflow runs), else `git rev-parse HEAD`, else `dev` (the build never fails because git is missing); the build time is one ISO-8601 UTC instant captured per build.
- 2026-12-20 — Rendering (`src/ui/versionFormat.ts`, `VersionLine.tsx`): the instant is formatted at runtime with `Intl.DateTimeFormat` in the viewer's time zone and the active UI language (en, he, ru), short date and time with two-digit parts, so a locale decides 12 h or 24 h (English shows AM/PM, Hebrew and Russian 24 h). One parameterised message per language is split on placeholders, never concatenated; the hash and the time sit in `<bdi dir="ltr">` so Hebrew digits keep their order; the tooltip carries the full SHA and the ISO time; an invalid or missing time falls back to the hash alone.
- 2026-12-20 — Link: for a real SHA the hash is a plain `<a target="_blank" rel="noopener noreferrer">` to `https://github.com/<owner>/<repo>/commit/<sha>`. It is a user-initiated navigation, so there is no `connect-src` or CSP change and the source scan still sees no `github.com` host in shipped `src/` (the URL is composed in the build tool and accepted only if it matches the exact commit-URL pattern). A `dev` build shows `Version dev` as plain text.
- 2026-12-20 — Tests are deterministic: Playwright builds with a fixed `GITHUB_SHA`/`GITHUB_REPOSITORY` (`e2e/constants.ts`), unit tests pass the build info as a prop, and `scripts/check-bundle.mjs` fails a build in which `__BUILD_INFO__` was left undefined or the time is not a valid ISO instant, and, when `GITHUB_SHA` is set (CI), when the bundle lacks that commit's 7-character and full hash.

### Google sign-in cache (owner decision, 2026-12-20)

- 2026-12-20 — The owner had to sign in to Google on every page load and chose to relax the no-persistence rule **for Google sign-in only**. Exactly two items are now persisted, both by one module (`src/auth/sessionCache.ts`, injectable `Storage`; the only file that may touch Web Storage): `sessionStorage['alttodo.google.token']` = `{accessToken, expiresAt, scope, email}` and `localStorage['alttodo.google.hint']` = the bare email. §0, §1 principle 6, §2 (step 7 and "Session and account handling"), §9.2, §10, §11 (negative scope, new "Google sign-in cache" acceptance items 48–52) and §13 were amended in place. Microsoft tokens (MSAL stays `memoryStorage`), refresh tokens, task data, language, theme, view, caches and queues are still never persisted; IndexedDB, app-set cookies and the Cache API are still never written.
- 2026-12-20 — **Security trade-off, accepted by the owner.** While the token record is in `sessionStorage` it is readable by any script running in the page for up to about an hour. Mitigations: the strict CSP (no inline script, no third-party script hosts except Google Identity Services), the Tasks-only scope (no Drive, Gmail, Calendar or Sheets), tab-scoped `sessionStorage` (gone when the tab closes, not shared with other tabs), no third-party scripts other than GIS, strict shape/type/size validation on read, removal on sign-out, expiry, validation failure and 401, and a rule that the token is never logged, put in a URL or the DOM, or included in an error report. The localStorage hint is a non-secret email address used only as `login_hint`.
- 2026-12-20 — Behaviour: a stored token that is well-formed, carries the Tasks scope and has at least 5 minutes left (`MIN_VALID_MS`) is restored on load; identity (`sub`, name, picture) is re-read with one userinfo call because only the four fields above are stored; the token is treated as _unverified_ until the first Tasks response is not 401 (`HttpClient.onAuthorized` → `markVerified`), and a 401 while unverified discards it and falls back to the hint flow instead of showing the Reconnect banner. With only a hint the controller makes one silent attempt on load (no gesture: `prompt: 'none'`, then `''`); a blocked popup or any error goes back quietly to the "Continue as" card, no banner. Continue and mid-session renewal use the same `HINT_PROMPTS` sequence (`['none', '']`); once a `none` attempt reports that interaction is needed, later clicks go straight to the default prompt. "Use a different account" clears the hint and uses `prompt: 'select_account'`. A mid-session expiry first tries the silent renewal (state `expired` with `reconnecting: true`, banner hidden) and only then shows the existing Reconnect banner. A different `sub` than before purges the in-memory data (unchanged) and replaces the hint.
- 2026-12-20 — Robustness: every storage access is in `try/catch`, so blocked, full or missing storage degrades to in-memory only without a crash or banner; a stored value that fails validation is deleted. Nothing is written until a sign-in succeeds with the Tasks scope and an email. The fake auth (`FakeAuthController`) takes the same `SessionCache`, so the e2e suite exercises restore, Continue as and sign-out without Google. Unit tests use an in-memory Storage (`src/test/memoryStorage.ts`); the storage-spy guard whitelists only these two keys with validated values (`src/test/guards.ts`); the lint rules and source scan that forbid Web Storage are relaxed for exactly `src/auth/sessionCache.ts`, and the scan requires that file to name exactly the two keys.
- 2026-12-20 — **Unverified without a real Google login (Phase 5 spike, `docs/PHASE5-LIVE-VERIFICATION.md`):** whether GIS `requestAccessToken({prompt: 'none', login_hint})` returns a token without UI when consent exists and which error it gives otherwise; whether a no-gesture attempt is blocked as a popup in Chrome, Edge, Firefox and Safari (the code already falls back silently); and that an app in Testing mode can be forced to re-consent after about 7 days (publishing status "In production" avoids it, but needs Google verification for the sensitive Tasks scope). If `none` misbehaves, change `HINT_PROMPTS` in `src/auth/google.ts`.

### Tooling and delivery

- 2026-12-18 — jsdom tests use a small shim that removes the `aria-hidden` Fluent's tabster puts on open dialogs, because jsdom's accessibility tree differs from a real browser; the Playwright suite asserts the real behaviour in Chromium.
- 2026-12-18 — The bundle checker only flags a `client_secret` that is assigned a quoted value; MSAL's parameter-name constant `client_secret` is a known false positive of a plain substring check.
- 2026-12-18 — `vite preview` and `vite build` both use the Pages base `/replace-ms-todo/`; the dev server uses `/`. `style-src` keeps `'unsafe-inline'` (Fluent UI, §2). The CI workflow runs on Node 24; local development also works on Node 26. _(Superseded on 2026-12-19: see "Custom domain" below; every build now uses `/`.)_
- 2026-12-18 — A manual workflow run on `main` also deploys, so the owner can rebuild with newly set repository variables without a commit.
- 2026-12-18 — `docs/SPEC.md` and `docs/archive/` are excluded from Prettier so the spec text stays byte-for-byte as agreed.
- 2026-12-19 — Icons follow the AltToDo logo (`branding/alttodo-logo.svg`). `public/favicon.svg` is a simplified small-size variant of it (same colours, larger star, bolder check) because the full logo is muddy at 16–32 px; `public/favicon.ico` (16, 32 and 48 px) and the full-bleed 180 px `public/apple-touch-icon.png` are generated by `npm run icons` (`scripts/generate-icons.mjs`, Playwright's Chromium) and committed. `index.html` and `privacy.html` link them with root-relative hrefs, so Vite adds the `base` (`/replace-ms-todo/` now, `/` after a move to a domain root). A decorative inline-SVG `LogoMark` shows the logo on the sign-in card and the sidebar header (no image request, so no CSP change). `redirect.html` is a technical page with no brand mark and no `img-src`, so it has no icon. The bundle checker now requires the three icon files and their base-prefixed links on `index.html` and `privacy.html`.

### Custom domain (2026-12-19)

- 2026-12-19 — The owner set the Pages custom domain `alttodo.app` (DNS outside this repository; HTTPS certificate issued by GitHub after the switch). The former project URL `https://meir-pletinsky.github.io/replace-ms-todo/` now answers with a 301 to the custom domain, so the site is served from the **root** and the build no longer has a path prefix. Consequences, all of which supersede earlier text in this spec:
  - Vite `base` is `/` for build, preview and dev (§2 "Hosting on GitHub Pages", acceptance test 41). `scripts/check-bundle.mjs` now rejects `./assets/…` and any built page that still contains `/replace-ms-todo/`.
  - Authorised Google origin: `https://alttodo.app` (§2); Entra SPA redirect URI: `https://alttodo.app/redirect.html` (§9.2). The MSAL redirect URI is derived from `window.location.origin` + `import.meta.env.BASE_URL` + `redirect.html`, and the privacy link in _About and limitations_ the same way, so a future change of host or base needs no code change.
  - The CSP needs no `github.io` host; no `CNAME` file is committed because the deployment is an Actions artifact (a deploy does not change the custom-domain setting in the repository's Pages configuration).
  - Google only accepts a non-`localhost` origin over HTTPS, so live sign-in on the deployed site needs the certificate and **Enforce HTTPS** (Phase 5 checklist, section 1 and 3).
