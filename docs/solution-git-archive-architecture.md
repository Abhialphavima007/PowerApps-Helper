# Successful solution archives in Azure Repos

Status: implemented in the working tree; live integration and packaged-host validation pending.
Included in the local Windows x64 [0.1.9 release candidate](releases/0.1.9.md). Packaging and source comparison passed; installer execution and live delivery checks remain pending.
Feature changelog: 1.0.5. Repository adapter: 1.0.3. Archive coordinator: 1.0.1. Updated: 7 December 2026.

## Confirmed behavior

1. Export and review the selected package from the source through the existing deployment flow.
2. Copy that exact ZIP to durable local staging and validate its solution name, version, publisher, package type and fingerprint before submitting it to the target.
3. At successful asynchronous import acceptance, start exporting the opposite package type from the source alongside target monitoring. For managed deployment, the unmanaged package is **for Git only**. It is never imported into the target.
4. Upload only when the backend confirms import success and the companion ZIP has been saved and validated. Import and repository status remain separate.
5. Commit both ZIPs and deployment metadata in one Azure Repos commit. Retrying delivery uses the saved files and never repeats an import.

Synchronous import fallback starts the companion export after its successful response; parallel capture is unavailable in that case. Rejected submissions and installed-version skips do not start companion exports. Accepted imports that later fail can incur export work, but never produce success archives.

The same sequence supports an unmanaged selection: only unmanaged is imported, while managed is exported for the archive.

## Application fit and implementation

| Component | Responsibility |
| --- | --- |
| `electron/services/azureRepos.js` | Azure DevOps Services REST 7.1 connection profiles, verified profile updates/removal, project/repository/branch discovery, per-client defaults, atomic push, credential replacement and 60-second discovery cache. |
| `electron/services/solutionArchives.js` | Durable jobs, captured account/client/destination, exact submitted-file staging, acceptance-triggered companion export, success gate, local hierarchy, retry and restart recovery. |
| `electron/services/archiveWorker.js` | Serialized worker-thread ZIP inspection, SHA256/Git blob fingerprints and base64 push preparation. |
| `electron/services/dataverse.js` | Optional durable before-submit and isolated acceptance observers; optional export timeout/size settings. Existing promise return contracts remain. |
| `electron/main.js` / `preload.js` | Manual/agent/queue wiring, account/location authorization, settings APIs, history linkage and account-filtered archive events. |
| `RepositoryDestination.jsx` | Deployment project/repository/branch chooser, editable client label, folder preview and save/remove client default. |
| `RepositorySettings.jsx` | Generic connection setup, profile editing, deletion confirmation, token replacement, defaults for any saved client and archive recovery list. |
| `ArchiveStatus.jsx` | Separate import/export/upload status, local folder, commit/snapshot link and archive-only retry. |
| `DeployView.jsx`, `SettingsView.jsx`, `HistoryView.jsx`, `App.jsx` | Feature placement, default loading before deployment and status rendering. |

Manual imports, source deployment queues and agent imports use the coordinator. Agent source repair waits for the preceding candidate's companion export to settle before modifying/publishing the source. Each candidate has its own archive ID; only a successful candidate is eligible. Uncertain accepted attempts remain tied to the original import job.

History delivery retry is available through ArchiveStatus. The existing **deployment** retry flow is file-based and does not capture a new companion archive. File-only and predefined ZIP deployments have no verified source binding and cannot enable this feature.

### Shared contract consumer inventory

