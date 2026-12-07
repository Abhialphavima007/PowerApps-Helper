'use strict';
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
function hash(bytes, algorithm = 'sha256') { return crypto.createHash(algorithm).update(bytes).digest('hex'); }
function blob(bytes) { return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'); }
function inspect(file) {
  if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 32 * 1024 * 1024) throw new Error('Repository archiving requires an unlinked ZIP up to 32 MB.');
  const bytes = fs.readFileSync(file);
  const entries = new AdmZip(bytes).getEntries();
  if (entries.length > 100000) throw new Error('The archive package contains too many entries.');
  let expanded = 0;
  for (const entry of entries) {
    expanded += entry.header.size;
    if (expanded > 1024 * 1024 * 1024 || entry.header.size > 512 * 1024 * 1024 ||
        entry.header.size > 1024 * 1024 && entry.header.size / Math.max(1, entry.header.compressedSize) > 1000) throw new Error('The archive package exceeds safe expanded-size or compression limits.');
  }
  const manifests = entries.filter(e => e.entryName.toLowerCase() === 'solution.xml');
  if (manifests.length !== 1 || manifests[0].header.size > 8 * 1024 * 1024) throw new Error('The archive ZIP must contain one solution.xml manifest.');
  const xml = manifests[0].getData().toString('utf8');
  const manifest = xml.match(/<SolutionManifest\b[^>]*>([\s\S]*?)<\/SolutionManifest>/i)?.[1];
  const tag = (text, name) => text?.match(new RegExp('<' + name + '\\b[^>]*>([^<]*)<\\/' + name + '>', 'i'))?.[1]?.trim();
  const uniqueName = tag(manifest, 'UniqueName'), version = tag(manifest, 'Version'), managed = tag(manifest, 'Managed');
  const publisher = tag(manifest?.match(/<Publisher\b[^>]*>([\s\S]*?)<\/Publisher>/i)?.[1], 'UniqueName');
  if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(uniqueName || '') || !/^\d+\.\d+\.\d+\.\d+$/.test(version || '') || version.length > 43 || !['0', '1'].includes(managed) || !publisher) throw new Error('The package solution identity, version, publisher or managed flag could not be verified.');
  return { uniqueName, version, managed: managed === '1', publisher, sha256: hash(bytes), blobId: blob(bytes), size: bytes.length };
}
try {
  if (workerData.action === 'inspect') parentPort.postMessage({ ok: true, result: inspect(workerData.file) });
  else {
    const changes = [], blobs = {};
    for (const file of workerData.files) {
      if (file.local && (fs.lstatSync(file.local).isSymbolicLink() || fs.statSync(file.local).size > 32 * 1024 * 1024)) throw new Error('An archive file exceeds the package limit or is a linked file.');
      const bytes = file.local ? fs.readFileSync(file.local) : Buffer.from(file.content, 'utf8');
      if (file.sha256 && hash(bytes) !== file.sha256) throw new Error('An archived package changed on disk. Repository synchronization was stopped.');
      blobs[file.path] = blob(bytes);
      changes.push({ changeType: 'add', item: { path: '/' + file.path }, newContent: { content: bytes.toString('base64'), contentType: 'base64encoded' } });
    }
    const body = JSON.stringify({ refUpdates: [{ name: workerData.branch, oldObjectId: workerData.head }], commits: [{ comment: workerData.comment, changes }] });
    if (Buffer.byteLength(body) > 96 * 1024 * 1024) throw new Error('The archive upload exceeds the current 96 MB request limit.');
    parentPort.postMessage({ ok: true, result: { body, blobs } });
  }
} catch (error) { parentPort.postMessage({ ok: false, error: error.message }); }
