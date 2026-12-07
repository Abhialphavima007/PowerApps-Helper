'use strict';
// Microsoft sign-in WITHOUT an app registration, with multi-account support.
//
// Two Microsoft first-party PUBLIC clients are used, because Microsoft only lets
// specific first-party clients call specific first-party APIs:
//   • Dataverse / Global Discovery  -> Azure CLI client (04b07795-…)
//   • Microsoft Graph (OneDrive)     -> Microsoft Graph CLI client (14d82eec-…)
// The Azure CLI client is NOT preauthorized for Graph (AADSTS65002), so OneDrive
// uses the Graph CLI client, which is designed to call Graph.
//
// Cancellable browser (loopback + PKCE) and device-code sign-in share the same
// clients and token caches. Tenant consent applies to both methods.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { randomUUID } = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { shell, safeStorage } = require('electron');
const { PublicClientApplication, CryptoProvider } = require('@azure/msal-node');
const { createGuardedMsalNetwork } = require('./guardedMsalNetwork');

const DV_CLIENT_ID = process.env.AZURE_CLIENT_ID || '04b07795-8ddb-461a-bbee-02f9e1bf7b46'; // Azure CLI
const GRAPH_CLIENT_ID = process.env.AZURE_GRAPH_CLIENT_ID || '14d82eec-204b-4c2f-b7e8-296a70dab67e'; // Graph CLI
// Compatibility default: the documented Dataverse CLI/local-proxy client requires
// tenant admin consent. Microsoft's direct /api/mcp setup uses a custom public
// client with Dynamics CRM mcp.tools permission; configure its approved ID here.
const MCP_CLIENT_ID = process.env.DATAVERSE_MCP_CLIENT_ID || '0c412cc3-0dd6-449b-987f-05b053db9457';
const AUTHORITY = process.env.AZURE_AUTHORITY || 'https://login.microsoftonline.com/common';

const GLOBAL_DISCO = 'https://globaldisco.crm.dynamics.com';
const GRAPH = 'https://graph.microsoft.com';

let dvPca; // Dataverse client
let graphPca; // Graph client
let teamsPca; // Same Graph public client; Teams uses a separate encrypted-only cache.
let mcpPca; // Environment-hosted Dataverse MCP client
let cryptoProvider;
let dvCacheFile;
let graphCacheFile;
let teamsCacheFile;
let mcpCacheFile;
let activeFile;
let activeHomeAccountId = null;
let signInMethods = {};
let reportProgress = () => {};
let inflight = null;
let clientAccess = null;
const accessContext = new AsyncLocalStorage();
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

async function assertAccess(expectedAccountId, options = {}) {
  if (!clientAccess) return;
  const context = accessContext.getStore();
  const controller = context?.controller || (options.signIn ? inflight : null);
  const assertCurrent = () => {
    if (controller && (inflight !== controller || Date.now() >= controller.deadline)) {
      const error = new Error('Sign-in cancelled or timed out.');
      error.code = 'CLIENT_ACCESS_BLOCKED';
      throw error;
    }
  };
  assertCurrent();
  const profileId = context?.profileId || controller?.profileId;
  if (profileId) {
    const verified = await clientAccess.assertProfile(profileId, options);
    assertCurrent();
    return verified;
  }
  expectedAccountId ||= context?.accountId || controller?.accountId;
  const account = await getActiveAccount();
  if (!account || (expectedAccountId && account.homeAccountId !== expectedAccountId)) {
    const error = new Error('Select the client account before connecting.');
    error.code = 'CLIENT_ACCESS_BLOCKED';
    throw error;
  }
  const verified = await clientAccess.assertAccount(account, options);
  assertCurrent();
  if ((await getActiveAccount())?.homeAccountId !== account.homeAccountId) {
    const error = new Error('The active client account changed. Select it again before connecting.');
    error.code = 'CLIENT_ACCESS_BLOCKED';
    throw error;
  }
  return verified;
}

function acquireForAccount(pca, account, request) {
  return accessContext.run({ ...accessContext.getStore(), accountId: account.homeAccountId },
    () => pca.acquireTokenSilent(request));
}

