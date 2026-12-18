# Microsoft To Do-inspired client for Google Tasks

**Version 5.0 | 18 December 2026 | Implementation specification**

> **Decisive V5 constraint:** Google Tasks API is the **only persistent data service**. The **only application-defined persistent marker** is the literal `⭐ ` at the beginning of a task title, denoting Important. Do **not** store application metadata in Google Drive (`appDataFolder` or otherwise), Sheets, Calendar, a configuration task/list, notes, descriptions, extra prefixes, IDs encoded in titles, localStorage/IndexedDB, or a custom backend. The ordinary Google Tasks `notes` field remains available **solely for user-authored notes**. Native list and task fields are not considered application metadata.

This specification replaces the metadata-dependent portions of V4 revised. Features unable to meet the constraint are explicitly **unsupported**, not simulated by hidden storage.

## 1. Product goal

Create a responsive, accessible static web app inspired by Microsoft To Do, authenticated with a consumer Google account, operating directly on that user's Google Tasks data. Interoperability with the native Google Tasks UI takes priority over feature parity with Microsoft To Do.

**Principles**
1. Google Tasks owns all persisted records and native ordering.
2. A task's existing title stays human-readable in native clients.
3. `⭐ ` is the **one** application-specific persistent convention.
4. All other supported behaviour is either native Google Tasks functionality or a stateless derived view.
5. Do not silently substitute a different feature for a missing Microsoft To Do feature.
6. Browser memory may hold current UI state and an in-memory cache, but **no persistence** of app-specific preferences or state.
7. No application database, server API, Drive scopes, or background automation.

## 2. Architecture and suggested stack

- Static SPA, e.g. TypeScript + React + Vite (suggested; equivalent frameworks acceptable).
- HTTPS hosting with no application server; configure allowed JavaScript origins in Google Cloud.
- Google Identity Services (GIS) browser OAuth token client.
- Google Tasks REST API v1 exclusively; use OAuth scope `https://www.googleapis.com/auth/tasks` for read/write.
- UI layers: `AuthController` -> `TasksApiClient` -> `TaskRepository` -> selectors/view models -> components.
- In-memory normalized cache keyed by `(taskListId, taskId)`; invalidated/refreshed after mutations.
- An in-memory request queue, retry/backoff, and abort controller. No persisted mutation queue.
- No PWA offline task editing: a service worker may cache static assets only if it cannot persist task or application data.

### Google Cloud setup

1. Create/select a Google Cloud project; enable Google Tasks API.
2. Configure OAuth consent screen and app branding, audience and test users/publication as appropriate.
3. Create a **Web application** OAuth client ID and configure actual HTTPS origin(s); localhost is permitted for development as allowed in Google configuration.
4. Load GIS; initialise the token client with the Tasks scope and client ID.
5. Obtain the access token after a user gesture, call Tasks API with `Authorization: Bearer <token>`.
6. Deal with consent denial, expiry, account switching and revocation. Never embed a client secret.
7. Store access tokens **in memory only**; when they expire, request a fresh token through the supported user flow.

**Authentication note:** Google sign-in and authorisation are distinct concepts. An access token authorises Tasks calls. Extra identity scopes are optional and should not be requested merely to manipulate Tasks.

## 3. Allowed persistent data model

### Native `TaskList`
- `id`, `title`, `updated`, `etag`, and API-managed fields.
- Create, rename, delete and list task lists using native operations.
- No list-group marker, list colour convention, configuration list or custom properties.

### Native `Task`
- `id`, `title`, `notes`, `status`, `due`, `completed`, `parent`, `position`, `updated`, `etag`, API-managed flags and links.
- `status` is `needsAction` or `completed`.
- `due` is **date only in practice**; the API discards the time component. Treat this as a scheduled day, not a time-of-day reminder.
- `parent` and `position` are read-only in resource bodies; use `tasks.insert`/`tasks.move` query parameters to establish hierarchy/order.
- Task `notes` hold user content only. Never append parseable or hidden machine metadata.
- Treat assigned tasks and hidden/repeating tasks cautiously: some mutations and hierarchy operations have API restrictions.

### Star protocol: only exception

| State | Exact stored `title` | Shown in replacement app |
|---|---|---|
| Not important | `Sample Task Title` | `Sample Task Title` |
| Important | `⭐ Sample Task Title` | star control active + `Sample Task Title` |
| Unstarred again | `Sample Task Title` | star control inactive + `Sample Task Title` |