- `dataverse.importSolutionFromFile`: main manual import, deployment agent and deployment queue. New lifecycle options are optional; installation waits, original job IDs and existing result fields remain authoritative. Submission ambiguity adds `submissionUnknown` without replaying the POST.
- `dataverse.exportSolution` / `exportToFile`: main export, agent initial/repaired exports and archive companion capture. Optional fifth/fourth options retain existing calls; file writing remains awaited by the returned promise.
- `credentials`: existing public AI/work-item credential names remain unchanged. Repository tokens use private `azureRepos:<connection UUID>` names; public credential reveal/save/remove IPC cannot access them.
- Preload: additive `repositories` and `archives` APIs. No changes to the existing work-items adapter or optional local-Git automation.
- Organization management: `azureRepos` consumers remain repository IPC in `electron/main.js` and the coordinator in `electron/services/solutionArchives.js`. Additive `update`/`remove` methods are exposed through preload and consumed by `RepositorySettings.jsx`; `list` adds an aggregate `defaultCount` without exposing client identities. The coordinator's additive `assertConnectionRemovable` is consumed by main IPC. Existing connection/destination fields, discovery methods and archive projections retain their contracts. Same-organization edits preserve the UUID and stored URL; a different organization receives a new UUID instead of redirecting captured destinations. Persisted configuration/journal schema versions remain 1.

No runtime dependencies, local clone, Git executable, PAC CLI or Git LFS were added. Existing lockfile resolutions are reused.

## Configuration and user flow

1. Sign in with the deployment account and satisfy its existing client/location access rules.
2. Open **Settings → Azure DevOps → Solution archives**. In **1. Connect Azure DevOps organizations**, save an organization label, an Azure DevOps Services organization or project URL and a PAT. Both `https://dev.azure.com/organization/Project` and `https://organization.visualstudio.com/Project` are accepted; project/repository paths are stripped before storing the organization root. HTTPS and an approved Azure DevOps Services host are required; URL credentials, custom ports, query parameters and fragments remain rejected. Tokens are stored using existing OS-backed encryption and never returned in repository settings or archive metadata. **Saved organizations** lists reusable entries with labels and URLs; **Add another organization** saves additional entries. The Settings/default and deployment choosers show both label and URL for each saved organization.
3. The PAT needs **Code read/write**, repository/branch contribution permission, and permission for project discovery under the organization's policy. The existing work-item token is separate. Verify scopes with a non-production organization; do not silently broaden permissions.
4. Under **2. Choose a client’s default destination**, choose any saved client, select connection → project → repository → existing branch, edit its folder name and choose **Save client default**. A sole connection is preselected in Settings. The saved-default summary and folder preview explain what is persisted and where packages go. Removing the default turns off automatic selection for future deployments. Settings has no archive checkbox; saving/removing the default makes the choice explicit. The deployment screen retains its per-run checkbox.
5. In **Deploy → Configure**, select a source solution (or add solutions to a queue / load a source package). **Where should this deployment be saved?** then appears before deployment details. The current client’s saved default is filled in automatically. Enable archives to select connection → project → repository → branch and edit the client folder label; a sole connection is selected when enabling. Overrides apply only to this deployment unless you choose **Save client default**. The final Deploy step shows the destination and offers **Change destination** to return to Configure. One chooser stays mounted across steps, preserving overrides; New deployment reloads the client default. Settings are frozen at start. Later changes to defaults cannot redirect queued archives.
6. The result and History show the import separately from companion export and repository delivery. Expand **Archive activity** in Settings to view current-account archives. Archive status components subscribe only while this section is open. Unreadable-journal recovery warnings remain visible when it is collapsed. An archive-list failure does not prevent loading connections or client defaults.

Work-item organization/token configuration and the optional **Preview work items** are in the separate **Work items** section. Existing masked-token, reveal, replacement and removal contracts are preserved; repository and work-item credentials are not copied or merged. Both feature panels stay mounted when switching so drafts are retained.

Each saved organization has **Edit**, **Update token** and **Delete** actions. Edit opens the prefilled label/URL form; an empty token retains the existing credential for the same organization. Equivalent modern/legacy URLs and project paths count as the same organization, retaining its stored URL and client defaults. Switching to a different organization requires and verifies a new token, removes defaults referencing the old connection, and replaces its identity. Delete presents an inline confirmation showing the affected default count; confirmation removes the local connection, encrypted token and associated client defaults. Local ZIPs, deployment history and existing Azure DevOps commits are preserved. Add/edit/token/delete panels are mutually exclusive and clear token drafts on switching, cancellation or success. After save/removal the Settings destination chooser reloads authoritative defaults.

