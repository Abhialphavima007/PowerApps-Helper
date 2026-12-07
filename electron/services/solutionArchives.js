'use strict';
// Archive coordinator v1.0.1. Backend import evidence is the only upload gate.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const repos = require('./azureRepos');
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const IMPORT_STATES = ['prepared', 'submitting', 'accepted', 'unknown', 'success', 'failed', 'skipped'];
const EXPORT_STATES = ['waiting', 'running', 'complete', 'failed', 'interrupted'];
const SYNC_STATES = ['waiting', 'pending', 'uploading', 'synced', 'excluded', 'attention'];
let workerQueue = Promise.resolve();
function worker(data) {
  const operation = workerQueue.then(() => new Promise((resolve, reject) => {
    const task = new Worker(path.join(__dirname, 'archiveWorker.js'), { workerData: data });
    let result;
    task.once('message', message => { result = message; });
    task.once('error', reject);
    task.once('exit', code => {
      if (code !== 0 || !result) reject(new Error(`Archive package processing stopped (${code}).`));
      else if (result.ok) resolve(result.result);
      else reject(Object.assign(new Error(result.error), { archivePermanent: true }));
    });
  }));
  workerQueue = operation.then(() => undefined, () => undefined);
  return operation;
}
function folder(value) {
  const name = String(value || '').trim();
  if (!name || name.length > 80 || /[\\/:*?"<>|#%~\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
      /^(\.|\.\.|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('Use a client name of up to 80 characters without folder punctuation or trailing dots.');
  return name;
}
function routeLabel(value) { return folder(String(value || 'Environment').replace(/[\\/:*?"<>|#%~\x00-\x1f]/g, '_').slice(0, 70).replace(/[. ]+$/, '')); }
function environmentUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash || !/^\/?$/.test(url.pathname)) throw new Error('Use a valid environment URL for archiving.');
  return url.href.replace(/\/$/, '');
}
function validPackage(p) {
  return p && /^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(p.uniqueName || '') && typeof p.version === 'string' && p.version.length <= 43 && /^\d+\.\d+\.\d+\.\d+$/.test(p.version) &&
    typeof p.managed === 'boolean' && typeof p.publisher === 'string' && !!p.publisher && /^[0-9a-f]{64}$/.test(p.sha256 || '') && /^[0-9a-f]{40}$/.test(p.blobId || '') && Number.isInteger(p.size) && p.size > 0 && p.size <= 32 * 1024 * 1024;
}
function validateJournal(j, id) {
  if (j.version !== 1 || j.id !== id || !GUID.test(j.runId || '') || !GUID.test(j.tenantId || '') || typeof j.accountId !== 'string' || !j.accountId ||
      !/^(?:profile|tenant):[0-9a-f-]{36}$/i.test(j.clientKey || '') || j.selectedFile !== 'selected.zip' || j.companionFile !== 'companion.zip' ||
      !validPackage(j.selected) || !IMPORT_STATES.includes(j.importStatus) || !EXPORT_STATES.includes(j.exportStatus) || !SYNC_STATES.includes(j.syncStatus) ||
      typeof j.createdAt !== 'string' || !Number.isFinite(Date.parse(j.createdAt)) || typeof j.notes !== 'string' || j.notes.length > 200000 ||
      !Number.isInteger(j.attempts) || j.attempts < 0 || j.nextAttemptAt && !Number.isFinite(Date.parse(j.nextAttemptAt))) throw new Error('Invalid archive journal.');
  folder(j.clientName); environmentUrl(j.sourceUrl); environmentUrl(j.targetUrl); repos.validateStoredDestination(j.destination);
  if (j.sourceUrl === j.targetUrl || j.importJobId && !GUID.test(j.importJobId) || j.asyncOperationId && !GUID.test(j.asyncOperationId) ||
      j.importStatus === 'success' && (!j.importJobId || !Number.isFinite(Date.parse(j.importCompletedAt))) ||
      j.exportStatus === 'complete' && (!validPackage(j.companion) || j.companion.uniqueName !== j.selected.uniqueName || j.companion.version !== j.selected.version || j.companion.publisher !== j.selected.publisher || j.companion.managed === j.selected.managed)) throw new Error('Invalid archive evidence.');
}
function createSolutionArchives({ dataverse, authorize, changed = () => {} }) {
  let root, syncing = false, closed = false;
  const jobs = new Map(), exporting = new Map(), recoveryWarnings = [];
  function safePath(file) {
    const absolute = path.resolve(file), relative = path.relative(root, absolute);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Object.assign(new Error('Archive path is outside local storage.'), { archivePermanent: true });
    let current = root;
    if (fs.lstatSync(path.dirname(root)).isSymbolicLink()) throw Object.assign(new Error('Archive storage cannot use a linked application folder.'), { archivePermanent: true });
    for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
      if (part) current = path.join(current, part);
      try { if (fs.lstatSync(current).isSymbolicLink()) throw Object.assign(new Error('A linked archive path was found. Restore local archive storage before retrying.'), { archivePermanent: true }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return absolute;
  }
  function init(userData) {
    root = path.join(userData, 'powerapps-helper', 'deployment-archives');
    fs.mkdirSync(path.dirname(root), { recursive: true });
    safePath(root);
    fs.mkdirSync(root, { recursive: true });
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !GUID.test(entry.name)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(safePath(path.join(root, entry.name, 'job.json')), 'utf8'));
        validateJournal(j, entry.name);
        if (fs.lstatSync(path.join(root, entry.name, 'job.json')).isSymbolicLink()) throw new Error('Linked archive journal.');
        if (j.exportStatus === 'running') { j.exportStatus = 'interrupted'; j.error = 'Companion export was interrupted. Source continuity needs review; export it through a new deployment.'; }
        if (j.importStatus === 'submitting' || j.importStatus === 'accepted') j.importStatus = 'unknown';
        if (j.importStatus === 'prepared') { j.syncStatus = 'excluded'; j.error = 'Helper stopped before this package was submitted. Start a new deployment after reviewing the source.'; }
        if (j.importStatus === 'success' && j.exportStatus === 'waiting') { j.exportStatus = 'interrupted'; j.error = 'The import succeeded but no companion capture was saved. Start a new deployment after source review.'; }
        if (['failed', 'interrupted'].includes(j.exportStatus) && !['failed', 'skipped', 'prepared'].includes(j.importStatus)) j.syncStatus = 'attention';
        if (j.syncStatus === 'uploading') j.syncStatus = 'pending';
        save(j);
        jobs.set(j.id, j);
      } catch { recoveryWarnings.push(entry.name); /* Keep unreadable jobs on disk, outside the upload queue. */ }
    }
  }
  function directory(j) { return safePath(path.join(root, j.id)); }
  function projection(j) {
    return { id: j.id, runId: j.runId, solution: j.selected.uniqueName, version: j.selected.version,
      clientName: j.clientName, sourceEnv: j.sourceEnv, targetEnv: j.targetEnv,
      importStatus: j.importStatus, exportStatus: j.exportStatus, syncStatus: j.syncStatus,
      error: j.persistenceError || j.error || j.importError || '', destination: j.destination,
      commitId: /^[0-9a-f]{40}$/i.test(j.commitId || '') ? j.commitId : '',
      commitUrl: /^[0-9a-f]{40}$/i.test(j.commitId || '') ? repos.validateStoredDestination(j.destination).organization + '/' + encodeURIComponent(j.destination.projectId) + '/_git/' + encodeURIComponent(j.destination.repositoryId) + '/commit/' + j.commitId : '', reconciled: !!j.reconciled,
      createdAt: j.createdAt, localPath: j.localSealed ? path.join(directory(j), 'packages', j.clientName) : directory(j), nextAttemptAt: j.nextAttemptAt || null };
  }
  function emit(j) { try { changed(projection(j), { accountId: j.accountId, tenantId: j.tenantId }); } catch { /* UI/history delivery cannot affect an import or its journal. */ } }
  function save(j) {
    j.updatedAt = new Date().toISOString();
    const persisted = { ...j }; delete persisted.persistenceError;
    repos.atomic(safePath(path.join(directory(j), 'job.json')), persisted); delete j.persistenceError; emit(j);
  }
  function saveQuietly(j) {
    try { save(j); return true; }
    catch { j.persistenceError = 'The archive journal could not be saved. Keep Helper open and restore disk access; repository delivery is paused.'; emit(j); return false; }
  }
  async function capture(snapshot, draft) {
    if (!draft?.enabled) return null;
    if (!snapshot.sourceUrl || !snapshot.targetUrl || snapshot.sourceUrl === snapshot.targetUrl) throw new Error('Repository archiving requires a verified source-to-target deployment.');
    if (draft.accountId !== snapshot.accountId || draft.tenantId !== snapshot.tenantId || draft.clientKey !== snapshot.clientKey) throw new Error('The archive account or client changed. Open the repository chooser again.');
    await authorize(snapshot);
    environmentUrl(snapshot.sourceUrl); environmentUrl(snapshot.targetUrl);
    const destination = repos.validateDestination(draft);
    await repos.head(destination);
    await authorize(snapshot);
    return { destination, clientName: folder(draft.clientName), clientKey: snapshot.clientKey };
  }
  async function prepare(snapshot, file, choice, expectedSha256) {
    await waitSource();
    await authorize(snapshot);
    const size = (await fs.promises.stat(file)).size;
    if (size > 32 * 1024 * 1024) throw new Error('Repository archiving currently supports ZIPs up to 32 MB each.');
    const disk = await fs.promises.statfs(safePath(root));
    if (Number(disk.bavail) * Number(disk.bsize) < 192 * 1024 * 1024) throw new Error('Free at least 192 MB of disk space before starting an archived deployment.');
    const id = crypto.randomUUID(), dir = safePath(path.join(root, id));
    fs.mkdirSync(dir, { recursive: false });
    const selectedFile = path.join(dir, 'selected.zip');
    try {
      await fs.promises.copyFile(file, selectedFile, fs.constants.COPYFILE_EXCL);
      const selected = await worker({ action: 'inspect', file: selectedFile });
      if (expectedSha256 !== undefined && selected.sha256 !== expectedSha256) throw new Error('The selected package changed after review. Export and review it again before deployment.');
      if (snapshot.solutionUniqueName && selected.uniqueName !== snapshot.solutionUniqueName || snapshot.version && selected.version !== snapshot.version || selected.managed !== !!snapshot.exportManaged) throw new Error('The selected archive package does not match the deployment solution, version and type.');
      const j = { version: 1, id, runId: snapshot.runId, accountId: snapshot.accountId, tenantId: snapshot.tenantId,
        clientKey: choice.clientKey, clientName: choice.clientName, sourceUrl: snapshot.sourceUrl, targetUrl: snapshot.targetUrl,
        sourceEnv: snapshot.sourceEnv, targetEnv: snapshot.targetEnv, destination: choice.destination,
        selected, selectedFile: 'selected.zip', companionFile: 'companion.zip', createdAt: new Date().toISOString(),
        notes: String(snapshot.notes || snapshot.description || '').slice(0, 200000), importStatus: 'prepared', exportStatus: 'waiting', syncStatus: 'waiting', attempts: 0 };
      save(j); jobs.set(id, j);
      return j;
    } catch (error) {
      try {
        // Remove only this new, unsubmitted staging copy. Preserve journals and unknown files.
        if (!fs.existsSync(safePath(path.join(dir, 'job.json')))) {
          if (fs.existsSync(safePath(selectedFile))) await fs.promises.unlink(selectedFile);
          await fs.promises.rmdir(safePath(dir));
        }
      } catch { recoveryWarnings.push(id); }
      throw error;
    }
  }
  function startCompanion(j, overlap = true) {
    if (j.exportStatus !== 'waiting' || closed) return;
    j.exportStatus = 'running'; j.exportStartedAt = new Date().toISOString(); j.parallelExport = overlap; saveQuietly(j);
    // Reserve the source barrier before invoking the asynchronous export.
    const operation = Promise.resolve().then(() => dataverse.withAccount(j.accountId, async () => {
      await authorize(j);
      const file = safePath(path.join(directory(j), j.companionFile));
      await dataverse.exportToFile(j.sourceUrl, j.selected.uniqueName, !j.selected.managed, file, { timeoutMs: 60 * 60 * 1000, maxBytes: 32 * 1024 * 1024 });
      const companion = await worker({ action: 'inspect', file });
      if (companion.uniqueName !== j.selected.uniqueName || companion.version !== j.selected.version ||
          companion.publisher !== j.selected.publisher || companion.managed === j.selected.managed) throw new Error('Companion export identity, version, publisher or package type differs. The archive needs review.');
      j.companion = companion; j.exportCompletedAt = new Date().toISOString(); j.exportStatus = 'complete'; saveQuietly(j);
    })).catch(error => { j.exportStatus = 'failed'; if (!['failed', 'skipped'].includes(j.importStatus)) j.syncStatus = 'attention'; j.error = error.archivePermanent ? error.message : 'Companion export could not be completed or verified. Check source access and package identity, then start a new deployment.'; saveQuietly(j); })
      .finally(() => { exporting.delete(j.id); void flush().catch(() => {}); });
    exporting.set(j.id, { source: j.sourceUrl, operation });
  }
  async function waitSource(url) { await Promise.all([...exporting.values()].filter(e => !url || e.source === url).map(e => e.operation)); }
  async function importFile(snapshot, choice, orgUrl, file, options = {}, progress) {
    if (!choice) return dataverse.importSolutionFromFile(orgUrl, file, options, progress);
    if (environmentUrl(orgUrl) !== environmentUrl(snapshot.targetUrl)) throw new Error('The archive target differs from the reviewed deployment.');
    const j = await prepare(snapshot, file, choice, options.expectedSha256);
    let result;
    try {
      result = await dataverse.withAccount(snapshot.accountId, () => dataverse.importSolutionFromFile(orgUrl, path.join(directory(j), j.selectedFile), {
        ...options, expectedSha256: j.selected.sha256,
        lifecycle: {
          beforeSubmit: async ({ importJobId }) => { j.importJobId = importJobId; j.importStatus = 'submitting'; save(j); },
          accepted: async ({ asyncOperationId, synchronous }) => {
            j.asyncOperationId = asyncOperationId || null; j.importStatus = 'accepted'; j.acceptedAt = new Date().toISOString(); saveQuietly(j);
            startCompanion(j, !synchronous);
          }
        }
      }, progress));
      if (result.skipped) { j.importStatus = 'skipped'; j.syncStatus = 'excluded'; }
      else if (result.ok && result.importCompleted === true) {
        j.importStatus = 'success'; j.importCompletedAt = new Date().toISOString();
        if (j.exportStatus === 'waiting') startCompanion(j, false);
      } else if (result.importAccepted || result.importCompleted || result.submissionUnknown || ['submitting', 'accepted'].includes(j.importStatus) && !result.importRejected && result.importAccepted !== false) {
        j.importStatus = result.phase === 'importTimeout' || result.importCompleted || result.submissionUnknown || !result.importAccepted ? 'unknown' : 'failed';
      } else { j.importStatus = 'failed'; j.syncStatus = 'excluded'; }
      if (['failed', 'skipped'].includes(j.importStatus)) j.syncStatus = 'excluded';
      j.importError = result.error ? 'Target import did not complete normally. See the deployment result; the original import will be checked before any upload.' : ''; saveQuietly(j);
    } catch (error) {
      j.importStatus = j.importJobId ? 'unknown' : 'failed'; j.importError = 'Target import could not be confirmed. Check the original import before deploying again.'; saveQuietly(j);
      await waitSource(j.sourceUrl); void flush().catch(() => {}); throw error;
    }
    // Before agent source repairs, complete any export bound to the failed candidate.
    if (!result.ok) await waitSource(j.sourceUrl);
    void flush().catch(() => {});
    return { ...result, archive: projection(j) };
  }
  function packageFiles(j) {
    const route = routeLabel(j.sourceEnv) + ' to ' + routeLabel(j.targetEnv);
    const base = j.clientName + '/' + route;
    const suffix = j.selected.uniqueName + '/' + j.selected.version + '/' + j.createdAt.replace(/[:.]/g, '-') + '_' + j.id;
    const managedPath = base + '/1.Managed/' + suffix;
    const unmanagedPath = base + '/2. Unmanaged/' + suffix;
    const selectedPath = (j.selected.managed ? managedPath : unmanagedPath) + '/' + j.selected.uniqueName + (j.selected.managed ? '_managed.zip' : '_unmanaged.zip');
    const companionPath = (!j.selected.managed ? managedPath : unmanagedPath) + '/' + j.selected.uniqueName + (!j.selected.managed ? '_managed.zip' : '_unmanaged.zip');
    const manifestPath = (j.selected.managed ? managedPath : unmanagedPath) + '/deployment.json';
    const manifest = { formatVersion: 1, deploymentId: j.id, runId: j.runId, clientKey: j.clientKey, clientName: j.clientName,
        sourceUrl: j.sourceUrl, targetUrl: j.targetUrl, sourceEnv: j.sourceEnv, targetEnv: j.targetEnv,
        importJobId: j.importJobId, asyncOperationId: j.asyncOperationId || null, acceptedAt: j.acceptedAt,
        importCompletedAt: j.importCompletedAt, selectedSavedAt: j.createdAt, companionExportStartedAt: j.exportStartedAt,
        companionExportCompletedAt: j.exportCompletedAt, parallelExport: j.parallelExport,
        provenance: 'Sequential source exports; not a transactional source snapshot. External same-version edits cannot be ruled out.',
        selected: { ...j.selected, path: selectedPath }, companion: { ...j.companion, path: companionPath }, destination: j.destination };
    if (j.manifest && JSON.stringify(j.manifest) !== JSON.stringify(manifest)) throw Object.assign(new Error('The sealed archive metadata changed. Restore the original journal before retrying.'), { archivePermanent: true });
    if (!j.manifest) {
      j.manifest = manifest;
      j.manifestPath = manifestPath; save(j);
    }
    j.manifestPath = manifestPath;
    return { files: [
      { path: selectedPath, local: safePath(path.join(directory(j), j.selectedFile)), sha256: j.selected.sha256 },
      { path: companionPath, local: safePath(path.join(directory(j), j.companionFile)), sha256: j.companion.sha256 },
      { path: manifestPath, content: JSON.stringify(j.manifest, null, 2) },
      { path: (j.selected.managed ? managedPath : unmanagedPath) + '/notes.md', content: j.notes }
    ], descriptors: [
      { path: j.clientName + '/_client.json', content: JSON.stringify({ formatVersion: 1, clientKey: j.clientKey, name: j.clientName }, null, 2) },
      { path: base + '/_route.json', content: JSON.stringify({ formatVersion: 1, clientKey: j.clientKey, sourceUrl: j.sourceUrl, targetUrl: j.targetUrl }, null, 2) }
    ] };
  }
  async function sealLocal(j, files, descriptors) {
    // This view uses the same hierarchy as Git. Original staging files remain the retry source.
    const packageRoot = path.join(directory(j), 'packages');
    for (const file of [...files, ...descriptors]) {
      const local = safePath(path.join(packageRoot, ...file.path.split('/')));
      await fs.promises.mkdir(path.dirname(local), { recursive: true });
      safePath(local);
      if (file.local) {
        await fs.promises.copyFile(file.local, local);
        const inspected = await worker({ action: 'inspect', file: local });
        if (inspected.sha256 !== file.sha256) throw Object.assign(new Error('An archive package changed while its local copy was saved. Restore the original package before retrying.'), { archivePermanent: true });
      }
      else await fs.promises.writeFile(local, file.content, 'utf8');
    }
    j.localSealed = true; save(j);
  }
  async function synchronize(j) {
    await authorize(j);
    const d = repos.validateDestination(j.destination);
    if (d.organization !== j.destination.organization) throw Object.assign(new Error('The captured repository organization changed. Restore the original connection.'), { archivePermanent: true });
    const { files, descriptors } = packageFiles(j);
    if (!j.localSealed) await sealLocal(j, files, descriptors);
    for (let attempt = 0; attempt < 3; attempt++) {
      await authorize(j);
      const head = await repos.head(d);
      const add = [];
      for (const descriptor of descriptors) {
        const existing = await repos.item(d, descriptor.path, head, true);
        if (existing && existing.content !== descriptor.content) throw Object.assign(new Error('This client or route folder already belongs to a different identity. Choose a distinct client name and start a new deployment.'), { archivePermanent: true });
        if (!existing) add.push(descriptor);
      }
      const prepared = await worker({ action: 'push', files: [...files, ...add], head, branch: d.branch,
        comment: `Archive ${j.selected.uniqueName} v${j.selected.version} | ${j.sourceEnv} to ${j.targetEnv} | ${j.id}` });
      const manifest = await repos.item(d, j.manifestPath, head);
      if (manifest) {
        for (const file of files) {
          const existing = await repos.item(d, file.path, head);
          if (existing?.objectId !== prepared.blobs[file.path]) throw Object.assign(new Error('The deployment archive path already contains different files. Synchronization stopped without overwriting.'), { archivePermanent: true });
        }
        // A lost response is reconciled by the immutable manifest and all blob IDs.
        j.commitId = j.commitId || head; j.reconciled = true; return;
      }
      try {
        await authorize(j);
        const response = await repos.push(d, prepared.body);
        const commitId = response.commits?.[0]?.commitId;
        if (!/^[0-9a-f]{40}$/i.test(commitId || '')) throw new Error('Azure DevOps accepted the request but did not return a commit. Retry to reconcile the archive.');
        const ref = response.refUpdates?.find(r => r.name === d.branch);
        if (!ref || ref.updateStatus && ref.updateStatus !== 'succeeded' || ref.newObjectId !== commitId) throw new Error('Azure DevOps returned an uncertain branch update. Retry to reconcile the saved archive.');
        j.commitId = commitId;
        return;
      } catch (error) { if ([409, 412].includes(error.status) && attempt < 2) continue; throw error; }
    }
  }
  async function flush() {
    if (syncing || closed) return;
    syncing = true;
    try {
      for (const j of jobs.values()) {
        if (closed) break;
        if (j.persistenceError && !saveQuietly(j)) continue;
        if (j.importStatus === 'unknown' && j.importJobId) {
          try {
            await authorize(j);
            const outcome = await dataverse.withAccount(j.accountId, () => dataverse.getImportJobOutcome(j.targetUrl, j.importJobId));
            if (outcome === 'success') {
              j.importStatus = 'success'; j.importCompletedAt = new Date().toISOString(); j.importError = '';
              if (j.exportStatus === 'waiting') { j.exportStatus = 'interrupted'; j.syncStatus = 'attention'; j.error = 'The import succeeded, but companion capture was not observed at acceptance. Start a new deployment after source continuity review.'; }
              saveQuietly(j);
            }
            if (outcome === 'failed') { j.importStatus = 'failed'; j.syncStatus = 'excluded'; saveQuietly(j); }
          } catch { /* Preserve uncertain state until the captured account is available. */ }
        }
        if (j.importStatus !== 'success' || j.exportStatus !== 'complete' || ['synced', 'attention', 'excluded'].includes(j.syncStatus) ||
            j.nextAttemptAt && Date.parse(j.nextAttemptAt) > Date.now()) continue;
        try {
          await authorize(j);
          j.syncStatus = 'uploading'; j.attempts++; save(j);
          await synchronize(j);
          j.syncStatus = 'synced'; j.error = ''; j.importError = ''; j.nextAttemptAt = null;
          j.commitUrl = j.destination.organization + '/' + encodeURIComponent(j.destination.projectId) + '/_git/' + encodeURIComponent(j.destination.repositoryId) + '/commit/' + j.commitId;
          saveQuietly(j);
        } catch (error) {
          const transient = !error.archivePermanent && !['ENOENT', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code) && (!error.status || [408, 409, 412, 429, 500, 502, 503, 504].includes(error.status));
          j.syncStatus = transient ? 'pending' : 'attention'; j.error = error.message;
          j.nextAttemptAt = transient ? new Date(Date.now() + Math.max(error.retryAfterMs || 0, Math.min(3600000, 30000 * 2 ** Math.min(j.attempts, 7)) * (0.8 + Math.random() * 0.4))).toISOString() : null; saveQuietly(j);
        }
      }
    } finally { syncing = false; }
  }
  async function retry(id) {
    const j = jobs.get(id); if (!j) throw new Error('Archive job not found.');
    await authorize(j);
    if (j.syncStatus === 'excluded' || ['failed', 'skipped', 'prepared'].includes(j.importStatus)) throw new Error('This deployment is excluded from archiving because no successful import was confirmed.');
    if (j.importStatus !== 'unknown' && ['failed', 'interrupted'].includes(j.exportStatus)) throw new Error('The companion export needs source continuity review. Start a new deployment; upload retry cannot safely export a later source package.');
    if (j.importStatus !== 'unknown' && (j.importStatus !== 'success' || j.exportStatus !== 'complete')) throw new Error('The import or companion export is still running. The archive will be queued when both complete.');
    j.nextAttemptAt = null; if (j.syncStatus === 'attention') j.syncStatus = 'pending'; save(j); await flush(); return projection(j);
  }
  function list(account) { return [...jobs.values()].filter(j => j.accountId === account.homeAccountId && j.tenantId === account.tenantId).map(projection).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  function forRun(runId) { const found = [...jobs.values()].filter(j => j.runId === runId); return found.length ? projection(found[found.length - 1]) : null; }
  function get(id, account) { const j = jobs.get(id); return j && j.accountId === account.homeAccountId && j.tenantId === account.tenantId ? projection(j) : null; }
  function assertConnectionRemovable(id) {
    if (recoveryWarnings.length) throw new Error('Review unreadable archive journals in Archive activity before deleting or changing an organization. Their destinations cannot be checked.');
    const needed = [...jobs.values()].some(j => j.destination.connectionId === id && (
      j.persistenceError || exporting.has(j.id) || !['synced', 'excluded'].includes(j.syncStatus) && !['failed', 'skipped'].includes(j.importStatus) &&
      !(j.importStatus === 'success' && ['failed', 'interrupted'].includes(j.exportStatus))));
    if (needed) throw new Error('This organization is still needed by a running, pending or unresolved archive. Finish or resolve its archives before deleting it or changing its URL. You can still edit its label or update its token.');
  }
  return { init, capture, importFile, flush, retry, list, get, forRun, assertConnectionRemovable, recoveryInfo: () => ({ unreadableJobs: recoveryWarnings.length, localPath: root }), waitSource, busySource: () => exporting.size > 0, dispose: () => { closed = true; } };
}
module.exports = { createSolutionArchives, folder };