Rules:
- Only the exact leading sequence U+2B50 followed by U+0020 is recognised.
- Match **once**, at position 0. Do not remove any other emoji or whitespace.
- When toggling Important on, prepend `⭐ ` if absent; when toggling off, remove **one** exact prefix.
- When renaming, edit the displayed core title and preserve the existing star state.
- Inserting a normal task stores exactly the entered plain title.
- If a native client edits the prefix, the replacement app reflects it on the next refresh.
- Ambiguity: a legitimate user title beginning with `⭐ ` is interpreted as Important. Do not introduce escaping or additional metadata to resolve this: document the convention.
- A title edited to include two prefixes is recognised as Important; remove only the first on unstar, leaving the second as user content. Offer user editing if desired.
- Respect the API's 1,024-character title limit **including the prefix**; validate before saving.
- A failed update must revert the optimistic star UI and report the failure.

```ts
const STAR = '⭐ ';
export function decodeTitle(raw: string) {
  const important = raw.startsWith(STAR);
  return { important, text: important ? raw.slice(STAR.length) : raw };
}
export function encodeTitle(text: string, important: boolean) {
  return important ? STAR + text : text;
}
function setStarOnRawTitle(raw: string, important: boolean) {
  const current = decodeTitle(raw);
  return encodeTitle(current.text, important);
}
```

Do not use JSON, base64, URL encoding, zero-width characters, hidden delimiters, task notes, or any other storage trick.

## 4. Feature matrix: supported

| Feature | Behaviour and storage | Constraints |
|---|---|---|
| Google account authorisation | GIS + Tasks API | Browser token refresh requires user interaction |
| List all task lists | `tasklists.list` | Handle pagination |
| Create/rename/delete lists | Native tasklists API | Confirm destructive operations |
| Create/edit/delete tasks | Native tasks API | Validate and surface API errors |
| Complete/reopen tasks | Native task `status` | Completion time is API-managed |
| Important smart view | Filter title prefix `⭐ ` across lists | Star is text in native Google Tasks, not Google's own priority property |
| Notes | Native `notes` | User-authored plain text only |
| Scheduled date | Native `due` | Date only, no time or reminder |
| Subtasks | Native parent relationship | Apply Google API restrictions |
| Manual order | Native `position`, `tasks.move` | Order built from position across siblings |
| Reparent/reorder subtasks | Native `tasks.move` | Subject to parent/hidden/repeating restrictions |
| Move task between lists | Native `tasks.move` with `destinationTasklist` | Some task types restricted |
| All | Read tasks from every visible user list and merge in memory | No extra persistence |
| Planned | Client-side filter of tasks with `due` | May display today, upcoming, overdue sections |
| Completed | Client-side filter on completion status | Request hidden-completed items appropriately |
| Search | Client-side title and notes search of **loaded** tasks | Avoid claiming global results until every page loaded |
| Sort views | Client-side title, date, importance and completed sorting | Does not change native manual order unless explicitly dragged |
| List task count | Derived from fetched tasks | Clarify completed/incomplete count |
| Responsive UI/keyboard accessibility | UI implementation | Session preferences only |
| Refresh/sync | Re-fetch authoritative Google API records | Explicit stale/error indicators |
| Export | On-demand download of JSON/CSV of fetched native fields | No persistent metadata added |
| Import | On-demand creation of valid native lists/tasks | Preview, mapping, deduplication safeguards |

### Smart view definitions

- **Important:** incomplete tasks from all fetched lists whose raw title begins exactly `⭐ `.
- **Planned:** incomplete tasks with a present native `due`; group overdue, today, upcoming using the viewer's current time zone.
- **All:** incomplete tasks across all lists, grouped by list or date as a UI option.
- **Completed:** completed data fetched across all lists, including hidden completed tasks when requested; visually separate from active tasks.
- **Search:** case-insensitive locale-aware matching against decoded title and user notes, with a choice to include completed tasks.
- **List:** top-level tasks in native `position` order with nested subtasks in their native sibling order.

None of these views creates or stores membership metadata.

## 5. Explicitly unsupported features

These are **out of scope for V5** even if Microsoft To Do, Google's first-party UI or an alternative backend can offer them. Do not implement them with local persistence, configuration tasks, encoded titles or notes.