The chooser must load defaults for the current account/tenant before a source deployment can start. A failed settings load pauses start and offers Refresh choices; it cannot silently discard a client default. Default-save responses are applied only to the client still being edited.

Discovery uses existing authorized resources; the app does not create projects, repositories or branches. Empty repositories must have a branch created first. Server/on-premises Azure DevOps URLs, Entra repository sign-in and pull-request delivery are outside this version.

Project, Repository and Branch each use one searchable dropdown in Settings and Deploy. Click the input or its arrow to open the loaded choices; type in the same input to filter labels using case-insensitive substring matching. Search does not trigger discovery requests or change the saved/current destination. Branch labels omit `refs/heads/`. The selected label is shown when closed; focus selects that text for easy replacement while opening the full list. Choosing an option commits its original ID and closes the list. Leaving the field, pressing Escape or clicking outside discards unselected search text and restores the chosen label. Arrow keys navigate and scroll the active option into view; Enter selects it and Tab leaves the field. **Clear selection** is available in the unfiltered list when a value is selected. No-match feedback appears inside the dropdown. Changing the organization clears all searches; changing the project clears repository/branch searches; changing the repository clears branch search. Refresh and client/account context changes also clear searches. Unique combobox/listbox IDs, active-option announcements and a single keyboard tab stop are provided per field. Loading, saving and deployment lock states disable the field and close its popup. Outside-click listeners are removed when closed or unmounted. Readiness checks still use the complete discovery lists.

A dedicated archive repository is recommended. Client folders organize files; they do not provide separate access permissions. Use separate repositories where clients need separate access boundaries. The app does not infer Azure Repos authorization from Dataverse sign-in.

## Folder format

The local sealed package view and remote Git commit use the same structure:

```text
<Client Name>/
  _client.json
  <Source Name> to <Target Name>/
    _route.json
    1.Managed/
      <Solution Unique Name>/<Version>/<UTC Timestamp>_<Archive ID>/
        <Solution Unique Name>_managed.zip
        deployment.json
        notes.md
    2. Unmanaged/
      <Solution Unique Name>/<Version>/<UTC Timestamp>_<Archive ID>/
        <Solution Unique Name>_unmanaged.zip
```

The manifest and notes are stored under the **selected import type**, so an unmanaged selection places them under `2. Unmanaged`. Both packages share the same timestamp/archive ID. Repeated deployments of the same version get new immutable paths.

Client labels are trimmed, limited to 80 characters and checked for separators, control characters, reserved Windows names and trailing dots/spaces. Environment labels have invalid characters replaced and are bounded. Solution names/versions come from package inspection. Client and route descriptors prevent reuse of a folder by a different captured identity.

Metadata includes package hashes/sizes, actual versions, source/target identifiers, original import job, export times and captured destination. It excludes credentials, account tokens, local filesystem paths and full work-item/diagnostic objects. User-authored deployment notes are included and should be reviewed for the chosen repository's audience.

## Outbox, failure handling and recovery

Storage relative to Electron's user-data folder:

```text
powerapps-helper/
  azure-repositories.json
  credentials.bin                   # Existing encrypted store
  deployment-archives/<Archive ID>/
    job.json
    selected.zip
    companion.zip
    packages/<Client Name>/...       # Sealed local hierarchy
```