function createPublicClient(clientId, plugin) {
  return new PublicClientApplication({ auth: { clientId, authority: AUTHORITY }, cache: { cachePlugin: plugin },
    ...(clientAccess ? { system: { networkClient: createGuardedMsalNetwork(options => assertAccess(undefined, options)) } } : {}) });
}

// ---------- encrypted cache helpers ----------
function encrypt(str) {
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(str);
  } catch {}
  return Buffer.from('PLAIN:' + str, 'utf8');
}
function decrypt(buf) {
  try {
    if (buf.slice(0, 6).toString('utf8') === 'PLAIN:') return buf.slice(6).toString('utf8');
    if (safeStorage && safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(buf);
  } catch {}
  return buf.toString('utf8');
}
function cachePlugin(file) {
  return {
    beforeCacheAccess: async (ctx) => {
      try { if (fs.existsSync(file)) ctx.tokenCache.deserialize(decrypt(fs.readFileSync(file))); } catch {}
    },
    afterCacheAccess: async (ctx) => {
      if (ctx.cacheHasChanged) { try { fs.writeFileSync(file, encrypt(ctx.tokenCache.serialize())); } catch {} }
    }
  };
}

function assertTeamsEncryption() {
  if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
    throw new Error('Teams requires secure OS credential storage. Unlock your keychain and reconnect Teams.');
  }
}
function teamsCachePlugin(file) {
  return {
    beforeCacheAccess: async ctx => {
      assertTeamsEncryption();
      if (fs.existsSync(file)) ctx.tokenCache.deserialize(safeStorage.decryptString(fs.readFileSync(file)));
    },
    afterCacheAccess: async ctx => {
      if (!ctx.cacheHasChanged) return;
      assertTeamsEncryption();
      fs.writeFileSync(file, safeStorage.encryptString(ctx.tokenCache.serialize()), { mode: 0o600 });
    }
  };
}

function init(userDataPath, onProgress = () => {}, access = null) {
  clientAccess = access;
  const dir = path.join(userDataPath, 'powerapps-helper');
  fs.mkdirSync(dir, { recursive: true });
  dvCacheFile = path.join(dir, 'msal-cache.bin');
  graphCacheFile = path.join(dir, 'graph-cache.bin');
  teamsCacheFile = path.join(dir, 'teams-cache.bin');
  mcpCacheFile = path.join(dir, 'mcp-cache.bin');
  activeFile = path.join(dir, 'active-account.json');
  reportProgress = onProgress;
  try {
    if (fs.existsSync(activeFile)) {
      const saved = JSON.parse(fs.readFileSync(activeFile, 'utf8'));
      activeHomeAccountId = saved.homeAccountId || null;
      signInMethods = Object.fromEntries(Object.entries(saved.signInMethods || {}).filter(([, method]) => method === 'browser' || method === 'deviceCode'));
    }
  } catch {}
  dvPca = createPublicClient(DV_CLIENT_ID, cachePlugin(dvCacheFile));
  graphPca = createPublicClient(GRAPH_CLIENT_ID, cachePlugin(graphCacheFile));
  teamsPca = createPublicClient(GRAPH_CLIENT_ID, teamsCachePlugin(teamsCacheFile));
  mcpPca = createPublicClient(MCP_CLIENT_ID, cachePlugin(mcpCacheFile));
  cryptoProvider = new CryptoProvider();
}

function persistActive() {
  try { fs.writeFileSync(activeFile, JSON.stringify({ homeAccountId: activeHomeAccountId, signInMethods })); } catch {}
}
function validateMethod(method) {
  if (method !== 'browser' && method !== 'deviceCode') throw new Error('Choose browser or device-code sign-in.');
  return method;
}
function activeSignInMethod() { return signInMethods[activeHomeAccountId] || 'browser'; }
function progress(controller, details) {
  if (inflight !== controller) return;
  try { reportProgress({ requestId: controller.requestId, method: controller.method, ...details }); } catch { /* The sign-in timeout still releases the flow if the window closes. */ }
}
function signInError(error) {
  const code = error?.errorCode;
  if (code === 'device_code_expired' || code === 'expired_token' || code === 'user_timeout_reached') {
    return new Error('Sign-in code expired or timed out. Please try again for a new code.');
  }
  if (code === 'authorization_declined' || code === 'access_denied') {
    return new Error('Microsoft sign-in was declined or blocked by your organization. Device code does not bypass tenant consent or access policies.');
  }
  if (code === 'consent_required' || /AADSTS65001|AADSTS90094|AADSTS90093/i.test(error?.message || '')) {
    return new Error('Your organization requires administrator approval for this Microsoft application. Device-code sign-in requires the same approval.');
  }
  return error;
}
function scopeFor(resourceUrl) {
  return [resourceUrl.replace(/\/+$/, '') + '/.default'];
}

