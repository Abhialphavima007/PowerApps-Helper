'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { importHarness, response } = require('./fixtures/import-harness.cjs');
const { prepareHistoryRetry } = require('../electron/services/historyRetry');
const zip = require('../electron/services/solutionZip');
const queue = require('../electron/services/deploymentQueue');
const store = require('../electron/services/store');
const library = require('../electron/services/packageLibrary');
const account = { homeAccountId: 'original-account', username: 'person@example.invalid' };
const target = 'https://target.crm.dynamics.com';
const { createTeamsNotifications } = require('../electron/services/teamsNotifications');

function ipcHarness(h) {
  const registered = new Map();
  store.init(path.join(h.folder, 'history'));
  fs.mkdirSync(path.join(h.folder, 'library'), { recursive: true });
  store.saveSettings({ packageLibraryFolder: path.join(h.folder, 'library') });
  const source = fs.readFileSync(path.resolve(__dirname, '../electron/main.js'), 'utf8');
  const context = { ipcMain: { handle: (name, handler) => registered.set(name, handler) },
    auth: { status: async () => ({ signedIn: true, account }) }, store, zip, crypto,
    dataverse: h.dataverse, deploymentQueue: queue, prepareHistoryRetry,
    packageLibrary: library, libraryFolder: () => path.join(h.folder, 'library'),
    structuredClone, deploymentHandler: handler => (...args) => Promise.resolve().then(() => handler(...args)).catch(error => ({ ok: false, error: error.message })),
    ok: value => ({ ok: true, ...value }), fail: error => ({ ok: false, error: error.message }),
    win: null, stage() {}, notifyDeployment() {}, automationSettings: () => ({}),
    teamsNotifications: { start() {}, update() {}, finish() { return {}; } },
    deploymentAutomation: { recordOutcome: async () => ({ ok: true }) },
    saveDeploymentRecord: async record => store.addDeployment(record)
  };
  vm.runInNewContext(source.slice(source.indexOf('function registerIpc() {')), context);
  context.registerIpc();
  return { invoke: (name, params) => registered.get(name)({}, params), context };
}

test('single existing-ZIP IPC continues fresh periodic Teams observations after temporary failure and returns settled delivery status', async t => {
  const h = importHarness(t); const ipc = ipcHarness(h); const a = h.file('A');
  const settings = { enabled: true, transport: 'workflow', recipients: 'person@example.invalid', progress: true, intervalMinutes: 10 };
  const privateStore = new Map(), ticks = [], events = [];
  t.mock.method(global, 'setInterval', (callback, gap) => { ticks.push({ callback, gap }); return { unref() {} }; });
  t.mock.method(global, 'clearInterval', () => {});
  t.mock.method(global, 'fetch', async (_url, options) => {
    events.push(JSON.parse(options.body));
    if (events.length === 1) throw new Error('Synthetic network failure');
    return { ok: true, status: 202, body: { async cancel() {} } };
  });
  store.saveSettings({ teamsNotifications: settings });
  const service = createTeamsNotifications({ auth: ipc.context.auth, getSettings: store.getSettings,
    credentials: { get: key => privateStore.get(key), save: (key, value) => privateStore.set(key, value) },
    notify() {}, onStatus: data => { if (data.closed) store.updateTeamsRun(data); } });
  service.saveWorkflow('https://synthetic.logic.azure.com/workflows/test/triggers/manual/paths/invoke?sig=synthetic-test-only', settings);
  t.after(() => service.dispose()); ipc.context.teamsNotifications = service;
  let releaseImport, releaseReporting;
  ipc.context.dataverse = { importSolutionFromFile: () => new Promise(resolve => { releaseImport = resolve; }) };
  ipc.context.deploymentAutomation.recordOutcome = () => new Promise(resolve => { releaseReporting = resolve; });
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  const pending = ipc.invoke('deploy:import', { targetEnvUrl: target, targetEnvName: 'Target', artifact: a.artifact,
    solutionName: 'A', version: a.version, exportManaged: true });
  await settle();
  assert.equal(ticks[0].gap, 10 * 60000); assert.equal(events.length, 1);
  assert.equal(service.list()[0].failedRequests, 1);
  ticks[0].callback(); await settle();
  assert.equal(events.length, 2); assert.match(JSON.stringify(events[1]), /Starting import/);
  releaseImport({ ok: true, importCompleted: true }); await settle();
  assert.equal(events.length, 3);
  releaseReporting({ ok: true }); const result = await pending;
  assert.equal(result.teams.sent, 2); assert.equal(result.teams.failedRequests, 1);
  assert.equal(result.teams.closed, true); assert.equal(result.teams.periodicUpdatesPaused, false);
  assert.equal(result.teams.state, 'attention'); assert.ok(result.teams.completedAt);
});

