// Synthetic Electron UI check. No credentials, cloud calls or real imports.
// Run: npx --no-install electron tests/deploymentVersionAccess.ui.cjs
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');
const { assessVersions } = require('../electron/services/solutionPlan');
const tempRoot = path.resolve(os.tmpdir());
const folder = fs.mkdtempSync(path.join(tempRoot, 'helper-version-access-ui-'));
app.disableHardwareAcceleration(); app.setPath('userData', folder);
const accounts = ['a', 'b'].map(id => ({ homeAccountId: id, name: `User ${id}`, username: `${id}@example.invalid` }));
const environments = id => [{ displayName: `Environment ${id}`, environmentUrl: `https://${id}.crm.dynamics.com`, accessStatus: 'verified' }];
const response = id => ({ ok: true, accountId: id, environments: environments(id), checkedAt: '2026-12-02T10:00:00Z', unavailableEnvironments: [] });
const inspection = (artifact, version, sha256, managed = true) => ({ ok: true, artifact, sha256,
  inspection: { uniqueName: 'Example', version, managed, publisherUniqueName: 'example', contentFingerprint: 'same-content', components: [], dependencies: [] } });
const files = { 'old.zip': inspection('old.zip', '1.0.0.0', 'a'.repeat(64)),
  'new.zip': inspection('new.zip', '2.0.0.0', 'b'.repeat(64)),
  'copy.zip': inspection('copy.zip', '1.0.0.0', 'a'.repeat(64)),
  'conflict.zip': inspection('conflict.zip', '1.0.0.0', 'c'.repeat(64)),
  'unmanaged.zip': inspection('unmanaged.zip', '3.0.0.0', 'd'.repeat(64), false) };
let win, exitCode = 0, active = 'a', picker, holdEnvs = false, releaseAdd;
const pendingEnvs = [], calls = [], errors = [];
const evaluate = source => win.webContents.executeJavaScript(source).catch(error => { throw new Error(`${error.message}\nExpression: ${source}`); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(source) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) { if (await evaluate(source)) return; await pause(25); }
  throw new Error('UI condition timed out: ' + source);
}
async function waitMain(condition) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) { if (condition()) return; await pause(25); }
  throw new Error('Synthetic IPC condition timed out');
}
const button = label => `Array.from(document.querySelectorAll('button')).find(b => b.textContent === ${JSON.stringify(label)} || b.getAttribute('aria-label') === ${JSON.stringify(label)})`;
async function click(label) { await evaluate(`${button(label)}.click()`); }
async function setValue(selector, value) {
  await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)});
    e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
}
async function choose(paths) {
  picker = { ok: true, paths }; await click('Choose ZIPs…');
  await waitFor(`!document.querySelector('fieldset').disabled`);
}
async function route(props) { await evaluate(`window.updateRoute(${JSON.stringify(props)})`); await pause(40); }