const SUCCESS_HTML =
  '<html><body style="font-family:-apple-system,Segoe UI,sans-serif;background:#0f1420;color:#e6ecf7;display:flex;height:100vh;align-items:center;justify-content:center"><div style="text-align:center"><h2>✔ Signed in</h2><p>You can close this tab and return to PowerApps Helper.</p></div></body></html>';
const FAIL_HTML = (m) =>
  `<html><body style="font-family:-apple-system,Segoe UI,sans-serif;background:#0f1420;color:#e6ecf7;display:flex;height:100vh;align-items:center;justify-content:center"><div style="text-align:center"><h2>Sign-in problem</h2><p>${String(m).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])}</p><p>Return to PowerApps Helper and try again.</p></div></body></html>`;

function cancelSignIn() {
  if (inflight) {
    const c = inflight;
    progress(c, { stage: 'finished' });
    inflight = null;
    if (c.deviceRequest) c.deviceRequest.cancel = true;
    try { if (c.timeout) clearTimeout(c.timeout); } catch {}
    try { if (c.server) c.server.close(); } catch {}
    c.reject(new Error('Sign-in cancelled.'));
  }
  return { ok: true };
}

// Manual, cancellable loopback interactive sign-in for a given client (pca).
async function interactiveLogin(pca, scopes, loginHint, controller, cancelled) {
  const server = http.createServer();
  controller.server = server;
  const context = accessContext.getStore();
  try {
    const { verifier, challenge } = await Promise.race([cryptoProvider.generatePkceCodes(), cancelled]);
    await Promise.race([new Promise((res, rej) => {
      server.once('error', rej);
      server.listen(0, '127.0.0.1', res);
    }), cancelled]);
    if (inflight !== controller) throw new Error('Sign-in cancelled.');
    const port = server.address().port;
    const redirectUri = `http://localhost:${port}`;
    const authUrl = await Promise.race([pca.getAuthCodeUrl({
      scopes,
      redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      prompt: loginHint ? undefined : 'select_account',
      loginHint
    }), cancelled]);
    if (inflight !== controller) throw new Error('Sign-in cancelled.');
    const result = await Promise.race([new Promise((resolve, reject) => {
      server.on('request', async (req, res) => {
        try {
          if (inflight !== controller) throw new Error('Sign-in cancelled.');
          const u = new URL(req.url, redirectUri);
          if (u.pathname === '/favicon.ico') { res.statusCode = 204; return res.end(); }
          const err = u.searchParams.get('error');
          const code = u.searchParams.get('code');
          if (err) {
            res.end(FAIL_HTML(err));
            return reject(new Error(u.searchParams.get('error_description') || err));
          }
          if (!code) { res.end('Waiting for sign-in…'); return; }
          // Server callbacks retain the selected client's policy explicitly.
          const token = await accessContext.run(context, () => pca.acquireTokenByCode({ code, scopes, redirectUri, codeVerifier: verifier }));
          if (inflight !== controller) throw new Error('Sign-in cancelled.');
          res.end(SUCCESS_HTML);
          resolve(token);
        } catch (e) {
          if (!res.writableEnded) res.end(FAIL_HTML('Authentication could not be completed.'));
          reject(e);
        }
      });
      assertAccess(undefined, { fresh: true }).then(() => {
        if (inflight !== controller) throw new Error('Sign-in cancelled.');
        return shell.openExternal(authUrl);
      }).catch(reject);
    }), cancelled]);
    return result;
  } catch (error) {
    throw signInError(error);
  } finally {
    try { server.close(); } catch {}
  }
}

