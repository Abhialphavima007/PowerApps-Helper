'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { importHarness, response } = require('./fixtures/import-harness.cjs');
const { compareVersions } = require('../electron/services/solutionVersions');
const { isInstallationBusy, waitForInstallation, MAX_WAIT_MS } = require('../electron/services/installationWait');
const target = 'https://target.crm.dynamics.com';
const conflict = 'Cannot start the requested operation [Import] because there is another [EntityCustomization] running at this moment. Use Solution History for more details. -- The solution installation or removal failed due to the installation or removal of another solution at the same time.';

test('recognizes the screenshot and documented customization lock codes without swallowing general failures', () => {
  assert.equal(isInstallationBusy(conflict), true);
  for (const code of ['0x8004F061', '0x8004F062', '0x8004F063', '0x8004F064', '0x8004F067']) assert.equal(isInstallationBusy('Translated message', code), true);
  for (const message of ['Missing dependencies', 'Solution installation failed', '', 'RibbonData metadata is invalid']) assert.equal(isInstallationBusy(message), false);
  assert.equal(isInstallationBusy('Cannot start another [Import] because there is a previous [RibbonData] running at this moment.'), true);
});

test('numeric solution versions compare across three/four parts, zeros and large numbers', () => {
  assert.equal(compareVersions('1.0.9', '1.0.10.0'), -1);
  assert.equal(compareVersions('1.0.10.0', '1.0.9'), 1);
  assert.equal(compareVersions('01.0.0', '1.0.0.0'), 0);
  assert.equal(compareVersions('99999999999999999999.0.0', '2.0.0'), 1);
  for (const version of [null, '', '1.0', '1.2.x.4', '1.2.3.4.5', ' 1.2.3']) assert.throws(() => compareVersions(version, '1.0.0'), error => error.phase === 'targetVerification');
});

for (const managed of [true, false]) {
  for (const version of ['1.0.10', '1.0.10.0', '1.0.11.0']) {
    test(`single ${managed ? 'managed' : 'unmanaged'} import skips target ${version} without submitting`, async t => {
      const h = importHarness(t, { installed: [['Sample', { version, ismanaged: managed }]] });
      const item = h.file('Sample', '1.0.10.0', managed);
      const result = await h.dataverse.importSolutionFromFile(target, item.artifact);
      assert.equal(result.ok, true); assert.equal(result.skipped, true); assert.equal(result.importCompleted, false);
      assert.equal(result.sha256, item.sha256); assert.equal(result.installedVersion, version);
      assert.equal(h.submitted.length, 0);
      assert.equal(h.requests.some(request => request.method === 'POST'), false);
    });
  }
  test(`newer ${managed ? 'managed' : 'unmanaged'} package imports an update with its own wait budget`, async t => {
    const h = importHarness(t, { installed: [['Sample', { version: '1.0.9.0', ismanaged: managed }]] });
    const result = await h.dataverse.importSolutionFromFile(target, h.file('Sample', '1.0.10.0', managed).artifact);
    assert.equal(result.ok, true); assert.equal(result.importCompleted, true);
    assert.deepEqual(h.submitted, ['Sample']);
    assert.equal(result.importTimeoutMinutes, managed ? 180 : 60);
    const statusQuery = h.requests.find(request => request.url.includes('asyncoperationid ne'));
    assert.ok(statusQuery.url.includes(result.asyncOperationId));
  });
}

for (const type of [45, 76, 93, 203, 204, 207, 208, 211, 337]) {
  test(`waits for operation type ${type} before a single import`, async t => {
    let reads = 0;
    const h = importHarness(t, { respond(call) {
      if (call.url.includes('/asyncoperations?')) {
        assert.ok(call.url.includes(`operationtype eq ${type}`));
        return response({ value: ++reads === 1 ? [{ name: 'Platform operation', operationtype: type }] : [] });
      }
      if (call.url.endsWith('/ImportSolutionAsync')) assert.ok(reads >= 2);
    } });
    const messages = [];
    const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact, {}, (_percent, message) => messages.push(message));
    assert.equal(result.ok, true); assert.ok(h.time() >= 10000);
    assert.ok(messages.some(message => /Waiting for background/.test(message)));
  });
}

for (const error of [{ message: conflict }, { message: 'Translated conflict', code: '0x8004F064' }]) {
  test(`retries a rejected concurrent single submission: ${error.code || 'screenshot'}`, async t => {
    let submissions = 0;
    const ids = [];
    const h = importHarness(t, { respond(call) {
      if (call.url.endsWith('/ImportSolutionAsync')) {
        ids.push(call.body.ImportJobId);
        if (++submissions === 1) return response({ error }, 400);
      }
    } });
    const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact);
    assert.equal(result.ok, true); assert.equal(submissions, 2);
    assert.notEqual(ids[0], ids[1]); assert.ok(h.time() >= 20000);
  });
}