function history(items, extra = {}) {
  return { id: 'old-history', kind: 'queue', status: 'failed', solutions: items, account: account.username,
    targetUrl: target, targetEnv: 'Original target', overwrite: false, publishChanges: false,
    description: 'Original description', notes: 'Original notes', ...extra };
}

test('History preparation preserves route, order, settings and bytes regardless of selection order', t => {
  const h = importHarness(t); const a = h.file('A'), b = h.file('B');
  const record = history([a, b]);
  const retry = prepareHistoryRetry(record, account, zip, [b.artifact, a.artifact]);
  assert.deepEqual(retry.items.map(item => item.solutionUniqueName), ['A', 'B']);
  assert.equal(retry.targetUrl, target); assert.equal(retry.accountId, account.homeAccountId);
  assert.equal(retry.overwrite, false); assert.equal(retry.publishChanges, false); assert.equal(retry.notes, record.notes);
  assert.equal(retry.retryOf, record.id); assert.equal(retry.items[0].sha256, a.sha256);
});

test('History does not treat monitoring timeout as a confirmed failed import', t => {
  const h = importHarness(t); const a = h.file('A');
  const importJobId = crypto.randomUUID();
  const retry = prepareHistoryRetry(history([{ ...a, status: 'failed', phase: 'importTimeout',
    importAccepted: true, importJobId }]), account, zip);
  assert.equal(retry.items[0].retrySameVersion, false);
  assert.equal(retry.items[0].pendingImportJobId, importJobId);
});

for (const outcome of ['running', 'unconfirmed', 'success', 'failed']) {
  test(`History resolves an original timed-out job (${outcome}) before importing anything`, async t => {
    const importJobId = crypto.randomUUID();
    const h = importHarness(t, { installed: [['B', { version: '1.0.0.0', ismanaged: true }]], respond(call) {
      if (call.url.includes(`/importjobs(${importJobId})`)) return response({
        progress: outcome === 'running' ? 50 : 100,
        completedon: outcome === 'running' ? null : '2026-11-30T00:00:00Z',
        data: outcome === 'unconfirmed' ? '<ImportLog/>' : `<ImportLog result="${outcome === 'failed' ? 'failure' : outcome}"/>`
      });
    } });
    const ipc = ipcHarness(h); const items = [h.file('A'), h.file('B'), h.file('C')];
    store.startDeploymentQueue({ queueId: 'timeout', items, targetUrl: target, targetEnv: 'Original target' }, account.username);
    store.updateDeploymentQueue('timeout', 1, { status: 'failed', phase: 'importTimeout', importAccepted: true, importJobId });
    store.updateDeploymentQueue('timeout', null, { status: 'failed' });
    const result = await ipc.invoke('history:retry', { id: 'queue_timeout' });
    if (['running', 'unconfirmed'].includes(outcome)) {
      assert.equal(result.ok, false); assert.match(result.error, /still running or its outcome is unconfirmed/);
      assert.deepEqual(h.submitted, []);
    } else {
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(h.submitted, outcome === 'failed' ? ['A', 'B', 'C'] : ['A', 'C']);
      assert.equal(result.alreadyInstalled, outcome === 'failed' ? 0 : 1);
    }
    assert.ok(h.accountCalls.every(value => value === account.homeAccountId));
  });
}