async function deviceCodeLogin(pca, scopes, loginHint, controller, cancelled) {
  const deadline = controller.deadline;
  controller.deviceRequest = {
    scopes,
    timeout: SIGN_IN_TIMEOUT_MS / 1000,
    cancel: false,
    deviceCodeCallback: (response) => {
      if (inflight !== controller) { controller.deviceRequest.cancel = true; return; }
      if (!response.userCode || !Number.isFinite(response.expiresIn) || response.expiresIn <= 0) {
        throw new Error('Microsoft did not return a valid sign-in code. Please try again.');
      }
      const uri = new URL(response.verificationUri);
      if (uri.protocol !== 'https:' || uri.username || uri.password ||
          !['microsoft.com', 'www.microsoft.com', 'login.microsoft.com', 'login.microsoftonline.com'].includes(uri.hostname)) {
        throw new Error('Microsoft returned an unsupported device-code verification address.');
      }
      // Send only the user-facing code. The device credential and tokens stay in main.
      progress(controller, {
        stage: 'code', userCode: response.userCode, verificationUri: uri.href,
        expiresAt: Math.min(deadline, Date.now() + response.expiresIn * 1000), loginHint
      });
    } 
  };
  try {
    const knownAccounts = new Set((await Promise.race([pca.getTokenCache().getAllAccounts(), cancelled])).map((account) => account.homeAccountId));
    if (inflight !== controller || controller.deviceRequest.cancel) throw new Error('Sign-in cancelled.');
    const result = await Promise.race([pca.acquireTokenByDeviceCode(controller.deviceRequest), cancelled]);
    if (inflight !== controller || controller.deviceRequest.cancel) throw new Error('Sign-in cancelled.');
    if (!result?.account || !result.accessToken) throw new Error('Microsoft did not complete sign-in. Please try again.');
    if (loginHint && result.account.username?.toLowerCase() !== loginHint.toLowerCase()) {
      if (!knownAccounts.has(result.account.homeAccountId)) await pca.getTokenCache().removeAccount(result.account);
      throw new Error('Sign-in used a different account. Retry with ' + loginHint + '.');
    }
    return result;
  } catch (error) {
    throw signInError(error);
  } finally {
    controller.deviceRequest.cancel = true;
  }
}

async function login(pca, scopes, loginHint, method = activeSignInMethod(), onResult = result => result) {
  validateMethod(method);
  cancelSignIn();
  const context = accessContext.getStore() || {};
  const accountId = context.profileId ? undefined : (await getActiveAccount())?.homeAccountId;
  const controller = { requestId: randomUUID(), method, profileId: context.profileId, accountId,
    deadline: Date.now() + SIGN_IN_TIMEOUT_MS };
  const cancelled = new Promise((_, reject) => { controller.reject = reject; });
  const assertCurrent = () => {
    if (inflight !== controller) throw new Error('Sign-in cancelled.');
  };
  inflight = controller;
  progress(controller, { stage: 'started', loginHint });
  controller.timeout = setTimeout(() => {
    if (controller.deviceRequest) controller.deviceRequest.cancel = true;
    controller.reject(new Error('Sign-in timed out. Please try again.'));
  }, SIGN_IN_TIMEOUT_MS);
  return accessContext.run({ ...context, accountId, controller }, async () => {
    try {
      await Promise.race([assertAccess(undefined, { fresh: true }), cancelled]);
      assertCurrent();
      const result = await (method === 'deviceCode'
        ? deviceCodeLogin(pca, scopes, loginHint, controller, cancelled)
        : interactiveLogin(pca, scopes, loginHint, controller, cancelled));
      assertCurrent();
      return await Promise.race([onResult(result, assertCurrent), cancelled]);
    } catch (error) {
      throw signInError(error);
    } finally {
      clearTimeout(controller.timeout);
      if (controller.deviceRequest) controller.deviceRequest.cancel = true;
      try { controller.server?.close(); } catch {}
      if (inflight === controller) {
        progress(controller, { stage: 'finished' });
        inflight = null;
      }
    }
  });
}

