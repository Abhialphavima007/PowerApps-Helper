'use strict';

// Read-only cloud diagnostic. Refresh tokens are confined to a disposable cache
// copy; the installed app's account and credential files are never changed.
// Run: npx --no-install electron scripts/check-account-environments.cjs
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const auth = require('../electron/services/auth');
const dataverse = require('../electron/services/dataverse');
const tempRoot = path.resolve(os.tmpdir());
const folder = fs.mkdtempSync(path.join(tempRoot, 'helper-access-check-'));
app.setPath('userData', folder);
// Windows Electron stores its OS-encrypted encryption key in Local State.
// Copy it before readiness so this disposable profile can read the copied
// cache. The original profile is never opened for writes or logged.
let profileCopyError;
try {
  if (!process.env.APPDATA) throw new Error('Profile unavailable');
  fs.copyFileSync(path.join(process.env.APPDATA, 'powerapps-helper', 'Local State'),
    path.join(folder, 'Local State'), fs.constants.COPYFILE_EXCL);
} catch (error) { profileCopyError = error; }

app.whenReady().then(async () => {
  let exitCode = 0, timer;
  let stage = 'secure session storage', category = 'unavailable';
  try {
    if (profileCopyError) { stage = 'copying the encrypted profile'; throw profileCopyError; }
    if (!process.env.APPDATA || !safeStorage.isEncryptionAvailable()) throw new Error('Secure session unavailable');
    const source = path.join(process.env.APPDATA, 'powerapps-helper', 'powerapps-helper');
    const copy = path.join(folder, 'powerapps-helper');
    fs.mkdirSync(copy);
    stage = 'copying the cached session';
    for (const filename of ['msal-cache.bin', 'active-account.json']) {
      fs.copyFileSync(path.join(source, filename), path.join(copy, filename), fs.constants.COPYFILE_EXCL);
    }
    stage = 'reading the copied secure session';
    category = 'cached_session_unreadable';
    const cacheBytes = fs.readFileSync(path.join(copy, 'msal-cache.bin'));
    const cacheText = cacheBytes.subarray(0, 6).toString('utf8') === 'PLAIN:'
      ? cacheBytes.subarray(6).toString('utf8') : safeStorage.decryptString(cacheBytes);
    const cache = JSON.parse(cacheText);
    category = 'empty_account_cache';
    if (!Object.keys(cache.Account || {}).length) throw new Error('No cached accounts');
    category = 'unavailable';
    auth.init(folder);
    // This diagnostic must never open a browser or prompt for new credentials.
    auth.getToken = async () => { throw new Error('Silent session required'); };
    const silentToken = auth.getTokenSilent;
    auth.getTokenSilent = async (...args) => {
      stage = args[0] === auth.GLOBAL_DISCO ? 'silent discovery sign-in' : 'silent environment sign-in';
      try { return await silentToken(...args); }
      catch (error) {
        const allowed = new Set(['interaction_required', 'invalid_grant', 'no_tokens_found', 'no_account_in_silent_request', 'token_refresh_required']);
        category = allowed.has(error.errorCode) ? error.errorCode : 'silent_session_unavailable';
        throw error;
      }
    };
    const readOnlyFetch = global.fetch;
    global.fetch = async (url, options) => {
      if (options.method !== 'GET') throw new Error('Diagnostic allows only read requests');
      stage = url.includes('/Instances') ? 'fresh environment discovery' : 'environment access verification';
      const response = await readOnlyFetch(url, options);
      if (!response.ok) category = `http_${response.status}`;
      return response;
    };
    stage = 'reading the active cached account';
    const status = await auth.status();
    if (!status.signedIn) throw new Error('No cached active session');
    const result = await Promise.race([dataverse.discoverEnvironments(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Access check timed out')), 90000);
    })]);
    if (!result.ok) throw new Error('Account changed during verification');
    const summarize = item => ({ name: item.displayName, url: item.environmentUrl, status: item.accessStatus, message: item.accessMessage });
    console.log(JSON.stringify({ account: status.account.username, checkedAt: result.checkedAt,
      verified: result.environments.map(summarize), excluded: result.unavailableEnvironments.map(summarize) }, null, 2));
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) category = error.code.toLowerCase();
    console.error(JSON.stringify({ ok: false, stage, category,
      message: 'Environment access could not be verified using the copied silent session. Reconnect in the app and refresh Accounts.' }));
    exitCode = 1;
  } finally {
    clearTimeout(timer);
    const resolved = path.resolve(folder);
    if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('helper-access-check-')) throw new Error('Unexpected cleanup path');
    await fs.promises.rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    app.exit(exitCode);
  }
});
