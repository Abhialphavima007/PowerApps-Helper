# Versions, environment access and periodic notifications

## 2 December 2026 — unreleased

This record captures investigation and implementation before release preparation, when desktop was **0.1.7**. No dependencies changed. Service revisions: solutionPlan/environmentAccess 1.0.0, solutionVersions/historyRetry 1.1.0, deploymentQueue/packageLibrary 1.2.0. No installer, commit, push, publication, solution import, Teams message or cloud configuration change was performed during that investigation. The subsequent **0.1.8** desktop candidate updates only root version metadata in the lockfile; see [release preparation](releases/0.1.8.md) for its build evidence and remaining release requirements.

## Findings and resulting behaviour

### Periodic Teams notifications

The 1 December history record for `MeritonUnmanagedchanges` version `1.1.0.0` confirms a successful file import and a Teams workflow request failure. The record was created at `2026-12-01T16:39:07.975Z` (22:09 IST); its reporting interval was ten minutes. Its summary retained one accepted request, an attention state and a closed run. Original reporting start/completion timestamps are absent. This evidence does not establish that the deployment exceeded ten minutes, which event failed, whether the failure was temporary, or actual Teams delivery.

Single-file imports already started a periodic timer. Previously any workflow request failure suppressed later periodic requests. Network/timeouts and HTTP 408/429/5xx now allow later timer ticks to send fresh observed progress. Persistent HTTP access/configuration errors pause progress. The uncertain event is never replayed. A terminal event still gets its distinct attempt. HTTP acceptance does not prove downstream delivery.

Summaries now include failed request count, latest acceptance time, start/completion timestamps and paused state. Later acceptance preserves the earlier warning. History receives late summary updates for single, legacy and queue runs. Main-process reporting reads the latest summary after asynchronous report work.

The existing Abhinav Research flow was confirmed activated, last modified `2026-11-26T08:20:10Z`. Its activation does not establish successful runtime delivery. Flow-run history and recipient delivery remain unverified; no flow definition or callback was changed.

### Solution versions and packages

- Different ZIP versions of the same solution can coexist, preserving selected order and original manifest versions/bytes.
- The picker ignores a repeated copy only when its numeric identity and SHA-256 match. The same numeric version with different or unverified bytes is rejected. Three/four-part equivalents and leading zeros compare numerically.
- Mixed managed/unmanaged ZIPs for one solution and conflicting known publishers are rejected. A live source solution is selected once because it has one current version.
- Advice explains ascending order, same/newer target skips and the absence of downgrade. Matching sorted uncompressed ZIP entry content after excluding only `SolutionManifest/Version` suggests a version-only increment; it is not proof of target state or intended upgrade.
- Changed content requires review of customizations and dependencies. Major/minor version changes never select a separate Managed Upgrade operation. Existing target import behaviour remains authoritative.
- Package save/load/review and queues use name/version/type identities. History retries retain the individual version references and their reviewed fingerprints. Source schema 1 and file schema 2 definitions retain their existing storage format.

### Accounts and selectable environments

Fresh discovery is bound to the captured account and checked with silent authentication. Each candidate receives a bounded, concurrent WhoAmI check against its HTTPS Dynamics origin, without redirects. Only successes are selectable. Denied/not-found/unverified candidates have safe explanatory messages. The Accounts page shows check time; refresh and account/sign-in actions invalidate old choices. Older account responses are discarded, and deployments require a verified selected source/target in the renderer. Import authorization is still enforced by Dataverse; WhoAmI does not prove solution import privileges.

**Live recheck, 2 December at 18:38 IST:** the saved active account `SinghA@alphavima.com` discovered **31 environments**. All 31 passed WhoAmI; **zero excluded**. Check timestamp: `2026-12-02T13:08:18.272Z`. This is a current discovery/access snapshot, not a guarantee that permissions will remain unchanged.

Verified names (display whitespace trimmed here):

| Environments | Access |
| --- | --- |
| Abhinav Dev; Abhinav Research; Abhinav UAT; Alphavima | Verified |
| Av_FieldService-Demo; AV_Meriton Dev; avclientdemo; avclientsdemo | Verified |
| devepos; dsiconsulting.ca (default); GiveLife Fund Management; GL Marketplace | Verified |
| Host Pipeline; Olix365Lite_DEV; Prexa 365 Core; Prexa Dev 2 | Verified |
| Prexa Dev Beta; PREXA Dev R&D; Prexa Lite Beta; PREXA365 Construction STD | Verified |
| PREXA365 Heavy Equipment; PREXA365 HVAC Rentals; PREXA365 QA; PREXA365 R&D 2026 | Verified |
| PREXAINTERNAL; Rankin Internal; Rankin Internal PREXA; shrikant | Verified |
| shubhamtraining; Test - Fund Management; VPS NL Internal | Verified |

MCP separately confirmed **Abhinav Research**, `https://prexa365abhiresearch.crm3.dynamics.com`, the same user and successful WhoAmI; no active solution. MCP's available tools do not provide the full environment discovery list.

The read-only account diagnostic initially failed to decrypt its isolated cache. Copying the original OS-encrypted Electron profile key into disposable Local State before readiness resolved it. The corrected diagnostic uses copied session files, silent tokens and cloud GETs, never writes the original profile and prints no credentials. The earlier result did not prove revocation or a damaged live cache. Direct inspection of the live app was limited by its minimized window/user interaction; discovery and access were verified through the actual service instead.

## Affected components and consumers