// ---------- accounts (Dataverse client is the source of truth) ----------
function mapAcct(a) {
  let profile = null;
  let clientAccessError = '';
  try { profile = clientAccess?.forAccount(a) || null; }
  catch (error) { clientAccessError = error.message; }
  return { username: a.username, name: a.name || a.username, tenantId: a.tenantId, homeAccountId: a.homeAccountId, active: a.homeAccountId === activeHomeAccountId, signInMethod: signInMethods[a.homeAccountId] || 'browser', clientAccess: profile, clientAccessError };
}
async function allAccounts() {
  return dvPca.getTokenCache().getAllAccounts();
}
async function listAccounts() {
  return (await allAccounts()).map(mapAcct);
}
async function getActiveAccount() {
  const a = await allAccounts();
  if (!a.length) return null;
  let acc = a.find((x) => x.homeAccountId === activeHomeAccountId) || a[0];
  if (activeHomeAccountId !== acc.homeAccountId) { activeHomeAccountId = acc.homeAccountId; persistActive(); }
  return acc;
}
async function addAccount({ method = 'browser', clientId } = {}) {
  validateMethod(method);
  return accessContext.run(clientId ? { profileId: clientId } : {}, async () => {
    if (clientAccess && !clientId) throw new Error('Choose or set up the client before connecting.');
    const knownAccounts = allAccounts().then(accounts => ({ accounts }), error => ({ error }));
    return login(dvPca, scopeFor(GLOBAL_DISCO), undefined, method, async (r, assertCurrent) => {
      const snapshot = await knownAccounts;
      if (snapshot.error) throw snapshot.error;
      const known = new Set(snapshot.accounts.map(account => account.homeAccountId));
      try {
        assertCurrent();
        if (clientAccess) await clientAccess.bindAccount(r.account, clientId, { beforeCommit: assertCurrent });
        assertCurrent();
        activeHomeAccountId = r.account.homeAccountId;
        signInMethods[activeHomeAccountId] = method;
        persistActive();
        return mapAcct(r.account);
      } catch (error) {
        if (!known.has(r.account.homeAccountId)) await dvPca.getTokenCache().removeAccount(r.account);
        throw error;
      }
    });
  });
}
async function setSignInMethod(method) {
  validateMethod(method);
  if (inflight) throw new Error('Finish or cancel sign-in before changing its method.');
  const account = await getActiveAccount();
  if (!account) throw new Error('Connect an account before changing its sign-in method.');
  signInMethods[account.homeAccountId] = method;
  persistActive();
  return { ok: true, account: mapAcct(account) };
}
async function setActive(homeAccountId) {
  const selected = (await allAccounts()).find(account => account.homeAccountId === homeAccountId);
  if (!selected) throw new Error('Choose a connected account.');
  if (clientAccess) await clientAccess.assertAccount(selected, { fresh: true });
  activeHomeAccountId = homeAccountId;
  persistActive();
  const a = await getActiveAccount();
  return { ok: true, account: a ? mapAcct(a) : null };
}
async function signOut(homeAccountId) {
  const removed = (await allAccounts()).filter((a) => !homeAccountId || a.homeAccountId === homeAccountId);
  for (const account of removed) delete signInMethods[account.homeAccountId];
  const cache = dvPca.getTokenCache();
  const accts = await cache.getAllAccounts();
  for (const a of accts) if (!homeAccountId || a.homeAccountId === homeAccountId) await cache.removeAccount(a);
  // Clear all local Teams tokens without requiring an unlocked keychain at sign-out.
  if (fs.existsSync(teamsCacheFile)) fs.unlinkSync(teamsCacheFile);
  teamsPca = createPublicClient(GRAPH_CLIENT_ID, teamsCachePlugin(teamsCacheFile));
  try {
    const mcpCache = mcpPca.getTokenCache();
    for (const mcpAccount of await mcpCache.getAllAccounts()) {
      if (removed.some((a) => a.username?.toLowerCase() === mcpAccount.username?.toLowerCase())) await mcpCache.removeAccount(mcpAccount);
    }
  } catch {}
  if (!homeAccountId || homeAccountId === activeHomeAccountId) {
    const rest = await cache.getAllAccounts();
    activeHomeAccountId = rest[0] ? rest[0].homeAccountId : null;
    persistActive();
  }
  if (!(await cache.getAllAccounts()).length) {
    try { if (fs.existsSync(dvCacheFile)) fs.unlinkSync(dvCacheFile); } catch {}
    // Also clear Graph tokens on full sign-out.
    try {
      const gc = graphPca.getTokenCache();
      for (const a of await gc.getAllAccounts()) await gc.removeAccount(a);
      if (fs.existsSync(graphCacheFile)) fs.unlinkSync(graphCacheFile);
    } catch {}
    try { if (fs.existsSync(mcpCacheFile)) fs.unlinkSync(mcpCacheFile); } catch {}
  }
  persistActive();
  return { ok: true };
}
async function status() {
  const active = await getActiveAccount();
  const accounts = await listAccounts();
  return { signedIn: !!active, account: active ? mapAcct(active) : null, accounts, clientId: DV_CLIENT_ID };
}

