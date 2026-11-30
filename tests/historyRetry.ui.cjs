// Isolated History UI with synthetic IPC, temporary storage and no live imports.
// Run: npx --no-install electron tests/historyRetry.ui.cjs
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');
const tempRoot = path.resolve(os.tmpdir());
const folder = fs.mkdtempSync(path.join(tempRoot, 'helper-history-ui-'));
app.disableHardwareAcceleration();
app.setPath('userData', folder);
let win, releaseRetry, exitCode = 0;
let picker = { canceled: true };
const calls = [], errors = [];
const base = { id: 'original', kind: 'queue', status: 'failed', queueCount: 3,
  createdAt: '2026-11-30T01:00:00Z', sourceEnv: 'Package files', targetEnv: 'Original target',
  targetUrl: 'https://target.crm.dynamics.com', account: 'person@example.invalid',
  completed: 1, failed: 1, skipped: 1, solutions: ['A', 'B', 'C'].map((solution, i) => ({
    solution, solutionUniqueName: solution, version: '1.0.0.0', exportManaged: true,
    status: ['success', 'failed', 'skipped'][i], queueIndex: i, queueCount: 3 })) };
const retried = { ...base, id: 'queue_retry', status: 'success', completed: 3, failed: 0, skipped: 0,
  solutions: base.solutions.map((s, i) => ({ ...s, status: 'success', skipped: i === 0,
    installedVersion: '1.0.0.0', message: i === 0 ? 'A already installed; skipped.' : '' })) };
const evaluate = source => win.webContents.executeJavaScript(source);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(source) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { if (await evaluate(source)) return; await pause(25); }
  throw new Error('History UI condition timed out: ' + source);
}
const button = label => `Array.from(document.querySelectorAll('button')).find(b => b.textContent === ${JSON.stringify(label)})`;
async function click(label) { await evaluate(`${button(label)}.click()`); }
async function open() { await waitFor(`!!document.querySelector('.history-row-actions button')`); await click('View'); await waitFor(`!!document.querySelector('dialog[open]')`); }