test('repeated customization rejections share one 15-minute deadline', async t => {
  const h = importHarness(t, { respond(call) {
    if (call.url.endsWith('/ImportSolutionAsync')) return response({ error: { message: conflict } }, 400);
  } });
  const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact);
  assert.equal(result.ok, false); assert.equal(result.phase, 'installation');
  assert.equal(h.time(), MAX_WAIT_MS); assert.match(result.error, /15 minutes/);
  assert.equal(result.importCompleted, false);
});

test('a busy environment times out before submitting any import', async t => {
  const h = importHarness(t, { respond(call) {
    if (call.url.includes('/asyncoperations?')) return response({ value: [{ name: 'Still installing' }] });
  } });
  const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact);
  assert.equal(result.phase, 'installation'); assert.equal(h.time(), MAX_WAIT_MS);
  assert.equal(h.submitted.length, 0);
});

test('temporary readiness errors retry; authorization and invalid schema errors stop', async () => {
  let time = 0, reads = 0;
  await waitForInstallation({ now: () => time, sleep: async ms => { time += ms; }, readActive: async () => {
    if (++reads === 1) throw Object.assign(new Error('Unavailable'), { status: 503 });
    return [];
  } });
  assert.equal(time, 10000);
  for (const error of [Object.assign(new Error('Denied'), { status: 403 }), new Error('Invalid schema')]) {
    await assert.rejects(waitForInstallation({ readActive: async () => { throw error; }, sleep: async () => assert.fail('Must stop') }), error);
  }
});

for (const status of [400, 401, 403]) {
  test(`a ${status} generic/auth submission failure is not automatically replayed`, async t => {
    let submissions = 0;
    const h = importHarness(t, { respond(call) {
      if (call.url.endsWith('/ImportSolutionAsync')) { submissions++; return response({ error: { message: status === 400 ? 'Invalid package' : conflict } }, status); }
    } });
    const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact);
    assert.equal(result.ok, false); assert.equal(submissions, 1); assert.notEqual(result.importRejected, true);
  });
}

test('an accepted job failing with a customization lock stops without automatic replay', async t => {
  const h = importHarness(t, { respond(call) {
    if (call.url.includes('/asyncoperations(')) return response({ statecode: 3, statuscode: 31, message: conflict });
  } });
  const item = h.file();
  const result = await h.dataverse.importSolutionFromFile(target, item.artifact);
  assert.equal(result.ok, false); assert.equal(result.phase, 'installation'); assert.equal(result.importAccepted, true);
  assert.equal(result.sha256, item.sha256); assert.equal(h.submitted.length, 1);
});

test('post-import readiness failure records completion; post-skip failure does not', async t => {
  for (const skipped of [true, false]) {
    let reads = 0;
    const h = importHarness(t, { installed: skipped ? [['Sample', { version: '1.0.0.0', ismanaged: true }]] : [], respond(call) {
      if (call.url.includes('/asyncoperations?') && ++reads > 1) return response({ error: { message: 'Access denied' } }, 403);
    } });
    const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact);
    assert.equal(result.ok, false); assert.equal(result.importCompleted, !skipped);
  }
});

for (const value of [null, [{ uniquename: 'Other', version: '1.0.0.0', ismanaged: true }],
  [{ uniquename: 'Sample', version: 'bad', ismanaged: true }],
  [{ uniquename: 'Sample', version: '1.0.0.0', ismanaged: false }],
  [{ uniquename: 'Sample', version: '1.0.0.0', ismanaged: true }, { uniquename: 'Sample', version: '1.0.0.0', ismanaged: true }]]) {
  test(`invalid or conflicting target metadata stops before submission: ${JSON.stringify(value)}`, async t => {
    const h = importHarness(t, { respond: call => call.url.includes('/solutions?') && response({ value }) });
    const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact);
    assert.equal(result.ok, false); assert.equal(result.phase, 'targetVerification'); assert.equal(h.submitted.length, 0);
  });
}

test('missing/changed artifacts and expired captured accounts stop before importing', async t => {
  const h = importHarness(t);
  const item = h.file();
  const result = await h.dataverse.importSolutionFromFile(target, item.artifact, { expectedSha256: 'a'.repeat(64) });
  assert.equal(result.phase, 'artifact'); assert.equal(h.submitted.length, 0);
  const expired = importHarness(t, { authError: true });
  const authResult = await expired.dataverse.withAccount('original-account', () => expired.dataverse.importSolutionFromFile(target, expired.file().artifact));
  assert.equal(authResult.phase, 'authentication'); assert.equal(expired.requests.length, 0);
});

test('explicit same-version retry still skips a newer target', async t => {
  for (const version of ['1.0.0.0', '1.0.1.0']) {
    const h = importHarness(t, { installed: [['Sample', { version, ismanaged: true }]] });
    const result = await h.dataverse.importSolutionFromFile(target, h.file().artifact, { retrySameVersion: true });
    assert.equal(result.ok, true); assert.equal(h.submitted.length, version === '1.0.0.0' ? 1 : 0);
  }
});