// ---------- Dataverse tokens ----------
async function getToken(resourceUrl) {
  await assertAccess();
  const scopes = scopeFor(resourceUrl);
  const account = await getActiveAccount();
  if (account) {
    try { return (await acquireForAccount(dvPca, account, { account, scopes })).accessToken; }
    catch (error) { if (error.code === 'CLIENT_ACCESS_BLOCKED') throw error; }
  }
  const knownAccounts = clientAccess ? await allAccounts() : [];
  const r = await login(dvPca, scopes, account ? account.username : undefined);
  if (clientAccess && account && (r.account?.homeAccountId !== account.homeAccountId || r.account?.tenantId !== account.tenantId)) {
    if (r.account && !knownAccounts.some(item => item.homeAccountId === r.account.homeAccountId && item.tenantId === r.account.tenantId)) {
      await dvPca.getTokenCache().removeAccount(r.account);
    }
    throw new Error('Microsoft sign-in used a different account or tenant. Retry with the active client account.');
  }
  activeHomeAccountId = r.account.homeAccountId;
  persistActive();
  return r.accessToken;
}

// Background deployment reporting must not prompt for sign-in or switch accounts.
async function getTokenSilent(resourceUrl, expectedAccountId) {
  await assertAccess(expectedAccountId);
  const account = await getActiveAccount();
  if (!account || (expectedAccountId && account.homeAccountId !== expectedAccountId)) {
    throw new Error('Sign in with the deployment account to report notifications.');
  }
  try {
    return (await acquireForAccount(dvPca, account, { account, scopes: scopeFor(resourceUrl) })).accessToken;
  } catch (error) {
    if (error.code === 'CLIENT_ACCESS_BLOCKED') throw error;
    throw new Error('Sign in to the setup environment, then retry pending notifications.');
  }
}

// Optional tenant metadata lookup must never start an interactive sign-in.
async function getTenantTokenSilent(expectedAccount) {
  const account = (await allAccounts()).find((item) =>
    item.homeAccountId === expectedAccount.homeAccountId && item.tenantId === expectedAccount.tenantId
  );
  if (!account || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(account.tenantId || '') ||
      (account.environment && account.environment !== 'login.microsoftonline.com')) return null;
  try {
    if (clientAccess) await clientAccess.assertAccount(account);
    const result = await acquireForAccount(dvPca, account, {
      account, scopes: scopeFor('https://management.azure.com'),
      authority: `https://login.microsoftonline.com/${account.tenantId}`
    });
    return result?.accessToken || null;
  } catch {
    return null;
  }
}

