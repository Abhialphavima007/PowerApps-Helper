const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../electron/services/store');

test('deletes selected history records without deleting exported artifacts', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'powerapps-history-'));
  try {
    store.init(folder);
    const artifact = path.join(store.artifactsDir(), 'solution.zip');
    fs.writeFileSync(artifact, 'package');
    const first = store.addDeployment({ solution: 'First', artifact });
    const second = store.addDeployment({ solution: 'Second' });
    assert.equal(store.deleteDeployments([first.id]).deleted, 1);
    assert.deepEqual(store.listDeployments().map((item) => item.id), [second.id]);
    assert.equal(fs.readFileSync(artifact, 'utf8'), 'package');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('late Teams status persists for matching individual and queue items across restart', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'powerapps-teams-history-'));
  try {
    store.init(folder);
    const first = store.addDeployment({ solution: 'First', runId: 'run-a', teams: { sent: 0 } });
    const legacy = store.addDeployment({ solution: 'Legacy', teams: { runId: 'run-a', sent: 0 } });
    const other = store.addDeployment({ solution: 'Other', runId: 'run-b', teams: { sent: 1 } });
    store.startDeploymentQueue({ queueId: 'queue', items: [{ solutionUniqueName: 'First', version: '1.0.0.0' }] }, 'person@example.invalid');
    store.updateDeploymentQueue('queue', 0, { runId: 'run-a', teams: { sent: 0 } });
    const teams = { runId: 'run-a', closed: true, sent: 2, failedRequests: 1, state: 'attention', error: 'Temporary delivery failure' };
    store.updateTeamsRun(null); store.updateTeamsRun({ runId: 'unrelated' }); store.updateTeamsRun(teams);
    store.init(folder);
    for (const id of [first.id, legacy.id]) assert.deepEqual(store.getHistoryEntry(id).teams, teams);
    assert.equal(store.getHistoryEntry(other.id).teams.sent, 1);
    assert.deepEqual(store.getHistoryEntry('queue_queue').solutions[0].teams, teams);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