app.whenReady().then(async () => {
  try {
    global.fetch = async () => { throw new Error('Live network is forbidden.'); };
    ipcMain.handle('version-ui:call', (_event, method, args) => {
      calls.push({ method, args });
      switch (method) {
        case 'auth.status': return { signedIn: true, account: accounts.find(a => a.homeAccountId === active), accounts: accounts.map(a => ({ ...a, active: a.homeAccountId === active })) };
        case 'auth.setActive': active = args[0]; return { ok: true };
        case 'auth.add': return new Promise(resolve => { releaseAdd = resolve; });
        case 'ai.providers': return {};
        case 'env.list': return holdEnvs ? new Promise(resolve => pendingEnvs.push(resolve)) : response(active);
        case 'deploy.pickZip': return picker;
        case 'deploy.inspectFile': return files[args[0]];
        case 'deploy.assessVersions': return { ok: true, ...assessVersions(args[0]) };
        case 'deploy.prepareQueue': return { ok: true, items: args[0].items };
        case 'packages.list': return { ok: true, packages: [], warnings: [] };
        case 'packages.save': return { ok: true, id: 'synthetic-package', hash: 'saved', name: args[0].name, items: args[0].items };
        default: throw new Error('Unexpected UI operation: ' + method);
      }
    });
    const preload = path.join(folder, 'preload.cjs');
    fs.writeFileSync(preload, `const { contextBridge, ipcRenderer } = require('electron');
      const invoke = method => (...args) => ipcRenderer.invoke('version-ui:call', method, args);
      const listen = () => () => {};
      contextBridge.exposeInMainWorld('api', {
        auth: { status: invoke('auth.status'), setActive: invoke('auth.setActive'), add: invoke('auth.add'), onProgress: listen },
        ai: { providers: invoke('ai.providers') }, env: { list: invoke('env.list') }, notifications: { onDeployment: listen },
        deploy: { pickZip: invoke('deploy.pickZip'), inspectFile: invoke('deploy.inspectFile'), assessVersions: invoke('deploy.assessVersions'),
          prepareQueue: invoke('deploy.prepareQueue'), onProgress: listen, onQueueProgress: listen },
        packages: { list: invoke('packages.list'), save: invoke('packages.save') }
      });`);
    await esbuild.build({ stdin: { contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
      import App from '../src/App.jsx'; import DeployView from '../src/views/DeployView.jsx';
      let root = createRoot(document.getElementById('root'));
      let route = { account: { homeAccountId: 'a', username: 'a@example.invalid' }, envs: ${JSON.stringify(environments('a'))}, envLoading: false, providers: {}, refreshEnvs: () => {} };
      window.updateRoute = props => { route = { ...route, ...props }; root.render(<DeployView {...route} />); };
      window.mountApp = () => { root.unmount(); root = createRoot(document.getElementById('root')); root.render(<App />); };
      window.updateRoute({});`, loader: 'jsx', resolveDir: __dirname }, bundle: true,
      outfile: path.join(folder, 'ui.js'), define: { 'process.env.NODE_ENV': '"production"' } });
    fs.writeFileSync(path.join(folder, 'index.html'), '<div id="root"></div><script src="ui.js"></script>');
    win = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
    await win.loadFile(path.join(folder, 'index.html'));
    await waitFor(`!!${button('Deploy existing package (.zip)')}`);
    await click('Deploy existing package (.zip)'); await click('Multiple solutions');
    await choose(['old.zip', 'new.zip']);
    await waitFor(`document.querySelectorAll('.queue-item').length === 2 && document.body.textContent.includes('Versions are ascending')`);
    assert.ok(await evaluate(`document.body.textContent.includes('appears to be a version increment')`));
    await choose(['copy.zip']);
    await waitFor(`document.body.textContent.includes('identical ZIP copy was')`);
    assert.equal(await evaluate(`document.querySelectorAll('.queue-item').length`), 2);
    await choose(['conflict.zip']);
    await waitFor(`document.querySelector('.alert.err')?.textContent.includes('same numeric version')`);
    assert.equal(await evaluate(`document.querySelectorAll('.queue-item').length`), 2);
    await choose(['unmanaged.zip']);
    await waitFor(`document.querySelector('.alert.err')?.textContent.includes('managed and unmanaged ZIPs conflict')`);
    await evaluate(`document.querySelectorAll('button[aria-label="Move Example down"]')[0].click()`);
    await waitFor(`document.body.textContent.includes('Consider moving the older version first')`);
    await setValue('#package-name', 'Version sequence');
    await waitFor(`!${button('Save package')}.disabled`); await click('Save package');
    await waitMain(() => calls.some(c => c.method === 'packages.save'));
    const saved = calls.find(c => c.method === 'packages.save').args[0];
    assert.deepEqual(saved.items.map(i => i.version), ['2.0.0.0', '1.0.0.0']);
    await waitFor(`!document.querySelector('fieldset').disabled`);
    console.log('PASS different versions, identical-copy skip, content/type conflicts, order advice and saved versions');

    await setValue('select', environments('a')[0].environmentUrl);
    await waitFor(`!${button('Review queue →')}.disabled`);
    await click('Review queue →'); await waitFor(`!!document.querySelector('#queue-notes')`);
    await click('Continue to deploy →');
    await waitFor(`!!${button('Import queue to target')} && !${button('Import queue to target')}.disabled`);
    await route({ envLoading: true });
    assert.equal(await evaluate(`${button('Import queue to target')}.disabled`), true);
    assert.ok(await evaluate(`document.querySelector('[role="alert"]').textContent.includes('Checking environment access')`));
    await route({ envLoading: false, envs: [] });
    assert.equal(await evaluate(`${button('Import queue to target')}.disabled`), true);
    assert.ok(await evaluate(`document.querySelector('[role="alert"]').textContent.includes('no longer verified')`));
    await route({ envs: environments('a').map(e => ({ ...e, accessStatus: undefined })) });
    assert.equal(await evaluate(`${button('Import queue to target')}.disabled`), true);
    await route({ envs: environments('a') });
    await click('← Back'); await click('← Back'); await click('Single solution');
    picker = { ok: true, path: 'old.zip' }; await click('Choose…');
    await waitFor(`!${button('Analyze & continue →')}.disabled`); await click('Analyze & continue →');
    await click('Continue to deploy →');
    await waitFor(`!!${button('🚀 Import managed to target')}`);
    await route({ envs: [] });
    assert.equal(await evaluate(`${button('🚀 Import managed to target')}.disabled`), true);
    assert.ok(await evaluate(`document.querySelector('[role="alert"]').textContent.includes('no longer verified')`));
    console.log('PASS queue and single import gates for refreshing, revoked and unverified environments');

    await evaluate('window.mountApp()');
    await waitFor(`document.querySelectorAll('select option').length > 2`);
    await click('Accounts');
    await waitFor(`document.querySelector('.environment-card h3')?.textContent === 'Environment a'`);
    holdEnvs = true; await click('Refresh');
    await waitMain(() => pendingEnvs.length === 1);
    assert.equal(await evaluate(`document.querySelectorAll('.environment-card').length`), 0);
    await click('Use account'); await waitMain(() => pendingEnvs.length === 2);
    pendingEnvs[0](response('a')); await pause(50);
    assert.equal(await evaluate(`document.querySelectorAll('.environment-card').length`), 0);
    pendingEnvs[1](response('b'));
    await waitFor(`document.querySelector('.environment-card h3')?.textContent === 'Environment b'`);
    console.log('PASS clearing access during refresh and discarding the previous account response');

    await click('+ Add account'); await waitMain(() => !!releaseAdd);
    assert.equal(await evaluate(`document.querySelectorAll('.environment-card').length`), 0);
    assert.equal(await evaluate(`${button('Use account')}.disabled`), true);
    releaseAdd({ ok: false, error: 'Sign-in cancelled' });
    await waitMain(() => pendingEnvs.length === 3); pendingEnvs[2](response('b'));
    await waitFor(`document.querySelector('.environment-card h3')?.textContent === 'Environment b'`);
    await click('Refresh'); await waitMain(() => pendingEnvs.length === 4); pendingEnvs[3](response('a'));
    await waitFor(`document.body.textContent.includes('The account changed during verification')`);
    assert.equal(await evaluate(`document.querySelectorAll('.environment-card').length`), 0);
    await click('Refresh'); await waitMain(() => pendingEnvs.length === 5);
    pendingEnvs[4]({ ok: true, environments: environments('b') });
    await waitFor(`document.body.textContent.includes('Environment access verification is unavailable')`);
    assert.equal(await evaluate(`document.querySelectorAll('.environment-card').length`), 0);
    assert.equal(calls.some(c => /runQueue|importSolution|runAgent|exportSolution/.test(c.method)), false);
    assert.deepEqual(errors, []);
    console.log('PASS sign-in invalidation/cancellation recovery, mismatched-account and legacy-response rejection');
  } catch (error) { console.error(error); exitCode = 1; }
  finally {
    win?.destroy();
    const resolved = path.resolve(folder);
    if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('helper-version-access-ui-')) throw new Error('Unexpected cleanup path');
    await fs.promises.rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    app.exit(exitCode);
  }
});
