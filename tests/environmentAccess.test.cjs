'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { verifyEnvironments } = require('../electron/services/environmentAccess');
const candidate = name => ({ displayName: name, environmentUrl: `https://${name}.crm.dynamics.com` });

test('only current WhoAmI successes are selectable; denied, missing, session and network failures stay distinct', async () => {
  const candidates = ['available', 'denied', 'missing', 'session', 'network', 'gone'].map(candidate);
  const checked = await verifyEnvironments(candidates, async url => {
    const name = new URL(url).hostname.split('.')[0];
    if (name === 'available') return { UserId: 'synthetic-user' };
    throw Object.assign(new Error('Private server response must not cross IPC'), { status: { denied: 403, missing: 404, session: 401, gone: 410 }[name] });
  });
  assert.deepEqual(checked.environments.map(item => item.displayName), ['available']);
  assert.deepEqual(checked.unavailableEnvironments.map(item => item.accessStatus), ['denied', 'not_found', 'unverified', 'unverified', 'not_found']);
  assert.equal(JSON.stringify(checked).includes('Private server'), false);
  assert.ok(checked.checkedAt);
});
test('unsupported hosts/redirect shapes never receive a token; bounded checks exclude stalled or incomplete identity responses', async () => {
  let calls = 0;
  const invalid = ['http://bad.crm.dynamics.com', 'https://bad.example.invalid', 'https://user@bad.crm.dynamics.com',
    'https://bad.crm.dynamics.com/?token=secret', 'https://bad.crm.dynamics.com/path', 'https://bad.crm.dynamics.com:444'];
  const checked = await verifyEnvironments([...invalid.map(environmentUrl => ({ environmentUrl })), candidate('stalled'), candidate('empty')],
    async url => { calls++; return url.includes('stalled') ? new Promise(() => {}) : {}; }, { timeoutMs: 2 });
  assert.equal(calls, 2); assert.equal(checked.environments.length, 0); assert.equal(checked.unavailableEnvironments.length, 8);
  await assert.rejects(verifyEnvironments(null, () => {}));
  await assert.rejects(verifyEnvironments(Array(501), () => {}));
  assert.deepEqual((await verifyEnvironments([], () => {})).environments, []);
});
test('verification preserves discovery order and bounds concurrent checks', async () => {
  let active = 0, maximum = 0;
  const checked = await verifyEnvironments(Array.from({ length: 9 }, (_, index) => candidate(`env${index}`)), async () => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setImmediate(resolve)); active--;
    return { UserId: 'synthetic-user' };
  });
  assert.equal(maximum, 4); assert.equal(checked.environments[8].displayName, 'env8');
});

function discoveryHarness({ signedIn = true, switchDuringCheck = false, sessionError = false } = {}) {
  const file = path.resolve(__dirname, '../electron/services/dataverse.js');
  const nativeRequire = createRequire(file); const module = { exports: {} }; const accounts = [], requests = [];
  let checks = 0;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, exports: module.exports, Buffer, URL, AbortSignal, Date, setTimeout, clearTimeout,
    require(name) { return name === './auth' ? {
      GLOBAL_DISCO: 'https://globaldisco.crm.dynamics.com',
      status: async () => ({ account: signedIn ? { homeAccountId: switchDuringCheck && checks ? 'other-account' : 'active-account' } : null }),
      getToken: async () => { throw new Error('Interactive authentication is forbidden'); },
      getTokenSilent: async (_resource, account) => { accounts.push(account); if (sessionError) throw new Error('Session expired'); return 'synthetic-token'; }
    } : nativeRequire(name); },
    fetch: async (url, options) => {
      requests.push({ url, redirect: options.redirect });
      if (url.includes('/Instances')) return { ok: true, text: async () => JSON.stringify({ value: [
        { FriendlyName: 'Current', ApiUrl: 'https://current.crm.dynamics.com/' },
        { FriendlyName: 'Denied', ApiUrl: 'https://denied.crm.dynamics.com' }] }) };
      checks++;
      return url.includes('denied') ? { ok: false, status: 403, text: async () => '{"error":{"message":"private tenant data"}}' }
        : { ok: true, text: async () => '{"UserId":"synthetic-user"}' };
    }
  });
  return { service: module.exports, accounts, requests };
}
test('fresh discovery and per-org access are silently bound to one captured account', async () => {
  const h = discoveryHarness(); const result = await h.service.discoverEnvironments();
  assert.equal(result.ok, true); assert.equal(result.accountId, 'active-account');
  assert.deepEqual(h.accounts, ['active-account', 'active-account', 'active-account']);
  assert.equal(result.environments[0].displayName, 'Current'); assert.equal(result.unavailableEnvironments[0].accessStatus, 'denied');
  assert.ok(h.requests.every(item => item.redirect === 'error'));
  assert.equal(JSON.stringify(result).includes('private tenant data'), false);
});
test('account switching invalidates discovery; signed-out or expired sessions do not prompt', async () => {
  const changed = await discoveryHarness({ switchDuringCheck: true }).service.discoverEnvironments();
  assert.equal(changed.ok, false); assert.match(changed.error, /account changed/);
  await assert.rejects(discoveryHarness({ signedIn: false }).service.discoverEnvironments(), /Sign in/);
  await assert.rejects(discoveryHarness({ sessionError: true }).service.discoverEnvironments(), /no longer has a valid Microsoft session/);
});