test('History blocks uncertain timeouts without a valid job reference or read access', async t => {
  for (const importJobId of [undefined, 'not-a-guid', crypto.randomUUID()]) {
    const h = importHarness(t, { respond(call) {
      if (call.url.includes('/importjobs(')) return response({ error: { message: 'Read access denied' } }, 403);
    } });
    const ipc = ipcHarness(h); const a = h.file('A');
    store.startDeploymentQueue({ queueId: 'unknown', items: [a], targetUrl: target }, account.username);
    store.updateDeploymentQueue('unknown', 0, { status: 'failed', phase: 'importTimeout', importJobId });
    const result = await ipc.invoke('history:retry', { id: 'queue_unknown' });
    assert.equal(result.ok, false); assert.match(result.error, /job reference|Read access denied/);
    assert.equal(h.requests.some(call => call.method === 'POST'), false);
  }
});

test('History rejects account changes, empty/legacy identity, unknown/duplicate ZIPs and changed bytes', t => {
  const h = importHarness(t); const a = h.file('A'), other = h.file('Other');
  const record = history([a]);
  assert.throws(() => prepareHistoryRetry(record, { ...account, username: 'different@example.invalid' }, zip), /account/);
  assert.throws(() => prepareHistoryRetry(null, account, zip), /removed/);
  for (const solutions of [[], null, [{ solution: 'Unknown' }]]) assert.throws(() => prepareHistoryRetry(history(solutions), account, zip), /older history/);
  assert.throws(() => prepareHistoryRetry(record, account, zip, [other.artifact]), /not part/);
  assert.throws(() => prepareHistoryRetry(record, account, zip, [a.artifact, a.artifact]), /only once/);
  fs.appendFileSync(a.artifact, 'changed');
  assert.throws(() => prepareHistoryRetry(record, account, zip), /changed/);
});

test('older records can select missing original ZIPs but cannot substitute a different version/type', t => {
  const h = importHarness(t); const a = h.file('A');
  const legacy = { ...a, artifact: 'missing-original.zip', sha256: undefined };
  assert.throws(() => prepareHistoryRetry(history([legacy]), account, zip), /Retry with selected ZIPs/);
  assert.equal(prepareHistoryRetry(history([legacy]), account, zip, [a.artifact]).items[0].sha256, a.sha256);
  h.file('A', '2.0.0.0');
  assert.throws(() => prepareHistoryRetry(history([legacy]), account, zip, [a.artifact]), /identity, version or type/);
});

test('single IPC import skips installed unmanaged solution and does not publish', async t => {
  const h = importHarness(t, { installed: [['A', { version: '1.0.0.0', ismanaged: false }]] });
  const ipc = ipcHarness(h); const a = h.file('A', '1.0.0.0', false);
  const result = await ipc.invoke('deploy:import', { targetEnvUrl: target, artifact: a.artifact, solutionName: 'A', publishChanges: true, exportManaged: false });
  assert.equal(result.ok, true); assert.equal(result.skipped, true);
  assert.equal(h.requests.some(request => request.method === 'POST'), false);
});

for (const packageMode of [false, true]) {
  test(`${packageMode ? 'saved package' : 'sequential ZIP queue'} waits between imports and retries rejected customization conflict`, async t => {
    let posts = 0, afterA = false, postReads = 0;
    const h = importHarness(t, { respond(call, state) {
      if (call.url.endsWith('/ImportSolutionAsync') && ++posts === 1) return response({ error: { code: '0x8004F063', message: 'Platform operation is busy' } }, 400);
      if (call.url.includes('/asyncoperations(') && state.submitted[0] === 'A') afterA = true;
      if (call.url.includes('/asyncoperations?') && afterA && ++postReads === 1) return response({ value: [{ name: 'Microsoft app update', operationtype: 337 }] });
      if (call.url.endsWith('/ImportSolutionAsync') && state.submitted.length) assert.ok(postReads >= 3, 'B must wait for post-A installation and two idle checks');
    } });
    const ipc = ipcHarness(h); const items = [h.file('A'), h.file('B')];
    let packageRef;
    if (packageMode) {
      const recipe = await library.save(path.join(h.folder, 'library'), { schemaVersion: 2, mode: 'file', name: 'Test package', description: '', exportManaged: true, items });
      packageRef = { id: recipe.id, hash: recipe.hash };
    }
    const result = await ipc.invoke('deploy:queue', { mode: 'file', accountId: account.homeAccountId, targetUrl: target, targetEnv: 'Target', items, packageRef });
    assert.equal(result.ok, true, result.error); assert.deepEqual(h.submitted, ['A', 'B']); assert.equal(posts, 3);
    assert.ok(h.accountCalls.every(id => id === account.homeAccountId));
  });
}

