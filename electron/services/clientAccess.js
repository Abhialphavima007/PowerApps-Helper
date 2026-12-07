'use strict';
// v1.0.1 — local client policies and observed locations for blocked-country checks.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomUUID } = require('crypto');
const countries = new Set(require('../../shared/countryCodes.json'));
const DEFAULT_CHECK_URL = 'https://ipwho.is/';

function accessError(message) {
  const error = new Error(message);
  error.code = 'CLIENT_ACCESS_BLOCKED';
  return error;
}

function text(value, max = 120) {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f]/.test(value)) throw accessError('Enter a valid client name or region.');
  return value.trim();
}

function createClientAccess({ fetchImpl = (...args) => fetch(...args), checkUrl = process.env.POWERAPPS_LOCATION_CHECK_URL || DEFAULT_CHECK_URL } = {}) {
  let file;
  let pending;
  let observed;
  let retryAfter = 0;

  function init(userDataPath) {
    const directory = path.join(userDataPath, 'powerapps-helper');
    fs.mkdirSync(directory, { recursive: true });
    file = path.join(directory, 'client-access.json');
    // Missing after initialization is an error, never an unrestricted fallback.
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ version: 1, profiles: [], accounts: [] }), { flag: 'wx' });
  }

  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.profiles) || !Array.isArray(data.accounts)) throw new Error();
      const ids = new Set();
      for (const profile of data.profiles) {
        if (!profile.id || ids.has(profile.id) || !text(profile.name) || typeof profile.required !== 'boolean' ||
            (profile.required ? !countries.has(profile.countryCode) : profile.countryCode !== '') ||
            typeof profile.preferredRegion !== 'string' || typeof profile.vpnPath !== 'string') throw new Error();
        ids.add(profile.id);
      }
      const accountIds = new Set();
      for (const account of data.accounts) {
        const key = `${account.homeAccountId}:${account.tenantId}`;
        if (!account.homeAccountId || !account.tenantId || !ids.has(account.profileId) || accountIds.has(key)) throw new Error();
        accountIds.add(key);
      }
      return data;
    } catch {
      throw accessError('Client access settings could not be read. Access is paused. Restore client-access.json from a trusted backup.');
    }
  }

  function write(data) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { flag: 'wx' });
      fs.renameSync(temporary, file);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }

  function profile(id, data = read()) {
    const found = data.profiles.find(item => item.id === id);
    if (!found) throw accessError('Choose or set up the client before connecting.');
    return found;
  }

  function forAccount(account, data = read()) {
    if (!account) return null;
    const binding = data.accounts.find(item => item.homeAccountId === account.homeAccountId && item.tenantId === account.tenantId);
    return binding ? profile(binding.profileId, data) : null;
  }

  function save(draft) {
    const data = read();
    if (draft?.id) {
      const existing = profile(draft.id, data);
      // Country and the first-time Yes/No decision are immutable on reconnect.
      if (draft.required !== existing.required || draft.countryCode !== existing.countryCode) throw accessError('This client’s saved country rule cannot be changed during connection.');
      existing.preferredRegion = text(draft.preferredRegion || '');
      write(data);
      return existing;
    }
    if (typeof draft?.required !== 'boolean') throw accessError('Choose Yes or No for the location requirement.');
    const name = text(draft.name || '');
    if (!name) throw accessError('Enter the client name.');
    if (data.profiles.some(item => item.name.toLowerCase() === name.toLowerCase())) throw accessError('This client already exists. Choose its saved profile.');
    if (draft.required && !countries.has(draft.countryCode)) throw accessError('Choose the required country.');
    const saved = { id: randomUUID(), name, required: draft.required, countryCode: draft.required ? draft.countryCode : '',
      preferredRegion: draft.required ? text(draft.preferredRegion || '') : '', vpnPath: '' };
    data.profiles.push(saved);
    write(data);
    return saved;
  }

  function setVpnPath(id, vpnPath) {
    const data = read();
    const saved = profile(id, data);
    saved.vpnPath = vpnPath;
    write(data);
    return saved;
  }

  function fingerprint() {
    return JSON.stringify(os.networkInterfaces());
  }

  async function locate(fresh = false) {
    const network = fingerprint();
    if (!fresh && observed?.network === network && Date.now() - observed.time < 5000) return observed.location;
    if (Date.now() < retryAfter) throw accessError('The location service is temporarily unavailable. Client access is paused; try again later.');
    if (pending?.network === network) return pending.promise;
    const operation = { network };
    operation.promise = (async () => {
      try {
        const url = new URL(checkUrl);
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
        const response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', cache: 'no-store',
          headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (response.status === 429) {
          const seconds = Number(response.headers?.get('retry-after'));
          retryAfter = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86400) : 60) * 1000;
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (data.success !== true || !countries.has(data.country_code) || fingerprint() !== network) throw new Error();
        const location = { countryCode: data.country_code,
          region: typeof data.region === 'string' ? data.region.slice(0, 120) : '',
          city: typeof data.city === 'string' ? data.city.slice(0, 120) : '', checkedAt: new Date().toISOString() };
        observed = { network, time: Date.now(), location };
        return location;
      } catch {
        observed = null;
        throw accessError('Could not verify the connection’s country. Client access is paused. Connect your VPN and check again.');
      }
    })();
    pending = operation;
    try { return await operation.promise; }
    finally { if (pending === operation) pending = null; }
  }

  async function assertProfile(id, { fresh = false } = {}) {
    const saved = profile(id);
    if (!saved.required) return { profile: saved, location: null };
    const location = await locate(fresh);
    if (location.countryCode !== saved.countryCode) {
      const error = accessError(`${saved.name} requires ${saved.countryCode}; this connection is in ${location.countryCode}. Connect to the required country in your VPN and check again.`);
      error.location = location;
      throw error;
    }
    return { profile: saved, location };
  }

  async function assertAccount(account, options) {
    const saved = forAccount(account);
    if (!saved) throw accessError('Set up client access for this account before connecting to Microsoft or its environments.');
    return assertProfile(saved.id, options);
  }

  async function bindAccount(account, id, { beforeCommit = () => {} } = {}) {
    if (!account?.homeAccountId || !account.tenantId) throw accessError('Microsoft did not return a valid client account.');
    const previous = forAccount(account);
    if (previous && previous.id !== id) throw accessError(`This account belongs to ${previous.name}. Choose that saved client to reconnect.`);
    await assertProfile(id, { fresh: true });
    // Re-read after the network wait so another saved profile is not overwritten.
    beforeCommit();
    const data = read();
    profile(id, data);
    const latest = forAccount(account, data);
    if (latest && latest.id !== id) throw accessError(`This account belongs to ${latest.name}. Choose that saved client to reconnect.`);
    if (!latest) {
      data.accounts.push({ homeAccountId: account.homeAccountId, tenantId: account.tenantId, profileId: id });
      write(data);
    }
    return profile(id);
  }

  function info() {
    const url = new URL(checkUrl);
    return { profiles: read().profiles, verificationService: url.hostname,
      defaultService: checkUrl === DEFAULT_CHECK_URL };
  }

  return { init, info, profile, forAccount, save, setVpnPath, assertProfile, assertAccount, bindAccount };
}

module.exports = { createClientAccess, accessError };