| Feature | Why unsupported in V5 |
|---|---|
| **My Day** with manually selected membership and daily reset | No native Google Tasks membership/date-of-selection field; persistence would require extra metadata |
| List groups/folders | No group hierarchy in native tasklist resource |
| Per-list colours, wallpapers and themes that follow the user | No native persistent fields for those preferences |
| Tags, categories, labels and custom priority levels | No native task fields; `⭐ ` covers only binary Important |
| Reminders at a specific time | Tasks API `due` does not retain time and does not expose a custom reminder field |
| Custom recurring task creation/editing and recurrence engine | Public task resource does not expose a recurrence-rule field for V5 to manage |
| Notification schedules and notifications while app is closed | Need scheduling/permission and reliable background processing beyond this design |
| Application-specific custom sorting persisted independently of native task order | Would require extra settings; native manual order is supported |
| Saved filters, smart lists, searches or smart-view membership | Require metadata/preferences other than native task fields |
| Pinned tasks (separate from Important) | No additional marker permitted |
| Rich task descriptions, comments, attachment uploads | Not native writable task features in the selected Tasks API data model |
| Shared lists, collaboration, assignments created by the app | No general Tasks API collaboration feature defined for this product |
| Durable offline creation/editing with later replay | Requires a persisted local queue; V5 allows only online writes |
| Cross-device application preferences | No allowed persistent place to save those settings |
| Original Microsoft To Do creation dates, reminder rules, repeat rules or group metadata when migrating | Cannot round-trip into supported native fields; export as a separately downloaded archive if desired, **never** silently encode into Tasks |
| Activity audit trail or user-defined history | Native `updated`/`completed` are insufficient for a full event log |

**Important nuance:** Google first-party Tasks may show repeating tasks or times for items made there. V5 should **display available basic fields without claiming to manage unsupported recurrence or reminder information**; do not infer, rewrite or erase fields the API does not expose. For repeated/assigned tasks, disable incompatible edits rather than risk data loss.

### What is not an unsupported feature

- **Planned** can be calculated from `due` without storing metadata.
- **Important** can use the explicitly permitted `⭐ ` prefix.
- **Manual ordering** is native and persistent via `position` + `tasks.move`.
- **Subtasks** are native, though not equivalent to every Microsoft To Do "Steps" workflow.
- **Temporary UI state** such as selected sidebar view, expanded row, active sort dropdown, search query and an in-memory cache is allowed, but resets on reload.

## 6. REST integration

Base API: `https://tasks.googleapis.com/tasks/v1`.

| Action | Method/path |
|---|---|
| List task lists | `GET /users/@me/lists` |
| Create list | `POST /users/@me/lists` |
| Rename list | `PATCH /users/@me/lists/{listId}` |
| Delete list | `DELETE /users/@me/lists/{listId}` |
| List tasks | `GET /lists/{listId}/tasks` |
| Create task | `POST /lists/{listId}/tasks` |
| Update task | `PATCH /lists/{listId}/tasks/{taskId}` |
| Delete task | `DELETE /lists/{listId}/tasks/{taskId}` |
| Get task | `GET /lists/{listId}/tasks/{taskId}` |
| Move/reorder task | `POST /lists/{listId}/tasks/{taskId}/move` |
| Clear completed | `POST /lists/{listId}/clear` (optional, confirm first) |

### Fetch all tasks safely

1. Page through `tasklists.list` using `nextPageToken`.
2. For each list, page through `tasks.list` (default page size can be small; choose `maxResults` within limits).
3. Set `showCompleted=true` and `showHidden=true` for complete display of completed items; set `showDeleted=false` for normal views.
4. Consider `showAssigned` only if the app explicitly supports viewing assignment-origin tasks. Mark them as potentially restricted.
5. Load until page tokens exhausted before labelling search/counts as complete.
6. Atomically replace the in-memory list snapshot after a successful full refresh; report partial failures instead of silently presenting partial totals.

### Create a normal task

```http
POST /tasks/v1/lists/{listId}/tasks
Authorization: Bearer <access-token>
Content-Type: application/json

{"title":"Sample Task Title","notes":"Optional user note","status":"needsAction"}
```

### Create an important task

```http
POST /tasks/v1/lists/{listId}/tasks
Authorization: Bearer <access-token>
Content-Type: application/json

{"title":"⭐ Sample Task Title","status":"needsAction"}
```

### Reorder

