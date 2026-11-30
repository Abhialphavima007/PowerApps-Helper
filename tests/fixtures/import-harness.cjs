'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const zip = require('../../electron/services/solutionZip');

function solutionBytes(name = 'Sample', version = '1.0.0.0', managed = true) {
  const archive = new AdmZip();
  archive.addFile('solution.xml', Buffer.from(`<ImportExportXml><SolutionManifest><UniqueName>${name}</UniqueName><Version>${version}</Version><Managed>${managed ? 1 : 0}</Managed></SolutionManifest></ImportExportXml>`));
  return archive.toBuffer();
}
const response = (data, status = 200) => ({ ok: status < 400, status, statusText: 'Synthetic response', text: async () => JSON.stringify(data) });

// Real service code and real ZIPs; only authentication, HTTP and time are synthetic.
function importHarness(t, options = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-import-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  let time = 0;
  class TestDate extends Date { static now() { return time; } }
  const installed = new Map(options.installed || []);
  const requests = [], submitted = [], jobs = new Map();
  const accountCalls = [];
  const auth = {
    getToken: async () => 'synthetic-token',
    getTokenSilent: async (_url, account) => { accountCalls.push(account); if (options.authError) throw new Error('Synthetic session expired'); return 'synthetic-token'; }
  };
  const modules = new Map();
  const fetch = async (url, request) => {
    const call = { url, method: request.method, body: request.body && JSON.parse(request.body) };
    requests.push(call);
    const custom = await options.respond?.(call, { time, installed, submitted, jobs });
    if (custom) return custom;
    if (url.includes('/asyncoperations?')) return response({ value: [] });
    if (url.includes('/solutions?')) {
      const name = decodeURIComponent(url).match(/uniquename eq '([^']+)'/)[1];
      const entry = installed.get(name);
      return response({ value: entry ? [{ uniquename: name, ...entry }] : [] });
    }
    if (url.endsWith('/WhoAmI')) return response({ UserId: crypto.randomUUID() });
    if (url.endsWith('/ImportSolutionAsync')) {
      const inspection = zip.inspect(Buffer.from(call.body.CustomizationFile, 'base64'));
      submitted.push(inspection.uniqueName);
      const id = crypto.randomUUID();
      jobs.set(id, inspection);
      return response({ AsyncOperationId: id });
    }
    if (url.includes('/importjobs(')) return response({ progress: 100, data: '<ImportLog result="success"/>' });
    if (url.includes('/asyncoperations(')) {
      const id = url.match(/asyncoperations\(([^)]+)\)/)[1];
      const inspection = jobs.get(id);
      installed.set(inspection.uniqueName, { version: inspection.version, ismanaged: inspection.managed });
      return response({ statecode: 3, statuscode: 30 });
    }
    if (url.endsWith('/PublishAllXml')) return response({});
    throw new Error('Unexpected synthetic request: ' + url);
  };
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} }; modules.set(file, module);
    const nativeRequire = createRequire(file);
    const context = { module, exports: module.exports, __dirname: path.dirname(file), Buffer, URL, AbortSignal,
      Date: TestDate, fetch, setTimeout: (callback, ms) => { time += ms; queueMicrotask(callback); },
      require(name) {
        if (name === './auth') return auth;
        if (name === './installationWait') return load(path.join(path.dirname(file), 'installationWait.js'));
        return nativeRequire(name);
      }
    };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return module.exports;
  }
  const dataverse = load(path.resolve(__dirname, '../../electron/services/dataverse.js'));
  function file(name = 'Sample', version = '1.0.0.0', managed = true) {
    const artifact = path.join(folder, `${name}.zip`);
    const bytes = solutionBytes(name, version, managed);
    fs.writeFileSync(artifact, bytes);
    return { solution: name, solutionUniqueName: name, version, exportManaged: managed, artifact,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  }
  return { dataverse, folder, file, installed, submitted, requests, accountCalls, time: () => time };
}

module.exports = { importHarness, solutionBytes, response };
