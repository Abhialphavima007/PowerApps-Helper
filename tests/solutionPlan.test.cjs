'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const { assessVersions, requireVersionPlan } = require('../electron/services/solutionPlan');
const { normalizeVersion, compareVersions } = require('../electron/services/solutionVersions');
const zip = require('../electron/services/solutionZip');
const queue = require('../electron/services/deploymentQueue');
const library = require('../electron/services/packageLibrary');
const { prepareHistoryRetry } = require('../electron/services/historyRetry');
const { importHarness, solutionBytes } = require('./fixtures/import-harness.cjs');

function file(h, version, managed = true, content = 'content') {
  const archive = new AdmZip(solutionBytes('Sample', version, managed));
  archive.addFile('customizations.xml', Buffer.from(content));
  const bytes = archive.toBuffer();
  const artifact = path.join(h.folder, `${version}-${managed}-${content}.zip`);
  fs.writeFileSync(artifact, bytes);
  return { solutionUniqueName: 'Sample', solution: 'Sample', version, exportManaged: managed,
    artifact, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), analysis: { artifact, inspection: zip.inspect(bytes) } };
}
test('numeric identity treats three/four parts and leading zeros consistently, without number overflow', () => {
  assert.equal(normalizeVersion('01.0.67'), '1.0.67.0');
  assert.equal(compareVersions('1.0.67', '1.0.67.0'), 0);
  assert.equal(compareVersions('1.0.99999999999999999', '1.0.99999999999999998.0'), 1);
  assert.throws(() => normalizeVersion('1.0.invalid'));
});
test('ascending and descending different versions are accepted with update advice', t => {
  const h = importHarness(t); const a = file(h, '1.0.9'), b = file(h, '2.0.0.0');
  const ascending = requireVersionPlan([a, b], 'file');
  assert.match(ascending.guidance[0].message, /Versions are ascending/);
  assert.match(ascending.guidance[0].message, /appears to be a version increment/);
  assert.match(ascending.guidance[0].message, /Managed Upgrade is a separate operation/);
  assert.match(requireVersionPlan([b, a], 'file').guidance[0].message, /does not downgrade/);
  assert.equal(assessVersions([a, { ...a }]).duplicates[0], 1);
  assert.throws(() => requireVersionPlan([a, a], 'file'), /identical/);
});
test('content changes do not imply an Upgrade or a version-only increment', t => {
  const h = importHarness(t); const a = file(h, '1.0.0.0'), b = file(h, '1.0.0.1', true, 'changed');
  assert.match(requireVersionPlan([a, b], 'file').guidance[0].message, /Review package content and dependencies/);
  assert.notEqual(a.analysis.inspection.contentFingerprint, b.analysis.inspection.contentFingerprint);
  const c = { ...b, analysis: { inspection: { publisherUniqueName: 'Other' } } };
  a.analysis.inspection.publisherUniqueName = 'Original';
  assert.throws(() => requireVersionPlan([a, c], 'file'), /publisher changed/);
});
test('conflicting same version/type, malformed metadata and duplicate live sources are rejected', t => {
  const h = importHarness(t); const a = file(h, '1.0.0');
  const conflict = file(h, '1.0.0.0', true, 'different');
  assert.throws(() => requireVersionPlan([a, conflict], 'file'), /same numeric version/);
  assert.throws(() => requireVersionPlan([a, file(h, '1.0.1', false)], 'file'), /managed and unmanaged/);
  assert.throws(() => requireVersionPlan([a, { ...a, version: '1.1.0' }], 'source'), /live source solution once/);
  for (const item of [{ ...a, solutionUniqueName: '' }, { ...a, version: 'bad' }, { ...a, exportManaged: null }]) {
    assert.ok(assessVersions([item]).errors.length);
  }
  assert.throws(() => assessVersions(null)); assert.throws(() => assessVersions([], 'unknown'));
  assert.throws(() => assessVersions(Array(101).fill(a)));
});
test('file queue, saved package reload and History retry preserve two versions in original order', async t => {
  const h = importHarness(t); const a = file(h, '1.0.0'), b = file(h, '1.0.1.0');
  const folder = path.join(h.folder, 'library'); fs.mkdirSync(folder);
  const recipe = await library.save(folder, { mode: 'file', name: 'Two versions', items: [a, b] });
  const resolved = await library.resolve(await library.get(folder, { id: recipe.id, hash: recipe.hash }));
  assert.deepEqual(resolved.items.map(item => item.version), ['1.0.0', '1.0.1.0']);
  const savedSnapshot = { mode: 'file', targetUrl: 'https://target.crm.dynamics.com', items: [a, b], packageRef: { id: recipe.id, hash: recipe.hash } };
  await library.verifyQueue(folder, savedSnapshot);
  const results = await queue.runQueue(savedSnapshot, { dataverse: h.dataverse, zip,
    checkAccount: async () => {}, runItem: async (_snapshot, item) => h.dataverse.importSolutionFromFile('https://target.crm.dynamics.com', item.artifact) });
  assert.equal(results.ok, true, results.error);
  assert.deepEqual(results.results.map(item => item.version), ['1.0.0', '1.0.1.0']);
  assert.deepEqual(h.submitted, ['Sample', 'Sample']);
  const retry = prepareHistoryRetry({ id: 'original', kind: 'queue', solutions: [a, b], package: recipe,
    account: 'user@example.invalid', targetUrl: 'https://target.crm.dynamics.com' },
  { homeAccountId: 'user', username: 'user@example.invalid' }, zip, [b.artifact, a.artifact]);
  assert.deepEqual(retry.items.map(item => item.artifact), [a.artifact, b.artifact]);
  const second = await queue.runQueue(retry, { dataverse: h.dataverse, zip, checkAccount: async () => {},
    runItem: async (_snapshot, item) => h.dataverse.importSolutionFromFile(retry.targetUrl, item.artifact) });
  assert.equal(second.alreadyInstalled, 2);
});
test('package save and queue preflight both block conflicting builds', async t => {
  const h = importHarness(t); const a = file(h, '1.0.0'), b = file(h, '1.0.0.0', true, 'different');
  await assert.rejects(library.save(h.folder, { mode: 'file', name: 'Conflicting', items: [a, b] }), /same numeric version/);
  await assert.rejects(queue.prepareQueue({ mode: 'file', targetUrl: 'https://target.crm.dynamics.com', items: [a, b] },
    { dataverse: h.dataverse, zip, checkAccount: async () => {} }), /same numeric version/);
});
test('content fingerprint includes payload bytes and ignores ZIP metadata, not other version fields', () => {
  const a = new AdmZip(solutionBytes('Sample', '1.0.0'));
  const b = new AdmZip(solutionBytes('Sample', '1.0.1'));
  assert.equal(zip.inspect(a.toBuffer()).contentFingerprint, zip.inspect(b.toBuffer()).contentFingerprint);
  b.addFile('payload.bin', Buffer.from([0, 1, 255]));
  assert.notEqual(zip.inspect(a.toBuffer()).contentFingerprint, zip.inspect(b.toBuffer()).contentFingerprint);
  a.addFile('solution.xml', Buffer.from('<SolutionManifest><UniqueName>Sample</UniqueName><Version>1.0.0</Version><Publisher><UniqueName>abhi</UniqueName><Version>1.0.0</Version></Publisher></SolutionManifest>'));
  b.addFile('solution.xml', Buffer.from('<SolutionManifest><UniqueName>Sample</UniqueName><Version>1.0.1</Version><Publisher><UniqueName>abhi</UniqueName><Version>1.0.1</Version></Publisher></SolutionManifest>'));
  assert.equal(zip.inspect(a.toBuffer()).publisherUniqueName, 'abhi');
  assert.notEqual(zip.inspect(a.toBuffer()).contentFingerprint, zip.inspect(b.toBuffer()).contentFingerprint);
});