async function getMcpToken(resourceUrl) {
  await assertAccess();
  const active = await getActiveAccount();
  if (!active) throw new Error('Sign in to a Microsoft account before using the deployment agent.');
  const scopes = scopeFor(resourceUrl);
  const mcpCache = mcpPca.getTokenCache();
  const cachedAccounts = await mcpCache.getAllAccounts();
  const matches = cachedAccounts.filter(
    (item) => item.username?.toLowerCase() === active.username?.toLowerCase() &&
      (!clientAccess || (item.homeAccountId === active.homeAccountId && item.tenantId === active.tenantId))
  );
  for (const account of matches) {
    try { return (await acquireForAccount(mcpPca, account, { account, scopes })).accessToken; }
    catch (error) { if (error.code === 'CLIENT_ACCESS_BLOCKED') throw error; }
  }
  const result = await login(mcpPca, scopes, active.username);
  if (result.account?.username?.toLowerCase() !== active.username?.toLowerCase() ||
      (clientAccess && (result.account?.homeAccountId !== active.homeAccountId || result.account?.tenantId !== active.tenantId))) {
    // Remove only an account introduced by this rejected sign-in. Keep any
    // existing account and the desktop's active deployment identity intact.
    if (result.account && !cachedAccounts.some(account => account.homeAccountId === result.account.homeAccountId)) {
      await mcpCache.removeAccount(result.account);
    }
    throw new Error('The Dataverse MCP sign-in used a different account. Retry with the active PowerApps Helper account.');
  }
  return result.accessToken;
}

// ---------- Graph tokens (OneDrive) ----------
async function graphAccountMatchingActive() {
  const a = await graphPca.getTokenCache().getAllAccounts();
  if (!a.length) return null;
  const active = await getActiveAccount();
  if (active) {
    const m = a.find(x => x.homeAccountId === active.homeAccountId && x.tenantId === active.tenantId);
    if (m) return m;
  }
  return null;
}
async function getGraphToken(scopes) {
  await assertAccess();
  const acc = await graphAccountMatchingActive();
  if (acc) {
    try { return (await acquireForAccount(graphPca, acc, { account: acc, scopes })).accessToken; }
    catch (error) { if (error.code === 'CLIENT_ACCESS_BLOCKED') throw error; }
  }
  const active = await getActiveAccount();
  const knownAccounts = await graphPca.getTokenCache().getAllAccounts();
  const r = await login(graphPca, scopes, active ? active.username : undefined);
  if (active && (r.account?.homeAccountId !== active.homeAccountId || r.account?.tenantId !== active.tenantId)) {
    if (r.account && !knownAccounts.some(item => item.homeAccountId === r.account.homeAccountId)) await graphPca.getTokenCache().removeAccount(r.account);
    throw new Error('OneDrive sign-in used a different account or tenant. Retry with the active client account.');
  }
  return r.accessToken;
}

// Teams consent is explicit; background updates never prompt or use another tenant.
async function getTeamsGraphToken(scopes, expectedAccountId, interactive = false) {
  await assertAccess(expectedAccountId);
  assertTeamsEncryption();
  const active = await getActiveAccount();
  if (!active || active.homeAccountId !== expectedAccountId) {
    throw new Error('Use the deployment Microsoft account to connect Teams.');
  }
  const matches = (await teamsPca.getTokenCache().getAllAccounts()).filter(account =>
    account.homeAccountId === expectedAccountId && account.tenantId === active.tenantId &&
    account.username?.toLowerCase() === active.username?.toLowerCase());
  for (const account of matches) {
    let result;
    try { result = await acquireForAccount(teamsPca, account, { account, scopes }); }
    catch (error) { if (error.code === 'CLIENT_ACCESS_BLOCKED') throw error; continue; }
    if ((await getActiveAccount())?.homeAccountId !== expectedAccountId) throw new Error('The active Microsoft account changed. Reconnect Teams.');
    return result.accessToken;
  }
  if (!interactive) throw new Error('Connect Teams in Settings with the deployment account before sending updates.');
  const result = await login(teamsPca, scopes, active.username);
  const latest = await getActiveAccount();
  if (latest?.homeAccountId !== expectedAccountId || result.account?.homeAccountId !== expectedAccountId || result.account?.tenantId !== active.tenantId ||
      result.account?.username?.toLowerCase() !== active.username?.toLowerCase()) {
    throw new Error('Teams sign-in used a different account or tenant. Connect again with the deployment account.');
  }
  return result.accessToken;
}

module.exports = {
  init,
  cancelSignIn,
  addAccount,
  listAccounts,
  setActive,
  setSignInMethod,
  signOut,
  status,
  assertAccess,
  getToken,
  getTokenSilent,
  getTenantTokenSilent,
  getMcpToken,
  getGraphToken,
  getTeamsGraphToken,
  GLOBAL_DISCO,
  GRAPH
};
