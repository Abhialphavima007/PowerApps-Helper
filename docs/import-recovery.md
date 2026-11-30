# Solution import recovery

## Changelog — 30 November 2026

Desktop source is 0.1.7. Dataverse import service 1.3.0, installation wait 1.2.0, queue/history projection 1.1.0, new retry/version helpers 1.0.0. No dependency, Dataverse schema, publisher prefix or import action payload changed. See the [0.1.7 release notes](releases/0.1.7.md) for installer preparation and validation.

Single imports, ordered source/ZIP queues and predefined source/ZIP packages share this behavior. “Package” means Helper's predefined ordered solution list; this does not add Package Deployer DLL execution.

## Installed versions

Helper reads the actual ZIP's unique name, version and managed flag, then queries the matching target solution. Numeric three/four-part versions compare with a missing fourth part treated as zero; the original ZIP/version remains unchanged.

- Same or newer target version: successful **already installed / skipped** result, with no import or publish. The queue continues.
- Older target version: import the newer package as an update.
- Absent solution: import normally.
- Invalid/inaccessible metadata or managed/unmanaged type conflict: stop before submission.

Normal imports retain 60-minute monitoring; existing managed solution updates retain 180 minutes. Background waits are separate, bounded at 15 minutes with 10-second checks.

## Microsoft operations that can block import

Helper recognizes the screenshot's `EntityCustomization` wording and these documented code-only or translated customization-lock errors:

| Code | Microsoft name |
| --- | --- |
| 0x8004F061 | CustomizationLockEx_BothUnknown |
| 0x8004F062 | CustomizationLockEx_BlockedUnknown |
| 0x8004F063 | CustomizationLockEx_BothKnownSame |
| 0x8004F064 | CustomizationLockEx_BothKnownDifferent |
| 0x8004F067 | CustomizationLockEx_BlockingUnknown |

[Microsoft error reference](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes).

Readiness checks non-terminal System Jobs (`statecode ne 3`) in these documented categories:

| Operation type | Microsoft label |
| --- | --- |
| 45 | Update Solution |
| 76 | Ribbon Client Metadata Operation |
| 93 | Import Solution Metadata |
| 203 | Import Solution Async Operation |
| 204 | PublishAll Async Operation |
| 207 | DeleteAndPromote Async Operation |
| 208 | UninstallSolution Async Operation |
| 211 | StageAndUpgrade Async Operation |
| 337 | Solution service async operation to install solution after app updates |

[Microsoft System Job reference](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/asyncoperation?view=dataverse-latest).

These categories cover solution installation, app updates, metadata/ribbon changes, publishing, removal and upgrade work. They do not identify an individual solution's publisher or establish an exhaustive Microsoft solution-name inventory. `EntityCustomization` may be detected through lock rejection even when absent from this query. This also handles another user's solution operation or work starting between checks.

Helper waits before submission and requires two idle checks after success, excluding its own accepted System Job. Only an explicit concurrent-operation submission rejection is automatically retried, with a fresh import-job ID and one shared 15-minute deadline. Auth, dependencies and general installation failures are not swallowed. An accepted job that later fails stops the queue without automatic installation-handler replay.

## Retry from History

Open the failed/pending deployment and choose **Retry import to this environment**. Helper reconstructs its original target, account name, solution order, notes and saved import options, using the captured package definition even if the library changes. A separate retry deployment links to the intact original history.

Every solution is rechecked in the target. Completed installed versions skip; failed/unstarted solutions continue in the original order. A confirmed accepted failure can explicitly retry the same version because Dataverse may stamp the version before failing. Newer target versions still skip. This retry requirement survives another rejected retry. Installed skips do not trigger agent approval, source repair or publishing.

A monitoring timeout is uncertain. Before any retry import, Helper reads the original import job's completion timestamp, progress and explicit result. Confirmed failure permits retry; confirmed success uses the installed-version policy. Running/unconfirmed jobs, missing references or denied reads stop the retry without submissions. Local timeout does not cancel Microsoft's job.

Original ZIPs must match saved identity/version/type and any saved SHA-256 fingerprint. **Retry with selected ZIPs** locates original files in any selection order. Missing legacy identity or changed ZIPs require review in Deploy. All artifacts are checked before the queue starts and submitted bytes are checked again. Keep Helper running: application exit does not automatically resume or roll back a queue.

Retry shares the deployment/account lock. The dialog shows progress/errors, blocks duplicate clicks and closing during retry, filters stale queue events and cleans up listeners on unmount.

## Components and contracts