- The destination/account/client snapshot is captured before submission. Before-submit intent is durably written; acceptance observer/UI/history failures cannot cause resubmission.
- Upload requires confirmed import success plus a complete validated companion. Failed/skipped/prepared jobs are excluded. Unknown imports are reconciled against the **original** import job.
- One source export barrier, one uploader and one heavy worker bound app concurrency. Source export overlaps import monitoring; delivery runs in the background while Helper is open.
- Every upload rereads and checks package hashes. Linked archive paths are rejected. Sealed metadata cannot drift between attempts. Client/route collisions stop delivery without overwriting.
- Each push uses the current branch head and one multi-file commit. Branch movement gets up to three immediate attempts. Lost responses are reconciled by checking the manifest and every file's Git blob ID before any resubmission.
- A reconciled link points to a repository snapshot where all matching files were observed; it may be a later branch-head commit. The UI labels it **Open verified repository snapshot** rather than claiming it is the original archive commit.
- Transient upload failures use bounded exponential backoff, jitter and Retry-After; the worker wakes every 30 seconds. Credential/permission/configuration, missing files, identity mismatches and package-limit problems need attention. Account/location failures pause delivery until access is restored.
- Retrying an archive checks/import-reconciles or uploads saved files only. It cannot re-import, redirect a captured job or export a later source package.
- On restart, uploading jobs become pending and accepted/submitting imports become unknown. Interrupted companion exports need source review and a new deployment; they are **not** silently re-exported. Prepared jobs were not submitted and are excluded.
- Unreadable journals stay on disk and outside the upload queue. Use Settings' recovery-folder button to preserve/review those files. Do not manually edit success evidence to make a job eligible.
- Organization deletion/switching is authorized and serialized in main IPC. It is blocked during deployments, companion exports and account changes, and while the connection is referenced by pending/running/unresolved archives across any account. Unreadable journals block destructive connection changes because their destinations cannot be verified. Successful imports with failed/interrupted companions cannot be recovered by upload retry and do not retain the connection solely for that retry. Completed/excluded archives retain their original metadata after removal. Labels and tokens can still be updated without changing the destination identity. New deployments cannot start during a repository connection mutation.
- Editing verifies a supplied token under a private temporary/new UUID before replacing the saved connection/token/defaults. Failed verification attempts temporary cleanup without replacing the original settings. Settings writes are atomic; same-organization token changes attempt rollback if settings persistence fails. Deletion attempts to restore settings/token on credential removal failure. Successful updates report token cleanup warnings after cleanup has completed. The existing encrypted credential file uses non-atomic writes, and it is not transactionally committed with settings: crash/persistence recovery across these files remains a D09 validation gap. No change to this shared store's contract is introduced.
- Preflight size/disk checks run before staging creation. Package-validation failures remove only the new unsubmitted staging copy and empty directory; journals and unknown files are preserved. Failed cleanup is surfaced through the recovery-folder warning.
- If disk writes fail after submission, delivery pauses and the UI reports journal persistence failure. Keep Helper open and restore disk access. Closing before the last state is saved can require original-job reconciliation and source review.

For an expired token, update the same connection's token in Settings and use **Retry archive only**. A failed replacement restores the previous token. Fix branch permissions or restore the captured branch before retrying. If artifacts were damaged, restore their exact original bytes; do not replace them with a fresh same-version export.

Recovery/rollback: remove defaults or disable archive capture for new runs; preserve the outbox, encrypted credentials and repository settings before downgrade. Pending jobs remain associated with their original destination. Re-enable a compatible coordinator for reconciliation/delivery. This does not undo Dataverse imports or Git commits. Closing Helper pauses background delivery.

## Optimization and fixed capacity

- Reuse the actual selected ZIP; add only one companion export for an accepted candidate.
- Use direct REST commits, avoiding clone/history transfer and local Git subprocesses.
- Upload both ZIPs and metadata atomically, once per successful solution.
- Serialize ZIP/encoding workers and drop their large result from the worker queue after completion.
- Cache discovery for 60 seconds; explicit refresh and credential changes invalidate it.
- Limits in v1: **32 MiB per ZIP**, **96 MiB encoded request**, **192 MiB minimum free disk before archived submission**, one-hour companion export timeout.
- ZIP checks cap entries (100,000), expanded total (1 GiB), individual expanded entry (512 MiB), manifest (8 MiB), and excessive compression ratios. Only the root `solution.xml` is read; ZIP contents are not unpacked to user paths.