Use `tasks.move` with `previous=<siblingTaskId>` to position after a sibling (or omit for first), and `parent=<parentTaskId>` for nesting. Use `destinationTasklist` for supported list-to-list moves. Do not attempt to write `position` or `parent` directly.

### Updates and conflicts

- Patch only fields the user changed. For starring, retrieve/reconcile a fresh title before patching to reduce accidental overwrite of an edit from a native client.
- Track API `etag` and `updated`, check availability of conditional writes for the specific request path; never claim transactional guarantees if unavailable.
- Serialize mutations for the same task. Undo optimistic UI on failures.
- Use exponential backoff with jitter on 429/5xx; handle 401 with reauthorisation, 403 with permission readouts, 404 by removing stale records.
- Never retry non-idempotent creation blindly after an ambiguous timeout: refresh and offer user reconciliation to avoid duplicates.
- Show an explicit sync state (`up to date`, `updating`, `error`).

## 7. UI specification

### Responsive layout

**Wide:** collapsible left navigation, central task list, optional right task details panel.  
**Narrow:** navigation drawer, full-width rows, details in an accessible sheet or route.

### Sidebar

- Views: **All**, **Important**, **Planned**, **Completed**.
- User-created task lists below a divider, native list names and counters.
- Add list; rename and delete via list context menu.
- **Do not show My Day, Groups, Reminders, Recurrence, Themes, Tags** as functioning menu items.

### Task row

- Completion checkbox; Important star button; decoded title; due-date indicator; subtask count; optional list name.
- Keyboard focus, accessible labels and status changes.
- Drag handle when native manual ordering is available; do not offer drag reorder in a computed sorted view unless clearly switching back to manual.
- Selecting opens task details; inline title editing preserves star.

### Details panel

- Editable decoded title and Important toggle.
- Due/scheduled **date only** picker with clear action (no time picker).
- User notes multiline editor, never auto-generated metadata.
- Subtasks list with add/edit/complete/delete/reorder.
- Move between native lists when supported.
- Delete with confirmation; surface API restrictions and potential cascading effects.

### Search and sorting

- In-memory search across loaded lists; debounce entry, explain partial loading.
- View-only sorting by title, due date, completion and importance.
- `Manual` option uses native positions; dragging calls the server, not merely array reordering.
- Nonpersistent preference selection is acceptable during the open session.

### Accessibility and localisation

- Keyboard navigation and visible focus; ARIA labels and live feedback for mutations.
- Mobile touch targets, screen reader semantics, reduced motion, empty/error/loading states.
- Unicode-safe titles including Hebrew/Russian, bidirectional text and right-to-left layout where applicable.
- Display dates using user device locale/time zone, but preserve the API's date-only semantics.

## 8. Data integrity and native-client interoperability

- Never replace the full raw title with decoded text during a non-title edit.
- Only the user's explicit star action may add/remove the exact `⭐ ` marker.
- Native Google Tasks displays the prefix as literal text, which is intentional.
- External native edits to `title`, `notes`, `due`, `status`, `parent` and `position` are taken as authoritative upon refresh.
- Preserve unrecognised native task values/limitations by avoiding whole-object replacements.
- Do not touch existing shared/assigned/recurrent tasks beyond clearly supported operations.
- Delete only after explicit user confirmation; no hidden migration transformations.

## 9. Migration / import / export

### Export

- Download human-readable JSON (and optionally CSV) from the browser.
- Native fields may be exported in an archive, including raw `title`, list/task IDs, date, notes and status.
- Export is a **user-initiated file download**, not persistent app metadata in Google or the browser.

### Import

1. Accept a local JSON/CSV migration file.
2. Preview items, list mapping, unsupported fields and potential duplicate matches.
3. Create native task lists and tasks only with supported fields.
4. Convert Important to exactly `⭐ `; never prefix non-important titles.
5. Map description to `notes` only if it is actual user note content; never insert encoded migration instructions.
6. Map dates to date-only `due`, explaining any lost time-of-day details.
7. Reconstruct subtasks/position when the API permits; clearly flag failed or ineligible relationships.
8. Omit fields such as My Day, recurrence, reminders, tags, groups and personalisation from live storage. Offer a separate downloadable report of dropped fields.
9. Review generated records after import; avoid automatic destructive deduplication.

Do not claim complete fidelity with a Microsoft To Do export unless a real export format has been independently validated. Importers should be modular and format-specific.

## 10. Security, privacy, quotas and error handling