test('publisher conflict remains visible when intermediate ZIP metadata is absent', t => {
  const h = importHarness(t);
  const a = file(h, '1.0.0'), b = file(h, '1.0.1'), c = file(h, '1.0.2');
  a.analysis.inspection.publisherUniqueName = 'Original';
  c.analysis.inspection.publisherUniqueName = 'Other';
  assert.throws(() => requireVersionPlan([a, b, c], 'file'), /publisher changed/);
});

test('package save checks real publisher metadata before writing a definition', async t => {
  const h = importHarness(t);
  const a = file(h, '1.0.0'), b = file(h, '1.0.1');
  for (const [item, publisher] of [[a, 'Original'], [b, 'Other']]) {
    const archive = new AdmZip(item.artifact);
    archive.addFile('solution.xml', Buffer.from(`<SolutionManifest><UniqueName>Sample</UniqueName><Version>${item.version}</Version><Managed>1</Managed><Publisher><UniqueName>${publisher}</UniqueName></Publisher></SolutionManifest>`));
    fs.writeFileSync(item.artifact, archive.toBuffer());
    item.sha256 = crypto.createHash('sha256').update(fs.readFileSync(item.artifact)).digest('hex');
    delete item.analysis;
  }
  await assert.rejects(library.save(h.folder, { mode: 'file', name: 'Publisher conflict', items: [a, b] }), /publisher changed/);
  assert.equal(fs.readdirSync(h.folder).some(name => name.endsWith('.package.json')), false);
});