These limits are fixed in code, not Settings controls. Typical below-25-MB pairs fit the nominal body allowance; REST/proxy limits and peak memory must still be measured. Dataverse export responses are buffered before the final companion size check. No hard peak-memory guarantee is claimed. Large/frequent binary histories require repository-growth monitoring and a separately reviewed retention/LFS/artifact-store strategy.

## Source consistency limitation

Dataverse exports are sequential captures, not a transactional source snapshot. Companion name/version/publisher/type are compared, and both ZIPs have fingerprints and capture times. Equal versions cannot detect every same-version external source edit. Avoid source edits from selected export through companion completion. The manifest explicitly records this provenance limitation. Component-inventory comparison and stricter release provenance are deferred; neither would by itself prove identical source revision.

Failed/interrupted companion captures cannot be recovered through automatic delayed re-export. This conservative rule keeps later source contents out of an older import's archive; a reviewed future companion-recovery workflow would be separate scope.

## Validation evidence and release requirements

Performed on 7 December 2026:

- `node --check` passed for main, preload, dataverse, credentials, azureRepos, solutionArchives and archiveWorker.
- `npm run build:renderer` passed (Vite 5.4.21). Existing Vite CommonJS API deprecation warning remains.
- Whole-workspace `git -c core.safecrlf=false diff --check` found existing trailing whitespace in unrelated `electron/services/auth.js:292`; it was preserved.
- Final scoped `git -c core.safecrlf=false diff --check -- <feature paths>` passed for the tracked feature files. `rg -n '[\t ]+$' <new feature paths>` found no trailing whitespace in the new services, components and this document.
- Source inspection covered the success gate, acceptance trigger, companion-only export, candidate/queue wiring, destination snapshot, token boundaries and archive-only retry. This is review evidence, not behavioral test evidence.
- After simplifying Settings, `npm run build:renderer` passed again (48 modules, Vite 5.4.21). Scoped whitespace inspection covers `SettingsView.jsx`, `styles.css`, README and the two repository components. The new settings presentation preserves the default deployment variant and existing API/credential contracts. No interactive UI or live connection verification was performed for this update.

No tests were added or run under the active instruction to run tests only when requested. No real environment import, external repository write, packaged application run, solution checker or coverage measurement was performed. Existing tests are present under `tests/`, with direct Node/Electron commands documented in README; they were not run for this change. No test/lint/solution-checker npm script is defined in the inspected manifest. Packaging scripts exist but were not run. At least 80% changed-business-logic coverage remains an unmet validation target; changed-rule automated evidence and reliable changed-code measurement remain gaps.

Before release, request behavioral verification for completion order, failures/skips, submission ambiguity, agent repairs, queue partial success, restart/disk recovery, token expiry, client/account changes, branch races/lost responses, hash tampering and representative package sizes. Use synthetic data and non-production hosts. Require one non-author approval and a second qualified reviewer for security/high-impact integration. No self-approval or exception waiver is supplied.

## Unknowns and remaining debt (D01–D10)

- **D01:** Referenced `docs/standards.md` and applicable `AGENTS.md` were absent in the repository/checked ancestors. Full approved rule mapping is unavailable; no exception is self-approved.
- **D02:** Customer organization/project discovery scopes, branch policies and contribution permissions need actual configuration and non-production verification. Explicit project-entry fallback is deferred.
- **D03:** No transactional two-export source guarantee. Same-version drift remains possible; controlled source practices are required.
- **D04:** External ZIP companion provenance and new archival capture during file-based deployment-history retry are deferred.
- **D05:** REST/proxy limits, memory, long-path host behavior and workload frequency need representative measurements. Fixed limits are not proof of supported maximum throughput.
- **D06:** Artifact secret scanning, repository access separation and historical binary retention require customer policy/tooling. No package secret scanner is introduced.
- **D07:** Automated changed-rule evidence, coverage, packaged-host/crash recovery checks, solution-checker applicability and independent approvals remain pending.
- **D08:** Existing optional local-Git automation and unrelated `auth.js` whitespace remain unchanged debt. Owner/remediation date require maintainer assignment; do not treat them as fixed or waived.
- **D09:** Coordinator/lifecycle/config APIs are now implemented; persistence and synchronous-fallback behavior still need behavioral verification. Organization update/removal rollback, temporary credential cleanup and recovery from crashes between atomic settings writes and non-atomic encrypted credential writes need explicit host evidence. No deployment or upload is certified by a build.
- **D10:** Captured profile/tenant key and source/target URLs identify routes; labels are editable folder names. Client folders do not enforce access isolation. Existing profile bindings and real environment metadata were not live-verified for this task.

