'use strict';
// v1.0.0 — supported MSAL INetworkModule adapter, including device-code polling.
function createGuardedMsalNetwork(assertAccess, fetchImpl = (...args) => fetch(...args)) {
  async function request(method, url, options = {}, timeout = 30000) {
    const destination = new URL(url);
    if (destination.protocol !== 'https:' || destination.username || destination.password) throw new Error('Microsoft returned an unsupported sign-in address.');
    await assertAccess({ fresh: true });
    const response = await fetchImpl(destination.href, { method, redirect: 'error',
      headers: { ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...options.headers },
      body: method === 'POST' ? options.body : undefined,
      signal: AbortSignal.timeout(Number.isFinite(timeout) && timeout > 0 ? timeout : 30000) });
    const body = await response.text();
    let parsed;
    try { parsed = body ? JSON.parse(body) : {}; }
    catch {
      parsed = { error: response.status >= 500 ? 'server_error' : response.status >= 400 ? 'client_error' : 'unknown_error',
        error_description: `Microsoft returned an unreadable response (HTTP ${response.status}).` };
    }
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: parsed };
  }
  return {
    sendGetRequestAsync: (url, options, timeout) => request('GET', url, options, timeout),
    sendPostRequestAsync: (url, options) => request('POST', url, options)
  };
}

module.exports = { createGuardedMsalNetwork };