app.whenReady().then(async () => {
  try {
    global.fetch = async () => { throw new Error('Live network is forbidden in this UI check.'); };
    ipcMain.handle('history-ui:query', () => ({ items: [base], total: 1, page: 1, totalPages: 1,
      summary: { total: 1, failed: 1, success: 0 }, sourceOptions: [], targetOptions: [] }));
    ipcMain.handle('history-ui:get', (_event, id) => id === retried.id ? retried : base);
    ipcMain.handle('history-ui:pick', () => picker);
    ipcMain.handle('history-ui:retry', (_event, id, requestId, artifacts) => {
      calls.push({ id, requestId, artifacts });
      return new Promise(resolve => { releaseRetry = resolve; });
    });
    const preload = path.join(folder, 'preload.cjs');
    fs.writeFileSync(preload, `const { contextBridge, ipcRenderer } = require('electron');
      const listen = (channel, cb) => { const handler = (_e, data) => cb(data);
        ipcRenderer.on(channel, handler); return () => ipcRenderer.removeListener(channel, handler); };
      contextBridge.exposeInMainWorld('api', {
        history: { query: () => ipcRenderer.invoke('history-ui:query'), get: id => ipcRenderer.invoke('history-ui:get', id),
          retry: (...args) => ipcRenderer.invoke('history-ui:retry', ...args) },
        deploy: { pickZip: () => ipcRenderer.invoke('history-ui:pick'),
          onQueueProgress: cb => listen('deploy:queueProgress', cb), onProgress: cb => listen('deploy:progress', cb) },
        test: { listeners: () => [ipcRenderer.listenerCount('deploy:queueProgress'), ipcRenderer.listenerCount('deploy:progress')] }
      });`);
    await esbuild.build({ stdin: { contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
      import HistoryView from '../src/views/HistoryView.jsx';
      let root; window.mountHistory = () => { root = createRoot(document.getElementById('root')); root.render(<HistoryView />); };
      window.unmountHistory = () => root.unmount(); window.mountHistory();`, loader: 'jsx', resolveDir: __dirname },
      bundle: true, outfile: path.join(folder, 'ui.js'), define: { 'process.env.NODE_ENV': '"production"' } });
    fs.writeFileSync(path.join(folder, 'index.html'), '<div id="root"></div><script src="ui.js"></script>');
    win = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true,
      nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
    await win.loadFile(path.join(folder, 'index.html'));
    await open();
    assert.ok(await evaluate(`document.querySelector('dialog').textContent.includes('Original target')`));
    await evaluate(`document.querySelectorAll('.history-queue-solution button')[1].click()`);
    await waitFor(`document.querySelector('#history-detail-title').textContent.startsWith('B')`);
    await click('Retry import to this environment');
    await waitFor(`${button('Retry import to this environment')}.disabled`);
    assert.equal(calls.length, 1); assert.equal(calls[0].id, 'original');
    await click('Retry import to this environment'); assert.equal(calls.length, 1);
    assert.equal(await evaluate(`${button('Close')}.disabled`), true);
    await evaluate(`document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true }))`);
    assert.equal(await evaluate(`document.querySelector('dialog').open`), true);
    win.webContents.send('deploy:queueProgress', { requestId: 'old-request', index: 9, message: 'Stale progress' });
    await pause(50);
    assert.equal(await evaluate(`document.body.textContent.includes('Stale progress')`), false);
    win.webContents.send('deploy:queueProgress', { requestId: calls[0].requestId, index: 1, message: 'Retrying B' });
    await waitFor(`document.querySelector('dialog').textContent.includes('Solution 2: Retrying B')`);
    win.webContents.send('deploy:progress', { stage: 'import', message: 'Waiting for Microsoft installation' });
    await waitFor(`document.querySelector('dialog').textContent.includes('Waiting for Microsoft installation')`);
    releaseRetry({ ok: true, queueId: 'retry', alreadyInstalled: 1 });
    await waitFor(`!!document.querySelector('.history-queue-solutions') && !${button('Close')}.disabled`);
    assert.ok(await evaluate(`document.querySelector('dialog').textContent.includes('1 solution(s) already installed and skipped')`));
    assert.ok(await evaluate(`document.querySelector('dialog').textContent.includes('Already installed · skipped')`));
    assert.deepEqual(await evaluate('window.api.test.listeners()'), [0, 0]);
    console.log('PASS original route, duplicate-click lock, close/cancel lock, progress, installed skips and new queue selection');

    await click('Close'); await open();
    await click('Retry with selected ZIPs');
    await waitFor(`!${button('Retry with selected ZIPs')}.disabled`);
    assert.equal(calls.length, 1); assert.deepEqual(await evaluate('window.api.test.listeners()'), [0, 0]);
    picker = { canceled: false, paths: ['original-A.zip', 'original-B.zip', 'original-C.zip'] };
    await click('Retry with selected ZIPs'); await waitFor(`${button('Close')}.disabled`);
    assert.deepEqual(calls[1].artifacts, picker.paths);
    releaseRetry({ ok: false, error: 'Original ZIP changed' });
    await waitFor(`document.querySelector('[role="alert"]')?.textContent.includes('Original ZIP changed')`);
    assert.equal(await evaluate(`${button('Close')}.disabled`), false);
    assert.deepEqual(await evaluate('window.api.test.listeners()'), [0, 0]);
    console.log('PASS picker cancellation, original ZIP reselection and visible retry errors');

    await click('Retry import to this environment'); await waitFor(`${button('Close')}.disabled`);
    assert.deepEqual(await evaluate('window.api.test.listeners()'), [1, 1]);
    await evaluate('window.unmountHistory()');
    assert.deepEqual(await evaluate('window.api.test.listeners()'), [0, 0]);
    releaseRetry({ ok: true, queueId: 'retry' }); await pause(50);
    assert.equal(await evaluate('document.querySelector("dialog")'), null);
    assert.deepEqual(errors, []);
    console.log('PASS unmount cleanup and late completion without renderer errors');
  } catch (error) { console.error(error); exitCode = 1; }
  finally {
    win?.destroy();
    const resolved = path.resolve(folder);
    if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('helper-history-ui-')) throw new Error('Unexpected cleanup path');
    await fs.promises.rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    app.exit(exitCode);
  }
});