## Changelog

### 1.0.5 — 7 December 2026

- Added **Edit** and confirmed **Delete** beside each saved organization, preserving **Update token**. Scoped wrapping action styles support narrow windows. The edit form reuses connection setup and clears plaintext token drafts when modes change, cancel or succeed. Settings/default and deployment chooser consumers remain unchanged; no new dependency or schema migration is required.
- Same-organization edits retain UUID, stored URL, token and client defaults unless a verified replacement token is supplied. Different organizations require a new verified token, new UUID and removal of old defaults. Deletion removes the local profile/token/defaults, preserving ZIPs, history and remote commits. Main IPC protects pending destinations across accounts and serializes connection mutation against new deployments. Credential verification/rollback/cleanup and their crash limitations are documented above; no shared credential-store rewrite or security certification is claimed.
- Validation: `node --check` passed for main, preload, azureRepos and solutionArchives; `npm run build:renderer` passed (Vite 5.4.21, 48 modules), with the existing Vite CommonJS API deprecation warning. Source inspection covered URL identity equivalence, new UUID isolation, default cleanup, private token verification, cleanup warning ordering, rollback, cross-account pending/unreadable journals, busy states, confirmation and authoritative chooser reload. No tests, interactive UI checks, live Azure DevOps calls or installer packaging were performed. Behavioral/coverage evidence and independent approval remain pending under D07; persistence/crash checks remain pending under D09.
- Formatting: `git diff --check -- electron/main.js electron/preload.js src/styles.css README.md` passed; Git reported its existing README line-ending conversion warning. `rg -n '[\t ]+$' electron/services/azureRepos.js electron/services/solutionArchives.js src/components/RepositorySettings.jsx docs/solution-git-archive-architecture.md` found no matches.

### 1.0.4 — 7 December 2026

- Combined each search input and dropdown into one editable combobox with an integrated arrow for Project, Repository and Branch. Shared chooser consumers remain `DeployView.jsx` and `RepositorySettings.jsx`. No dependency, backend API or persisted destination change was introduced.
- Added keyboard selection, active-option scrolling, outside-click/blur/Escape dismissal and explicit clearing. Unselected typing retains the current destination; default selection and dependent search resets remain intact. All popup listeners are cleaned up, and disabled/saving/loading states close the popup.
- Validation: `npm run build:renderer` passed (Vite 5.4.21, 48 modules), with the existing Vite CommonJS deprecation warning. `git diff --check -- src/styles.css README.md` passed; trailing-whitespace inspection found no matches in the component/document. Source inspection covered value-only selection callbacks, saved-label restoration, original branch IDs, dependent context keys, keyboard/IME handling, active-option IDs, popup cleanup and effective disabled states. No tests, interactive UI checks, live Azure DevOps calls or installer packaging were performed. Interactive keyboard, pointer, accessibility, default-selection and dependency-reset regression evidence remains pending under D07.

### 1.0.3 — 7 December 2026