for (const packageMode of [false, true]) {
  test(`${packageMode ? 'source package' : 'source queue'} skips installed versions, updates older versions and waits through customization locks`, async t => {
    let readiness = 0, posts = 0;
    const h = importHarness(t, { installed: [['A', { version: '1.0.0.0', ismanaged: true }],
      ['B', { version: '0.9.0.0', ismanaged: true }]], respond(call) {
      if (call.url.includes('/asyncoperations?') && ++readiness === 1) return response({ value: [{ name: 'Microsoft customization', operationtype: 93 }] });
      if (call.url.endsWith('/ImportSolutionAsync') && ++posts === 1) return response({ error: { code: '0x8004F061', message: 'Translated lock message' } }, 400);
    } });
    const sourceUrl = 'https://source.crm.dynamics.com';
    const items = ['A', 'B', 'C'].map(name => {
      const item = h.file(name);
      return { ...item, solutionId: crypto.randomUUID(), analysis: { artifact: item.artifact, inspection: zip.inspect(item.artifact) } };
    });
    h.dataverse.listSolutions = async url => {
      assert.equal(url, sourceUrl);
      return { ok: true, solutions: items.map(item => ({ uniqueName: item.solutionUniqueName, solutionId: item.solutionId, version: item.version, isManaged: false })) };
    };
    const ipc = ipcHarness(h); let packageRef;
    if (packageMode) {
      const recipe = await library.save(path.join(h.folder, 'library'), { name: 'Source package', description: '',
        mode: 'source', sourceUrl, sourceEnv: 'Source', exportManaged: true, items });
      packageRef = { id: recipe.id, hash: recipe.hash };
    }
    const result = await ipc.invoke('deploy:queue', { mode: 'source', sourceUrl, sourceEnv: 'Source',
      targetUrl: target, targetEnv: 'Target', exportManaged: true, accountId: account.homeAccountId, items, packageRef });
    assert.equal(result.ok, true, result.error); assert.equal(result.alreadyInstalled, 1);
    assert.deepEqual(h.submitted, ['B', 'C']); assert.equal(posts, 3);
    assert.equal(result.results[1].importTimeoutMinutes, 180); assert.equal(result.results[2].importTimeoutMinutes, 60);
  });
}

test('package fails at B; after restart History retry skips A, retries B, then starts C', async t => {
  let failB = true;
  const h = importHarness(t, { respond(call, state) {
    if (call.url.includes('/asyncoperations(')) {
      const inspection = state.jobs.get(call.url.match(/asyncoperations\(([^)]+)\)/)[1]);
      if (inspection.uniqueName === 'B' && failB) {
        // Simulate Dataverse stamping the version before the accepted job fails.
        state.installed.set('B', { version: inspection.version, ismanaged: true });
        return response({ statecode: 3, statuscode: 31, message: 'Synthetic import failure' });
      }
    }
  } });
  const ipc = ipcHarness(h); const items = [h.file('A'), h.file('B'), h.file('C')];
  const recipe = await library.save(path.join(h.folder, 'library'), { schemaVersion: 2, mode: 'file', name: 'Original package', description: '', exportManaged: true, items });
  const first = await ipc.invoke('deploy:queue', { mode: 'file', accountId: account.homeAccountId, targetUrl: target, targetEnv: 'Original target', items,
    description: 'Original description', notes: 'Original notes', packageRef: { id: recipe.id, hash: recipe.hash } });
  assert.equal(first.ok, false); assert.deepEqual(h.submitted, ['A', 'B']);
  store.init(path.join(h.folder, 'history'));
  const originalId = 'queue_' + first.queueId;
  const original = store.getHistoryEntry(originalId);
  assert.equal(original.solutions[2].artifact, items[2].artifact); assert.equal(original.solutions[2].status, 'skipped');
  assert.equal(original.solutions[1].importAccepted, true);
  failB = false;
  // Changing the current renderer selection cannot change the retry route/order.
  const retry = await ipc.invoke('history:retry', { id: originalId, targetUrl: 'https://other.crm.dynamics.com', items: [], requestId: 'retry-request' });
  assert.equal(retry.ok, true, retry.error); assert.equal(retry.alreadyInstalled, 1);
  assert.deepEqual(h.submitted, ['A', 'B', 'B', 'C']);
  const retried = store.getHistoryEntry('queue_' + retry.queueId);
  assert.equal(retried.targetEnv, 'Original target'); assert.equal(retried.retryOf, originalId);
  assert.equal(retried.notes, 'Original notes'); assert.equal(retried.package.id, recipe.id);
  assert.equal(retried.solutions[0].skipped, true);
  assert.deepEqual(store.getHistoryEntry(originalId), original);
});