| Component | Consumers / change |
| --- | --- |
| `dataverse.js`, `installationWait.js`, `solutionVersions.js` | Manual, agent and queue imports share recovery. Existing import arguments remain supported; optional `retrySameVersion` is used by backend History recovery and approved agent repair cycles. New read-only `getImportJobOutcome` resolves timed-out History jobs. |
| `historyRetry.js`, `main.js`, `preload.js` | Additive `history.retry(id, requestId, artifacts)` IPC reconstructs saved ZIPs/route; renderer cannot supply replacement target/order. |
| `deploymentAgent.js` | Preserves skip/completion/fingerprint information; a later repair export cannot replace the last submitted artifact/fingerprint if approval/account checks stop its import. |
| `deploymentQueue.js`, `store.js`, `historyGrouping.js` | Additive installed counts, fingerprints, saved options and retry lineage; legacy individual history stays readable without migration. |
| `DeployView.jsx`, `HistoryView.jsx` | Installed-skip messages and History retry controls/progress. |

No shared AV browser library, plugin, web resource, PCF control or Dataverse registration changed.

## Validation performed

Commands discovered from `package.json`, existing Node tests and local Electron UI fixtures, and actually executed:

```powershell
node --test tests/*.test.cjs
node --test --experimental-test-coverage tests/importRecovery.test.cjs tests/historyRetry.test.cjs tests/dataverseImport.test.cjs tests/deploymentAgent.test.cjs tests/approvalImprovements.test.cjs tests/history.test.cjs
npx --no-install electron tests/historyRetry.ui.cjs
npm run build:renderer
git -c core.safecrlf=false diff --check
```

`node --check` passed for all 17 changed/new backend and test JavaScript files.

- Focused regression: **114 passed, 0 failed**. Real service/IPC source, real synthetic ZIPs and simulated auth/HTTP/time cover single managed/unmanaged imports, source/ZIP queues and packages, installed skips/updates, all nine job categories/five lock codes, accepted failures, deadlines, auth/schema errors, original-route retries, artifacts, timeout outcomes, repeated retries and agent safeguards.
- Full suite: **162 tests, 160 passed, 2 failed**. Both existing Teams failures also reproduced against unchanged Git code: “a fast completion retains the callback until both ordered messages finish” and “successful setup persists normalized settings and payload routing follows selected people”. These are open debt, not waived checks. Maintainer assignment and remediation date are unconfirmed and must be recorded before release.
- Electron History UI: passed original route, duplicate-click/close/cancel locks, progress, installed skips, new queue selection, ZIP picker cancellation/reselection, errors, listener cleanup and late completion. Isolated Windows host used temporary storage/synthetic IPC. Electron needed execution outside the restricted launcher for its test window.
- Renderer: 43 modules built; existing Vite CommonJS API deprecation warning remains.
- Whole-file Node line coverage: retry/version helpers and installation wait 100%, Dataverse 82.06%, agent 84.42%. These are not reliable changed-code coverage across the complete renderer/main flow; the approved changed-code target is not certified. Changed-rule evidence is attached above.
- Read-only MCP: **Abhinav Research**, `https://prexa365abhiresearch.crm3.dynamics.com`, `SinghA@alphavima.com`, no active solution context. The implemented category query was accepted with **zero active jobs**; solution entity-set/System Job operation-type metadata were verified. No live import, cloud mutation or user history modification occurred in testing.

Locally ignored evidence: `.local-recovery/import-full-suite.log`, `.local-recovery/import-recovery-coverage.log`; earlier unchanged-code Teams evidence is in `teams-baseline.log`. During [0.1.7 release preparation](releases/0.1.7.md), the 114 focused tests and renderer build passed again, Windows x64 installer packaging passed, and all 33 packaged app files matched the workspace. No lint/solution-checker command is configured. Installer execution, live Microsoft contention, managed-artifact deployment, cross-platform hosts and recovery restoration remain untested.

## Configuration, rollout and open inputs

Restart Electron and load the rebuilt renderer. Installed copies can use the local 0.1.7 installer after the required release review and host checks. No new settings, credentials, dependencies or schema migration are required. The account must read target solutions/System Jobs and, for timeout recovery, the original Import Job.

Before rollout, back up local history/original ZIPs and verify in a non-production target using a completed solution, newer version and deliberately failed package. Staged host checks, independent non-author approval and required qualified review remain pending. No release was published or self-approved. Restoring local history does not restore target state.

- **D01:** `docs/standards.md` and applicable `AGENTS.md` are absent. Full approved rule mappings cannot be verified; no standards exception is approved.
- **D02:** Reliable changed-code coverage across main/renderer remains unavailable; whole-file coverage and changed-rule evidence are attached.
- **D03:** Live contention visibility/permissions in other environments, installer/cross-platform hosts and recovery restoration remain unverified.
- **D04:** Independent release approval and existing Teams debt assignment/remediation dates remain outstanding.