- Added local search alongside the Project, Repository and Branch dropdowns in the shared destination chooser. Its consumers remain `DeployView.jsx` and `RepositorySettings.jsx`; destination IDs, client defaults and API contracts are unchanged. Labels are normalized once per loaded list, filtering is memoized, and typing makes no additional requests. No dependency was added.
- Kept selected destinations visible while filtering, added matching/no-match feedback, and reset dependent search text on context changes. Existing native dropdowns, loading states and full-list readiness checks are preserved.
- Validation: `npm run build:renderer` passed (Vite 5.4.21, 48 modules), with the existing Vite CommonJS deprecation warning. `git diff --check -- src/styles.css README.md` passed; `rg -n '[\t ]+$' src/components/RepositoryDestination.jsx docs/solution-git-archive-architecture.md` found no trailing whitespace. Source inspection covered selected-option retention, full-list readiness, search-only state, branch IDs, disabled states and context keys. No tests, interactive UI checks, live Azure DevOps calls or installer packaging were performed. Interactive search/keyboard, dependency reset and client-default regression evidence remain pending under D07.

### 1.0.2 — 7 December 2026

- Fixed repository organization validation for pasted project URLs, including the legacy `organization.visualstudio.com/Project` form already accepted by work items. The repository adapter strips project paths and retains HTTPS/host/credential restrictions. Work-item configuration and credential contracts remain unchanged.
- Legacy organization REST requests use the equivalent `dev.azure.com/organization` endpoint without following redirects. Stored organization roots, connection UUIDs, client defaults and captured archive destinations retain their prior format; no migration is required. Shared adapter consumers are repository IPC in `electron/main.js` and the archive coordinator in `electron/services/solutionArchives.js`; discovery, push, recovery validation and commit-link formatting still use the existing exported API.
- Made multiple saved organizations explicit through a counted list, **Add another organization**, normalized-URL save feedback and a **Saved organization** chooser showing labels and URLs. Each entry retains its own encrypted repository token and can be selected for different client defaults and deployments.
- Validation: `node --check electron/services/azureRepos.js` and `npm run build:renderer` passed (Vite 5.4.21, 48 modules), with the existing Vite CommonJS deprecation warning. Scoped formatting checks passed. No tests, interactive UI checks, live Azure DevOps calls or installer packaging were performed. Legacy URL routing, multiple-organization credential isolation, restart persistence and archive-recovery regression evidence remain pending under D02/D07/D09.

### 1.0.1 — 7 December 2026

- Moved project/repository selection to Configure after source solution selection, with a single persistent chooser and a final deployment destination summary. New deployment reloads client defaults; normal step navigation retains overrides.
- Clarified deployment-only choices versus explicitly saving a client default. Default removal is available in Settings. The shared chooser's consumers are `DeployView.jsx` (deployment presentation) and `RepositorySettings.jsx` (Settings presentation); API and persisted destination contracts remain the same.
- Validation for this UI change: `npm run build:renderer` passed (Vite 5.4.21, 48 modules), with the existing CommonJS deprecation warning. Scoped `git diff --check` passed; trailing-whitespace search returned no matches in the destination component/document. No tests, interactive checks, live Azure DevOps calls or installer packaging were performed. Navigation/default regression evidence and changed-code coverage remain pending under D07; the build does not verify live commits.

### 1.0.0 — 7 December 2026

- Added generic encrypted Azure Repos connections and per-client destination defaults.
- Added deployment destination overrides and editable client folders.
- Added acceptance-triggered companion export and success-gated atomic ZIP-pair commits.
- Added durable archive outbox, serialized workers, branch-safe recovery, independent status and token replacement.
- Preserved existing deployment/work-item/local-Git contracts through additive integration.
- Simplified Azure DevOps Settings into separate Solution archives and Work items sections, numbered connection/default setup, on-demand token editing and collapsed archive activity. Added an optional settings presentation to the shared destination component and corrected its deployment checkbox layout with scoped styles.

## API references

- [Azure DevOps Git Pushes Create, REST 7.1](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pushes/create?view=azure-devops-rest-7.1)
- [Azure Repos large files](https://learn.microsoft.com/en-us/azure/devops/repos/git/manage-large-files?view=azure-devops)
- [Azure Repos Git limits](https://learn.microsoft.com/en-us/azure/devops/repos/git/limits?view=azure-devops)

References were recorded during architecture planning. This implementation does not claim new live API verification.