| Component | Consumers / compatibility |
| --- | --- |
| solutionVersions, new solutionPlan, solutionZip | Queue, package library, History retry and main inspection/version-advice IPC. Existing exports retained; identity, publisher and content fingerprint are additive. |
| deploymentQueue, packageLibrary, historyRetry | Main queue/package/retry handlers; original ordering, schema versions and reviewed file checks retained. |
| teamsWorkflow, teamsNotifications | Single export/import, deployment agent, queues and optional Codex reporting. Existing workflow envelopes 1/2 and public start/update/finish contracts retained. |
| store, main | Late reporting summaries update existing history by run ID. Added fields require no history migration. |
| dataverse, new environmentAccess | Main environment discovery and account diagnostic; captured account and silent-token failure contracts retained. |
| App, AccountView, DeployView, preload | Environment invalidation/access display and version guidance; additive `deploy.assessVersions` IPC, existing public API retained. |
| check-account-environments diagnostic | Read-only local operator tool; copied encrypted session/profile and isolated refresh cache. |

No AV shared client library, plugin, PCF, web resource, Dataverse schema, publisher prefix or registration changed.

## Validation actually performed

Commands were discovered from the manifest, existing test files and release workflow; no lint or solution-checker command was found.

```powershell
$backendTests = @(rg --files tests -g '*.test.cjs')
node --test $backendTests
npx --no-install electron tests/deploymentVersionAccess.ui.cjs
npx --no-install electron tests/historyRetry.ui.cjs
npm run build:renderer
node --test --experimental-test-coverage tests/solutionPlan.test.cjs tests/environmentAccess.test.cjs tests/teamsWorkflow.test.cjs tests/teamsWorkflowIpc.test.cjs tests/historyRetry.test.cjs tests/history.test.cjs
npx --no-install electron scripts/check-account-environments.cjs
git -c core.safecrlf=false diff --check
```

- Full backend suite: **187/187 passed**, zero failures/skips. Focused changed-rule suites previously passed 150/150, including actual single-ZIP IPC lifecycle, synthetic ten-minute progress after temporary workflow failure, late History updates, version/publisher/type conflicts, queues, retries and account regressions.
- Synthetic Electron UI: all four version/access scenarios passed (version retention/copy skip/conflicts/order/save; refresh/revocation gates; stale-account responses; sign-in/cancel recovery and old-backend response rejection). Existing History retry UI scenarios passed. These use real renderer components with synthetic IPC, hidden disposable Electron storage and no cloud imports or credentials. Restricted GPU startup failed; permitted local Electron runs passed.
- Renderer build passed; existing Vite CommonJS API deprecation warning remains. JavaScript syntax checks passed for all 20 changed/new JS/CJS files; the diagnostic syntax check was rerun after the profile-copy fix.
- Coverage suite: **68/68 passed**. Whole-module line coverage: environmentAccess/solutionPlan/solutionVersions/teamsWorkflow **100%**; teamsNotifications **82.65%**; historyRetry **97.01%**. Reliable changed-line measurement across VM-loaded main/Dataverse and renderer remains unavailable. These percentages do not establish universal 80% changed-code coverage.
- Corrected account diagnostic completed successfully with the 31-environment result above. Original session/profile were read only; temporary storage was cleaned up. MCP context and WhoAmI also succeeded.
- Source review covered consumer contracts, version identities/fingerprints, safe workflow errors/no uncertain replay, history races, account invalidation and bounded access checks. No non-author release approval is claimed.

## Remaining decisions and rollout

| Tracking ID (scoped to this review) | Remaining evidence / decision |
| --- | --- |
| D01 | Referenced `docs/standards.md` and applicable AGENTS.md are absent. Full approved requirements could not be read. Supplied guidance was applied; no standards-compliance or exception approval claimed. |
| D02 | Flow-run logs and real recipient delivery are unavailable; exact cause/timing of yesterday's missing periodic message remains uncertain. |
| D03 | WhoAmI confirms account access, not import permissions. Refresh before deployment; target import privileges and future revocation remain server-authoritative. |
| D04 | Restarted desktop/packaged Windows, macOS and Linux host checks, real long-running notification checks and non-production imports with multiple versions remain unperformed. |
| D05 | Qualified review of account/profile/token and notification data boundaries remains required. The diagnostic copies encrypted credentials only into disposable local storage; no credentials belong in prompts, logs or source. |
| D06 | Changed-rule evidence is attached; reliable changed-line coverage across the complete change and lint/checker tooling remain gaps. |
| D07 | One non-author approval and a second qualified security reviewer, debt owners and remediation dates remain unassigned. No review exception is self-approved (STD-02). |
| D08 | Reporting ends with app exit; cloud delivery/deduplication and automatic resume remain unavailable. Fresh periodic events can follow an ambiguous earlier request; its delivery must be checked separately. |
| D09 | ZIP content equality is a limited suggestion. Dependency compatibility, changed customizations and actual Managed Upgrade intent require review; throughput/real workflow throttling remains unmeasured. |
| D10 | Staged installer/recovery checks and release approval remain outstanding (REL-01). Main pushes automatically publish installers; no push was performed. |

Fully close and restart the development app to load main/preload changes, then Refresh Accounts. Production users need a reviewed updated build. Existing saved Teams destinations/intervals and package definitions need no migration. Before release, back up history, package definitions and original ZIPs; validate account refresh, later periodic events and version order on non-production hosts. Restore the previous desktop build/local backup if necessary; restoring local files cannot undo server imports. A recovery rehearsal and required independent reviews remain outstanding.
