'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { solutionKey } = require('./solutionVersions');

// v1.1.0 — reconstruct distinct ZIP versions in their original reviewed order.
// The target and account come from history, never from renderer-supplied URLs.
function prepareHistoryRetry(record, account, zip, artifacts = []) {
  if (!record) throw new Error('This history record was removed. Refresh history.');
  if (!account?.homeAccountId || !record.account ||
      account.username?.toLowerCase() !== record.account.toLowerCase()) {
    throw new Error('Sign in with the Microsoft account used for this deployment before retrying.');
  }
  const solutions = record.kind === 'queue' ? record.solutions : [record];
  if (!Array.isArray(solutions) || !solutions.length || solutions.length > 100 ||
      solutions.some(solution => !solution?.solutionUniqueName || !solution.version || typeof solution.exportManaged !== 'boolean')) {
    throw new Error('This older history does not retain every solution identity, version and type. Review the original packages in Deploy.');
  }
  if (!Array.isArray(artifacts) || artifacts.length > 100) throw new Error('Choose at most 100 original solution ZIPs.');
  const selected = new Map();
  for (const artifact of artifacts) {
    const inspection = zip.inspect(fs.readFileSync(artifact));
    const key = solutionKey({ solutionUniqueName: inspection.uniqueName || '', version: inspection.version, exportManaged: inspection.managed });
    if (!solutions.some(solution => solutionKey(solution) === key)) {
      if (solutions.some(solution => solution.solutionUniqueName.toLowerCase() === inspection.uniqueName?.toLowerCase())) {
        throw new Error('A selected ZIP does not match its history identity, version or type. Choose the original packages.');
      }
      throw new Error('A selected ZIP is not part of this original deployment. Choose only the original packages.');
    }
    if (selected.has(key)) throw new Error('Choose each original solution ZIP only once.');
    selected.set(key, artifact);
  }
  const items = solutions.map(solution => {
    const saved = record.package?.items?.find(item => item.version ? solutionKey(item) === solutionKey(solution)
      : item.solutionUniqueName === solution.solutionUniqueName);
    const artifact = selected.get(solutionKey(solution)) || solution.artifact || saved?.artifact;
    if (!artifact || !fs.existsSync(artifact)) {
      throw new Error(`The original ZIP for ${solution.solutionUniqueName || solution.solution} is unavailable. Use Retry with selected ZIPs to choose the original packages for this history.`);
    }
    const bytes = fs.readFileSync(artifact);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const expected = solution.sha256 || saved?.sha256;
    if (expected && expected !== sha256) throw new Error('An original ZIP changed since deployment. Reselect and review the packages in Deploy.');
    const inspection = zip.inspect(bytes);
    if (inspection.uniqueName !== solution.solutionUniqueName || inspection.version !== solution.version ||
        inspection.managed !== !!solution.exportManaged) {
      throw new Error('An original ZIP no longer matches its history identity, version or type. Reselect the packages in Deploy.');
    }
    return { solution: solution.solution, solutionUniqueName: inspection.uniqueName,
      artifact, sha256, version: inspection.version, exportManaged: inspection.managed,
      // An accepted failed job may have stamped the version before failing.
      // Retry that version explicitly; the shared policy still skips newer targets.
      retrySameVersion: solution.status === 'failed' && (solution.importAccepted === true || solution.retrySameVersion === true) &&
        !solution.importCompleted && solution.phase !== 'importTimeout',
      // Monitoring expiry does not prove server failure. Resolve the saved job
      // before starting this retry, even if the solution version was stamped.
      ...(solution.status === 'failed' && solution.phase === 'importTimeout' && !solution.importCompleted
        ? { pendingImportJobId: solution.importJobId || null } : {}) };
  });
  return { mode: 'file', accountId: account.homeAccountId, targetUrl: record.targetUrl,
    targetEnv: record.targetEnv, items, package: record.package, retryOf: record.id,
    overwrite: record.overwrite ?? true, publishChanges: record.publishChanges ?? true,
    description: record.description, notes: record.notes, workItems: record.workItems };
}

module.exports = { prepareHistoryRetry };
