# Phase 5 — OAuth wiring and live verification (owner checklist)

This is the step-by-step checklist for **Phase 5** of [`SPEC.md`](SPEC.md) §12. Phases 0–4 (everything that can be built and tested without OAuth) are done and automated. Phase 5 needs a human with a Google account and a Microsoft account, because it needs real OAuth clients and real Google/Microsoft data.

Order of work:

1. [Create the Google Cloud project, consent screen and Web client ID](#1-google-cloud-oauth-client)
2. [Create the Microsoft Entra app registration](#2-microsoft-entra-app-registration)
3. [Put the two client IDs where the build reads them](#3-configure-the-client-ids)
4. [Smoke-test sign-in locally and on the deployed site](#4-first-sign-in)
5. [Run the live acceptance checks](#5-live-acceptance-checks)
6. [Run the API-behaviour spike](#6-api-behaviour-spike)
7. [Do a real Microsoft To Do import dry run](#7-microsoft-to-do-import-dry-run)
8. [Visual and device review](#8-visual-and-device-review)
9. [Record the results and close Phase 5](#9-record-the-results-and-close-phase-5)

Ground rules while testing:

- **Use a scratch Google Tasks list** (for example "AltToDo test") created in the native Google Tasks UI. Do not run destructive checks on lists you care about. The first time you sign in, look at the app's _About and limitations_ dialog.
- **Never commit or share** access tokens, and never create a client secret for either OAuth client. Both client IDs are public identifiers; a secret is neither needed nor supported.
- The app persists nothing. Anything you see in browser storage for the app's origin (other than what the checks below say) is a bug: record it.

---

## 1. Google Cloud OAuth client

Console: <https://console.cloud.google.com/>. Google renames menus from time to time; the current names are given first, older names in brackets.

1. **Create a project.** Project picker → **New project** → name `alttodo` (any name works) → **Create**, then select it.
2. **Enable the API.** **APIs & Services → Library** → search **Google Tasks API** → **Enable**.
3. **Configure the consent screen** (**Google Auth Platform**, formerly _APIs & Services → OAuth consent screen_):
   1. **Get started** / **Branding**: App name `AltToDo`, your email as _User support email_ and _Developer contact_. Optionally upload the logo `branding/alttodo-logo-120.png` (square PNG, 120×120, well under Google's 1 MB limit; `branding/alttodo-logo-1024.png` and the editable `branding/alttodo-logo.svg` are also provided). In Testing mode the app domain and authorised domains may stay empty; if you want to fill them in, use _Application home page_ `https://alttodo.app`, _Application privacy policy link_ `https://alttodo.app/privacy.html` and authorised domain `alttodo.app` (Google only requires domain verification when you later publish or submit for verification).
   2. **Audience**: choose **External**. Make sure **Publishing status = Testing** (do **not** click _Publish app_).
   3. **Audience → Test users → Add users**: add every Google account you will sign in with (up to 100). Accounts not listed here get "Access blocked: AltToDo has not completed the Google verification process".
   4. **Data access → Add or remove scopes**: select exactly these four, then **Update** and **Save**:
      - `openid`
      - `.../auth/userinfo.email`
      - `.../auth/userinfo.profile`
      - `https://www.googleapis.com/auth/tasks` (Google Tasks API, **sensitive**: an unverified app shows a warning screen, which is expected in Testing mode)
   5. Do **not** add any Drive, Sheets, Calendar or Gmail scope (the app must never request them).
4. **Create the OAuth client** (**Clients → Create client**, formerly _Credentials → Create credentials → OAuth client ID_):
   1. **Application type: Web application**, name `AltToDo web`.
   2. **Authorised JavaScript origins** (origin only: scheme + host [+ port], **no path and no trailing slash**):
      - `https://alttodo.app`
      - `http://localhost:5173`

      The site is served from the root of the custom domain `alttodo.app`. Google accepts non-`localhost` origins only over HTTPS, so sign-in on the deployed site works once GitHub has issued the certificate and **Enforce HTTPS** is on (Repository → Settings → Pages). The former origin `https://meir-pletinsky.github.io` now redirects to `https://alttodo.app/` and cannot be used for sign-in; remove it from this list.

   3. **Authorised redirect URIs**: leave empty (the token popup flow does not use them).
   4. **Create**, then copy the **Client ID** (`…apps.googleusercontent.com`). Ignore or close any client secret shown; do not download or store it.
5. Allow a few minutes (occasionally up to a few hours) for origin changes to take effect.

## 2. Microsoft Entra app registration

Console: <https://entra.microsoft.com/> → **Entra ID → App registrations** (or <https://portal.azure.com/> → _App registrations_). The registration has to live in a directory (tenant); any free one works. If you only have a personal Microsoft account and no directory yet, create a free Azure account first. The registration itself is still restricted to personal accounts below.

1. **New registration**:
   - Name: `AltToDo`
   - **Supported account types: Personal Microsoft accounts only**
   - Redirect URI: platform **Single-page application (SPA)**, value `https://alttodo.app/redirect.html`
   - **Register**.
2. **Authentication** → under the _Single-page application_ platform **Add URI** `http://localhost:5173/redirect.html` → **Save**. (If the registration already lists the old `https://meir-pletinsky.github.io/replace-ms-todo/redirect.html`, remove it: that address now redirects to the custom domain and is no longer used.) Check that:
   - both URIs are listed under **Single-page application**, not under _Web_ (a _Web_ registration makes the token redemption fail with `AADSTS9002326`);
   - implicit grant/hybrid flow checkboxes are **off**;
   - **Certificates & secrets** has no secrets.
3. **API permissions → Add a permission → Microsoft Graph → Delegated permissions** → tick **`Tasks.Read`** (only this one) → **Add permissions**. You may remove the default `User.Read`; the app does not request it. Personal accounts consent for themselves at sign-in; no admin consent is needed.
4. **Overview**: copy the **Application (client) ID**. The app signs in against the authority `https://login.microsoftonline.com/consumers`.

## 3. Configure the client IDs

Both are read at **build time** as `VITE_GOOGLE_CLIENT_ID` and `VITE_MS_CLIENT_ID`.

### Local development

1. Copy `.env.example` to `.env.local` (git-ignored) and fill in both values.
2. Free port 5173 and start the dev server on exactly that port, because the OAuth origins above are fixed to it:
   ```sh
   npx vite --port 5173 --strictPort
   ```
   (`npm run dev` is equivalent when the port is free; Vite silently picks 5174 if 5173 is busy, which Google rejects with `origin_mismatch`.)

### GitHub Pages (deployed site)

Use repository **variables**, not secrets (the values are public and end up in the bundle):

1. Repository → **Settings → Secrets and variables → Actions → Variables → New repository variable**, once for `VITE_GOOGLE_CLIENT_ID` and once for `VITE_MS_CLIENT_ID`. Or with the CLI as the repository owner:
   ```sh
   gh variable set VITE_GOOGLE_CLIENT_ID --repo meir-pletinsky/replace-ms-todo --body "<google client id>"
   gh variable set VITE_MS_CLIENT_ID     --repo meir-pletinsky/replace-ms-todo --body "<microsoft client id>"
   ```
2. Rebuild and redeploy: **Actions → "CI and deploy" → Run workflow** on `main` (or `gh workflow run ci.yml --repo meir-pletinsky/replace-ms-todo --ref main`). A manual run on `main` deploys; wait for the **Deploy to GitHub Pages** job to finish.
3. Open <https://alttodo.app/> in a private window. The "Sign-in is not configured for this deployment yet" message must be gone. (The old address <https://meir-pletinsky.github.io/replace-ms-todo/> now redirects here.) A deploy does not change the custom domain, which is a repository Pages setting, and the workflow needs no `CNAME` file.
4. **After every deploy, verify the build footer.** The sign-in card and the end of the sidebar show `Version <7-character hash> · built <local date time>`. The hash must match the latest `main` commit (`git rev-parse --short=7 origin/main`, or the commit list on GitHub; the hash is a link to that commit) and the time must be the time of the workflow run in your own time zone. A hash that does not match, or `Version dev`, means the old build is still cached or the deploy did not publish.

## 4. First sign-in

Do this once locally at `http://localhost:5173/` (the dev server serves the app at the root, like the production site) and once on the deployed site.

- [ ] Click **Sign in with Google**. The popup opens from the click, shows the "Google hasn't verified this app" screen (expected in Testing mode), lists Tasks access plus basic profile, and after consent the app shows your lists and the account chip (name/email/avatar).
- [ ] Browser DevTools → **Application**: **Local storage, Session storage, IndexedDB, Cookies and Cache storage for the app's own origin are empty** (cookies set by `accounts.google.com` belong to Google's origin and are fine). Repeat after signing in, after a mutation and after signing out.
- [ ] DevTools → **Console**: no Content-Security-Policy violation messages (blocked script/style/connect/frame).
- [ ] **Sign out** returns to the sign-in screen, clears all task data from the page and revokes the token.
- [ ] Reload: the app is back on the sign-in screen with default language, view and search (nothing remembered).

If the popup shows `Error 400: origin_mismatch`, `redirect_uri_mismatch`, `invalid_client` or `access_denied`, see [Troubleshooting](#troubleshooting).

## 5. Live acceptance checks

These are the checks from the traceability table in `SPEC.md` §11 that need real Google data. Use native Google Tasks (<https://tasks.google.com/> or the Tasks side panel in Gmail/Calendar) as the independent witness. Numbers are the acceptance test numbers from the spec.

- [ ] **12 — Task lifecycle.** In AltToDo create a task, edit its title and notes, set and clear a due date, complete it, reopen it, delete it (confirm the dialog). After each step reload native Google Tasks and confirm the same state, including that a reopened task is no longer completed.
- [ ] **13 — Lists.** Create a list and rename it in AltToDo; verify both in native Google Tasks.
- [ ] **14 — Subtasks.** Create three subtasks under one task and reorder them (drag and the keyboard Move up/Move down actions). Reload AltToDo and native Google Tasks: parent and order match.
- [ ] **15 — Drag reorder.** Drag a top-level task to a new position, reload AltToDo and native Google Tasks: the native order persisted.
- [ ] **19 — Completed from other clients.** Complete several tasks in native Google Tasks, including ones that Google hides after completion. Refresh AltToDo: they appear in _Completed_ and, for a completed task with subtasks, are not lost.
- [ ] **21 — Concurrent edits.** Open a task in AltToDo's details panel, change its title and notes in native Google Tasks, then star it in AltToDo. The native title/notes change must **not** be overwritten (the star flow fetches the title first). Refresh and confirm no silent clobbering.
- [ ] **4 — Important persists.** Star a task with the star control, reload AltToDo (and open a different browser): it is still Important and the _Important_ view lists it.
- [ ] **5 — External star.** In native Google Tasks edit another task's title so it starts with `⭐ ` (star, space). After refresh in AltToDo it is Important. Also confirm that `⭐` without a following space and `⭐` followed by a variation selector are **not** treated as Important.
- [ ] **28 — Legibility.** In native Google Tasks every task you starred in AltToDo reads `⭐ <title>` as ordinary text and every list marked as imported reads `🔄 <name>`; no other markers, IDs, JSON or extra characters appear in any task or list title or in any notes field.
- [ ] **47 — Imported-list marker round trip.** In AltToDo open a list's **⋯** menu and choose **Mark as imported from Microsoft**: the sidebar icon turns blue with the tooltip "Imported from Microsoft To Do", the name shown in AltToDo is unchanged, and native Google Tasks (<https://tasks.google.com/>) shows the list as `🔄 <name>`. Rename the list in AltToDo: the native title keeps the `🔄 ` prefix. Choose **Remove imported mark**: the prefix disappears natively and the icon turns plain again. Rename the list natively to start with `🔄 ` (emoji, space) and refresh AltToDo: it is shown as imported with no emoji in the name. Check that `🔄` without a space, `🔁 ` and a list created in AltToDo with a typed leading `🔄 ` do **not** become imported lists.

Additional live checks recommended while you are at it (they cover the real GIS popup and token lifecycle that fakes cannot):

- [ ] **Expiry and Reconnect.** After roughly an hour of idleness (or by removing the app at <https://myaccount.google.com/connections> and then acting in the app) the **Session expired — Reconnect** banner appears; **no popup opens on its own**; make a change while expired, press **Reconnect**, and verify the change is applied exactly once and the data is refreshed.
- [ ] **Account switch.** Sign in with account A, then choose **Use a different account** in the sidebar and sign in as account B: A's tasks disappear immediately and only B's are shown.
- [ ] **Popup blocker.** Sign-in works from a plain click in Chrome, Edge, Firefox and Safari (desktop) without the browser blocking the popup.
- [ ] **Pagination.** If you have a list with more than 100 tasks, the sidebar count and the list match native Google Tasks.
- [ ] **Sync indicator and errors.** Disconnect the network in DevTools and press refresh: the error state is shown and the existing data is not replaced by an empty list.

## 6. API behaviour spike

The spec records assumptions about Google Tasks and Microsoft Graph that cannot be proven against fakes (`SPEC.md` §12 Phase 5, "Implementation notes"). Confirm each one and write the real result down in the table in [section 9](#9-record-the-results-and-close-phase-5). Where the result differs, the right-hand column says what to change.

### Getting a token for direct API calls

Most items can be verified through the UI with DevTools → **Network** open. For direct calls, copy the Tasks access token **after `Bearer `** from the `Authorization` header of any `tasks.googleapis.com` request in the Network tab (it expires within an hour; treat it like a password and never paste it into a chat, issue or file). Then, in PowerShell:

```powershell
$env:TASKS_TOKEN = Read-Host 'token'        # paste, do not echo into history
$h = @{ Authorization = "Bearer $env:TASKS_TOKEN" }
$base = 'https://tasks.googleapis.com/tasks/v1'
Invoke-RestMethod -Headers $h -Uri "$base/users/@me/lists"   # sanity check
# helper: send JSON (the path may carry a query string, e.g. "/lists/$L/tasks?parent=$A")
function Send($m, $u, $b) { Invoke-RestMethod -Method $m -Headers $h -Uri "$base$u" -ContentType 'application/json' -Body ($b | ConvertTo-Json -Depth 5) }
# example: $A = (Send Post "/lists/$L/tasks" @{ title = 'A' }).id
# $null becomes JSON null:  Send Patch "/lists/$L/tasks/$A" @{ due = $null }
# conditional write (G3):   Invoke-RestMethod -Method Patch -Headers ($h + @{ 'If-Match' = $etag }) -Uri "$base/lists/$L/tasks/$A" -ContentType 'application/json' -Body '{"title":"x"}'
```

Use a scratch list id (`$L`) in every call below, and delete the scratch data afterwards.

### Google Tasks

| #   | Check                                                | How                                                                                                                                                                                                                                                                                  | Spec assumption → if different                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | **Nesting depth**                                    | `Send Post "/lists/$L/tasks" @{title='A'}` → id `A`; insert `B` with `?parent=A` (`Send Post "/lists/$L/tasks?parent=$A" …`); insert `C` with `?parent=B`. Then `GET` all three and look at `parent`.                                                                                | One level only. If the API accepts two levels, the app still renders them (no change needed); if it rejects the insert (400), the existing UI rules already prevent it. Record the actual behaviour.                                                                                                                                                                                                                                                           |
| G2  | **Title trimming**                                   | Insert titles `⭐ ` (star + space only), `⭐ x ` (trailing space), `  x` (leading spaces), then `GET` each and compare `title` byte for byte.                                                                                                                                        | A bare `⭐ ` may be trimmed to `⭐`, which is why the star is disabled for empty text. If the API **preserves** it nothing changes; if it trims **internal/leading** characters, record it and revisit `src/domain/title`.                                                                                                                                                                                                                                     |
| G3  | **ETag / `If-Match`**                                | `GET` a task and note `etag`. `PATCH` it with header `If-Match: <etag>`; then `PATCH` again with the **old** etag.                                                                                                                                                                   | Not used by the app yet. If the second call returns `412 Precondition Failed`, conditional writes are possible; record it as an option. If ignored, the app's "fetch before star" approach remains the only protection.                                                                                                                                                                                                                                        |
| G4  | **`completed:null` and `due:null`**                  | Complete a task, `PATCH {status:'needsAction'; completed:$null}`, `GET`: `completed` must be gone. Set a due date, `PATCH {due:$null}`, `GET`: `due` must be gone.                                                                                                                   | Both clear the field. If either is rejected or ignored, change the PATCH bodies in `src/data/repository.ts` (reopen / clear-due) and the corresponding assertions in the repository tests.                                                                                                                                                                                                                                                                     |
| G5  | **Clearing notes**                                   | Give a task notes, `PATCH {notes:$null}` and `GET`.                                                                                                                                                                                                                                  | The app sends `notes: null` (`src/data/repository.ts`). If the API rejects `null`, send `''` instead.                                                                                                                                                                                                                                                                                                                                                          |
| G6  | **Move restrictions**                                | Try `POST /lists/$L/tasks/{id}/move` with `previous`/`parent` pointing at (a) a hidden completed task, (b) a completed-and-hidden task as a child, (c) a repeating task (see G7), (d) `destinationTasklist` for a repeating task.                                                    | The app disables these moves in the UI (`src/domain/moveRules.ts`). Confirm the server rejects exactly those; if the server **allows** something the UI blocks (or blocks something the UI allows) adjust `moveRules`.                                                                                                                                                                                                                                         |
| G7  | **Repeating tasks: which field exposes recurrence?** | In native Google Tasks create a task with **Repeat** set. `GET` it through the API and read the JSON.                                                                                                                                                                                | The app assumes a `recurrence` field (`isRepeating` in `src/domain/moveRules.ts`, `src/domain/types.ts`). **If the field is named differently or absent, update `isRepeating`, the `TaskRecord` type and the fake server** — otherwise the UI will not disable moves/edits for repeating tasks.                                                                                                                                                                |
| G8  | **Assigned tasks**                                   | If you can, assign a task to yourself from Google Docs/Chat; confirm that it is **not** shown (`showAssigned=false`) and that `assignmentInfo` is the field present when you request it with `showAssigned=true`.                                                                    | The app hides assigned tasks and detects assigned tasks through `assignmentInfo`. Adjust `isAssigned` if the field name differs.                                                                                                                                                                                                                                                                                                                               |
| G9  | **Completing a parent**                              | Complete a parent task (once via the API, once in native Google Tasks) and `GET` its subtasks; also complete all subtasks and check the parent.                                                                                                                                      | Spec default: **no cascade**. If Google cascades, update the details-panel copy and the expectations in the UI tests that assume independent completion.                                                                                                                                                                                                                                                                                                       |
| G10 | **Clear completed**                                  | `POST /lists/$L/clear`, then list with `showCompleted=true&showHidden=true`.                                                                                                                                                                                                         | The app assumes the cleared tasks are marked hidden but are still returned with `showHidden=true`, so they stay in _Completed_. If they vanish, reword the "Clear completed" confirmation to say they are removed from view.                                                                                                                                                                                                                                   |
| G11 | **Default list**                                     | In AltToDo try deleting your default list ("My Tasks").                                                                                                                                                                                                                              | The API may refuse; the app shows the API error. Confirm the message is clear and nothing disappears locally.                                                                                                                                                                                                                                                                                                                                                  |
| G12 | **Insert order / `previous` chain**                  | Insert task X without `previous` (appears first) and Y with `previous=X`.                                                                                                                                                                                                            | `tasks.insert` puts new tasks first unless `previous` is given. Confirm; the import relies on the `previous` chain.                                                                                                                                                                                                                                                                                                                                            |
| G13 | **List-title marker and limit**                      | `Send Post "/users/@me/lists" @{title='🔄 scratch'}`, then `GET` it and compare `title` byte for byte; `PATCH` the title to `🔄 scratch 2` and `GET` again. Then insert lists whose titles are 1,024 and 1,025 characters long **including** the `🔄 ` prefix (3 UTF-16 code units). | The prefix is stored verbatim and survives PATCH. Google documents a 1,024-character limit for list titles; the app caps a name at 1,021 so the marked title fits (`MAX_LIST_NAME_LENGTH` in `src/domain/listMarker.ts`). If 1,024 is rejected or the real limit is lower or counts differently, change the two constants there and the boundary tests. If the emoji is stripped or altered, the whole list marker (SPEC §3) needs a different representation. |

### Microsoft sign-in and Graph

| #   | Check                                | How                                                                                                                                                                                                                                                                                   | Spec assumption → if different                                                                                                                                                                                                                                |
| --- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | **MSAL leaves no persisted storage** | Open **Import → Sign in with Microsoft**, complete the popup sign-in and read your lists. Then inspect DevTools → **Application → Local storage / Session storage / IndexedDB / Cookies / Cache storage** for the app origin. Repeat after closing the wizard and after reload.       | Must be **empty** (the app sets `cacheLocation: 'memoryStorage'`). Any `msal.*` key or token left behind is a **release blocker** per spec §9.2: replace the adapter in `src/import/microsoftAuth.ts` with a minimal PKCE popup flow before using the import. |
| M2  | **Popup opens from the click**       | Click **Sign in with Microsoft** in Chrome, Firefox and Safari (including iOS Safari if you use it). The popup must not be blocked. The MSAL module is loaded lazily when the wizard opens, so there should be no delay between click and popup.                                      | If a browser blocks it, pre-load MSAL when the wizard opens (the code already prepares it) or open a blank popup synchronously in the click handler.                                                                                                          |
| M3  | **Scopes and account type**          | On the Microsoft consent screen only read access to **your tasks** is requested; signing in with a work/school account is refused.                                                                                                                                                    | Only `Tasks.Read` and personal accounts. Fix the app registration if more is requested.                                                                                                                                                                       |
| M4  | **`$expand=checklistItems`**         | Import-preview a list whose tasks have **steps**. In DevTools → Network look at the `graph.microsoft.com/v1.0/me/todo/lists/{id}/tasks?$expand=checklistItems` response: tasks with steps must contain a non-empty `checklistItems` array, and the preview must show the step counts. | If Graph **silently omits** `checklistItems` (status 200, no steps) steps would be lost. Change `src/import/graphClient.ts` to always read `/checklistItems` per task. The 400/501 fallback is already implemented.                                           |
| M5  | **Hosts contacted**                  | In the Network tab (filter `-tasks.googleapis.com`) check that Microsoft hosts are contacted **only** after you click _Sign in with Microsoft_ and only while the wizard is open.                                                                                                     | Spec §9.2. Report any earlier request to `login.*`/`graph.microsoft.com`.                                                                                                                                                                                     |

## 7. Microsoft To Do import dry run

Use a Microsoft personal account that has at least: one list with several tasks, one task with `High` importance, one task with steps, one completed task, one task with a due date, one task with an HTML (rich) note, one task with a reminder or repeat rule, and a title longer than you normally write. Do the import into a **new** list first.

- [ ] **Import → Sign in with Microsoft**, then review the **preview**: list names, task counts, planned mapping, name-collision suffix `(imported)`, truncation and dropped-field summary. Flagged-emails is unticked by default.
- [ ] **Start import** and watch the progress. Cancel once midway to confirm it stops cleanly and the report says what was and was not created; then import again into a fresh list.
- [ ] In native Google Tasks verify: High importance became `⭐ <title>`; steps became subtasks in the same order; completed tasks are completed (their original completion time is not kept, and the report says so); due dates show the **same calendar day** as in Microsoft To Do; HTML notes became readable plain text with line breaks; order matches Microsoft To Do.
- [ ] Download the **report** (CSV and JSON): reminders, repeat rules, categories, attachments, linked resources, creation dates and any truncation or failures are listed; nothing was silently written into titles or notes.
- [ ] After the import, native Google Tasks shows every list the import **created** as `🔄 <name>` (lists you merged into an existing list are not renamed), and AltToDo shows them with the blue icon and no emoji in the name.
- [ ] Run the wizard a second time. Lists already in Google Tasks are marked "Already in Google Tasks as …", and **Untick lists already in Google Tasks** leaves only the new ones ticked. Lists that carry the 🔄 marker and have the same name as a Microsoft list are **pre-selected as the destination** ("Existing list: …, imported"); an existing list with the same name but **no** marker is not pre-selected (it only shows the warning). Also confirm the duplicate warning appears when you pick "merge into existing list". Never rely on the app to remove duplicates.
- [ ] After closing the wizard, nothing from Microsoft remains in browser storage (see M1) and Microsoft hosts are no longer contacted.

## 8. Visual and device review

Check these on desktop and a phone (or DevTools device emulation), in light and dark mode, in **English, Hebrew and Russian**:

- [ ] Layout is correct at wide and narrow widths: collapsible navigation, details panel on wide screens, the details **sheet/drawer** on narrow screens; touch targets are comfortable.
- [ ] Hebrew renders right-to-left (navigation, dialogs, buttons) while mixed-language task titles and notes keep sensible direction (`dir="auto"`); Russian plurals read correctly (1 задача, 2 задачи, 5 задач).
- [ ] Keyboard only: you can reach and operate every control, including the **Move** menu as the drag alternative, dialogs trap and restore focus, and focus outlines are visible.
- [ ] Screen reader smoke test (NVDA, VoiceOver or TalkBack): the About, Import and Export dialogs are announced as dialogs; mutations are announced through the live region.
- [ ] The downloads of **JSON and CSV** work in each browser (the CSP must not block them; the e2e suite only covers Chromium).
- [ ] Anything that looks wrong: take a screenshot and add it to the results below.

## 9. Record the results and close Phase 5

1. Fill in this table in your notes (copy it) with ✅ / ❌ and the exact observation for each spike row:

   | Item                                                           | Result | Observation |
   | -------------------------------------------------------------- | ------ | ----------- |
   | G1 nesting depth                                               |        |             |
   | G2 title trimming                                              |        |             |
   | G3 ETag / If-Match                                             |        |             |
   | G4 `completed:null` / `due:null`                               |        |             |
   | G5 clearing notes                                              |        |             |
   | G6 move restrictions                                           |        |             |
   | G7 recurrence field name                                       |        |             |
   | G8 assigned tasks                                              |        |             |
   | G9 completing a parent                                         |        |             |
   | G10 clear completed                                            |        |             |
   | G11 default list                                               |        |             |
   | G12 insert / `previous` order                                  |        |             |
   | G13 list-title marker and 1,024 limit                          |        |             |
   | M1 MSAL storage                                                |        |             |
   | M2 popup                                                       |        |             |
   | M3 scopes / account type                                       |        |             |
   | M4 `$expand=checklistItems`                                    |        |             |
   | M5 hosts                                                       |        |             |
   | Acceptance 4, 5, 12–15, 19, 21, 28, 47                         |        |             |
   | Expiry / account switch / popup blockers                       |        |             |
   | Microsoft import dry run                                       |        |             |
   | Visual review (desktop/mobile, light/dark, en/he/ru, keyboard) |        |             |

2. For every ❌ or surprising result, fix the code where the table above says so (or ask a developer), keep the tests in step, and let CI go green.
3. Append the dated results to the **Implementation notes** section at the end of [`SPEC.md`](SPEC.md) (one short line per spike item with the observed behaviour).
4. Per `SPEC.md` §13 the project is "done" when every live check above has passed. Until then keep the Google consent screen in **Testing** mode with only your own accounts as test users.
5. Clean up: delete the scratch lists and tasks in native Google Tasks, remove the access you granted for testing if you wish (<https://myaccount.google.com/connections> and <https://account.live.com/consent/Manage>), and run `Remove-Item Env:TASKS_TOKEN`.

Out of scope for Phase 5: Google's OAuth verification (needed to remove the "unverified app" warning or to exceed 100 test users) and any custom domain; the app keeps working for you as a test user without them.

## Troubleshooting

| Symptom                                                              | Likely cause and fix                                                                                                                                                                                                         |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployed site still says sign-in is not configured                   | The repository variable name is misspelled, or the workflow was not re-run on `main` after setting it. Variables are baked in at build time.                                                                                 |
| Google: `Error 400: origin_mismatch`                                 | The page origin is not in **Authorised JavaScript origins** (check scheme, host and port; no path; no trailing slash), the dev server is on another port, or the change has not propagated yet.                              |
| Google: "Access blocked: AltToDo has not completed the verification" | Your account is not listed under **Audience → Test users**.                                                                                                                                                                  |
| Google popup closes immediately / "popup blocked" message in the app | Sign-in must start from a click. Allow popups for the site and retry.                                                                                                                                                        |
| Google: `invalid_request` mentioning scopes                          | The consent screen's **Data access** list is missing the Tasks scope or `openid`/userinfo scopes (§1.3.4).                                                                                                                   |
| Microsoft: `AADSTS50011` (redirect URI mismatch)                     | The redirect URI is not registered exactly (scheme, host, path `/redirect.html`: `https://alttodo.app/redirect.html` on the deployed site, `http://localhost:5173/redirect.html` locally) under **Single-page application**. |
| Microsoft: `AADSTS9002326` (cross-origin token redemption)           | The redirect URI is registered under the **Web** platform; move it to **Single-page application**.                                                                                                                           |
| Microsoft: `AADSTS700016` / `unauthorized_client`                    | Wrong `VITE_MS_CLIENT_ID`, or the registration is not _Personal Microsoft accounts only_.                                                                                                                                    |
| Microsoft: sign-in works but the import reads nothing                | `Tasks.Read` permission missing, or the account has no To Do lists (check <https://to-do.live.com/>).                                                                                                                        |
| Microsoft import: one list is not imported                           | See "A Microsoft To Do list was not imported" below.                                                                                                                                                                         |
| Console shows `Refused to connect/load … Content Security Policy`    | A request goes to a host that the CSP does not allow. This is a bug in the app or an unexpected host: report the blocked URL.                                                                                                |

### A Microsoft To Do list was not imported

Work through these in order and stop at the first match:

1. **Was it in the preview?** Compare the preview's list of lists with the lists in <https://to-do.live.com/>.
   - Listed but **unticked** ("Not selected by default"): it is Microsoft's _Flagged email_ list. Tick it and import again, into a new list.
   - A red **"Microsoft would not return the tasks of …"** line names a list Graph refused, with the HTTP status (`forbidden (403)`, `not_found (404)`, …). The other lists are still imported. Note the status; for a shared list, check whether you are its owner (`isOwner`).
   - **Not listed at all**: Microsoft did not return it from `GET /me/todo/lists`. Microsoft To Do's built-in views (_My Day_, _Important_, _Planned_, _All_, _Assigned to me_) are **not lists** and are never returned; their tasks live in the real lists they belong to. For any other list continue with step 3.
2. **After the import**, the finished dialog's **Needs your attention** section names (up to ten) lists that were unreadable, failed to be created or were skipped, and tasks that failed. Download the **report (JSON)** and search for `list_unreadable`, `list_skipped` and `list_failed`; `detail` holds the status. A list can also be missing from Google Tasks because the import was interrupted: the finished dialog then says so, and the report says where it stopped.
3. **Inspect Graph itself** (only if the list never appeared in the preview): open DevTools → **Network**, filter by `graph.microsoft.com`, click **Sign in with Microsoft** and look at:
   - `…/v1.0/me/todo/lists` — is the list in the `value` array? Its `displayName`, `wellknownListName`, `isOwner` and `isShared` tell you what kind of list it is. Is there an `@odata.nextLink` (the app follows it)?
   - `…/v1.0/me/todo/lists/{id}/tasks?…` — the status code for that list.
   - Never paste a response body or a token anywhere public: they contain your task titles and an access token. Remove titles before sharing.
4. **Still unexplained**: tell a developer the list's name, whether it is shared, how many tasks it has, the exact preview and finished-dialog text, and the status codes from step 3.