- Use HTTPS, CSP and safe text rendering (`textContent`, not raw HTML).
- Scope consent to Google Tasks only. Do not request Drive, Sheets, Calendar or Gmail scopes.
- Never write OAuth credentials/tokens to a file, telemetry, URL, localStorage, IndexedDB or persistent logs.
- Avoid transmitting user task data to analytics or third parties.
- Handle rotated/expired tokens and consent cancellation gracefully.
- Protect against accidental destructive writes; show confirmation for list deletion and clear completed.
- Observe API quotas and pagination; minimise excessive polling by refreshing on user request, focus and suitable intervals while visible.
- If a service worker exists, disallow persistent caching of authenticated HTTP responses and task data.
- Avoid background refresh while account state is ambiguous; clear in-memory user records immediately on sign-out/account switch.

## 11. Acceptance tests

### Title and star (required)

1. A new normal task is written with title exactly `Sample Task Title`.
2. Starring it patches the title to `⭐ Sample Task Title`.
3. Unstarring restores exactly `Sample Task Title`.
4. Refreshing or using another browser reproduces Important from the literal prefix.
5. A task externally edited to begin with `⭐ ` appears important after refresh.
6. Editing notes, due date or completion leaves the raw task title untouched.
7. A star-prefixed task rename preserves exactly one application-added leading marker.
8. An unrelated emoji or `⭐` without a following space is not interpreted as Important.
9. A title at maximum length fails safely if starring would exceed 1,024 characters.
10. No strings resembling app metadata are ever inserted into title or notes.

### Native functionality (required)

11. All lists and all task pages load; partial API failures are distinguishable from zero tasks.
12. Create, edit, complete, reopen and delete a task; verify in native Google Tasks.
13. Create and rename a list; verify in native Google Tasks.
14. Create and reorder subtasks; verify parent and native positions after resynchronising.
15. Drag reorder a task, reload, and confirm server-native order persists.
16. Planned uses `due` only; no reminder-time UI appears.
17. Important/All/Completed selectors are correct across multiple lists.
18. Search includes notes and handles Unicode plus paginated results.
19. Completed tasks from first-party clients are fetched using applicable hidden/completed options.
20. Simulate 401, 403, 404, 429 and 5xx and check recovery without duplicate inserts.
21. Concurrent native-client edits cause refresh/reconciliation rather than silent clobbering.
22. Export/import round-trip preserves only supported native fields and the star convention; unsupported details are reported as omitted.

### Negative scope checks (required)

23. No requests to Drive, Sheets, Calendar or a custom server.
24. No `appDataFolder`, config list/task, JSON/base64 title prefix or notes metadata.
25. No task/app metadata in browser persistent storage or a persistent offline queue.
26. No feature labelled My Day, groups, reminder time, recurrence editor or tags in functional UI.
27. Reloading the app forgets ephemeral UI state but does not alter native Google Tasks data.
28. Native Google Tasks shows every saved task title as legible text.

## 12. Delivery phases

**Phase 1: foundation**
- Google Cloud registration, GIS, API client, list/task CRUD, error states, and exact star codec.
- Read native position and parent and render nested task rows.

**Phase 2: Microsoft To Do-inspired UX**
- Important, All, Planned, Completed, search, date picker, notes, subtasks, manual drag ordering, mobile details panel.
- Strong accessibility and native-client testing.

**Phase 3: production safety**
- Pagination, concurrency and retry handling, restricted native tasks, import preview/export, acceptance tests, quota/consent review.
- Publish unsupported-feature disclosure prominently.

## 13. Definition of done

V5 is complete when all supported features work from a static browser client entirely against the Google Tasks API, the only custom durable representation is the literal `⭐ ` title prefix, native ordering is respected, every unsupported metadata-dependent feature is removed or explicitly marked unsupported, and the negative-scope acceptance tests pass.

## 14. Official references (checked 18 December 2026)

- [Google Tasks REST API](https://developers.google.com/workspace/tasks/reference/rest)
- [Task resource and supported fields](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks)
- [Tasklist resource](https://developers.google.com/workspace/tasks/reference/rest/v1/tasklists)
- [Tasks list pagination and hidden/completed options](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/list)
- [Create task APIs](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/insert)
- [Native task ordering](https://developers.google.com/workspace/tasks/order)
- [Tasks move API](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/move)
- [Google Identity Services browser token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)
- [Google Tasks API quotas](https://developers.google.com/workspace/tasks/limits)