test('retry with installed A/B skips both and imports C; failed retry reports installed count', async t => {
  const h = importHarness(t, { installed: [['A', { version: '1.0.0.0', ismanaged: true }], ['B', { version: '2.0.0.0', ismanaged: true }]], respond(call) {
    if (call.url.endsWith('/ImportSolutionAsync')) return response({ error: { message: 'C failed' } }, 400);
  } });
  const ipc = ipcHarness(h); const items = [h.file('A'), h.file('B'), h.file('C')];
  store.startDeploymentQueue({ queueId: 'original', items, targetUrl: target, targetEnv: 'Target' }, account.username);
  store.updateDeploymentQueue('original', null, { status: 'failed' });
  const result = await ipc.invoke('history:retry', { id: 'queue_original' });
  assert.equal(result.ok, false); assert.equal(result.alreadyInstalled, 2);
  assert.match(result.error, /C failed/);
});

test('retrying a retry still submits a previously accepted failure after a rejected retry', async t => {
  let reject = true;
  const h = importHarness(t, { installed: [['B', { version: '1.0.0.0', ismanaged: true }]], respond(call) {
    if (reject && call.url.endsWith('/ImportSolutionAsync')) return response({ error: { message: 'Package rejected' } }, 400);
  } });
  const ipc = ipcHarness(h); const b = h.file('B');
  store.startDeploymentQueue({ queueId: 'first', items: [b], targetUrl: target }, account.username);
  store.updateDeploymentQueue('first', 0, { status: 'failed', importAccepted: true, importCompleted: false });
  const firstRetry = await ipc.invoke('history:retry', { id: 'queue_first' });
  assert.equal(firstRetry.ok, false); assert.equal(h.submitted.length, 0);
  reject = false;
  const secondRetry = await ipc.invoke('history:retry', { id: 'queue_' + firstRetry.queueId });
  assert.equal(secondRetry.ok, true, secondRetry.error);
  assert.deepEqual(h.submitted, ['B']); assert.equal(secondRetry.alreadyInstalled, 0);
});

test('History retry uses the deployment lock; concurrent imports/account changes are blocked', async t => {
  const h = importHarness(t); const ipc = ipcHarness(h); const a = h.file('A');
  store.startDeploymentQueue({ queueId: 'original', items: [a], targetUrl: target }, account.username);
  let release; const entered = new Promise(resolve => { ipc.context.dataverse = { ...h.dataverse, whoami: () => { resolve(); return new Promise(r => { release = r; }); } }; });
  const pending = ipc.invoke('history:retry', { id: 'queue_original' });
  await entered;
  assert.match((await ipc.invoke('deploy:import', {})).error, /already running/);
  assert.match((await ipc.invoke('auth:signOut', account.homeAccountId)).error, /Wait for deployment/);
  release({ ok: true }); assert.equal((await pending).ok, true);
});

test('preload exposes the additive History retry contract', async () => {
  let api; const calls = [];
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../electron/preload.js'), 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, ipcRenderer: { invoke: async (...args) => calls.push(args) } })
  });
  await api.history.retry('history-id', 'request-id', ['original.zip']);
  assert.equal(calls[0][0], 'history:retry');
  assert.equal(calls[0][1].id, 'history-id'); assert.equal(calls[0][1].requestId, 'request-id');
});
