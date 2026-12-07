'use strict';
// Repository adapter v1.0.3. Credentials never leave the main process.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const credentials = require('./credentials');
let configFile;
const discoveryCache = new Map();
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function configurationError(message) { return Object.assign(new Error(message), { archivePermanent: true }); }
function atomic(file, data) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try { fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
function init(userData) {
  configFile = path.join(userData, 'powerapps-helper', 'azure-repositories.json');
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  if (!fs.existsSync(configFile)) atomic(configFile, { version: 1, connections: [], defaults: {} });
}
function read() {
  let data;
  try { data = JSON.parse(fs.readFileSync(configFile, 'utf8')); }
  catch { throw configurationError('Repository settings could not be read. Restore the settings file before continuing.'); }
  if (!data || data.version !== 1 || !Array.isArray(data.connections) || !data.defaults || typeof data.defaults !== 'object' || Array.isArray(data.defaults) ||
      data.connections.some(c => !c || !GUID.test(c.id || '') || typeof c.name !== 'string' || !c.name.trim()) || new Set(data.connections.map(c => c.id)).size !== data.connections.length) throw configurationError('Repository settings could not be read. Restore the settings file before continuing.');
  return data;
}
function organization(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw configurationError('Enter a valid Azure DevOps organization or project URL.'); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) {
    throw configurationError('Use an HTTPS Azure DevOps URL without credentials, a custom port, query parameters or a fragment.');
  }
  // A pasted project/repository path is not part of the organization API base.
  if (url.hostname === 'dev.azure.com') {
    const name = url.pathname.split('/').filter(Boolean)[0];
    if (name && /^[A-Za-z0-9_-]+$/.test(name)) return 'https://dev.azure.com/' + name;
  }
  if (/^[A-Za-z0-9_-]+\.visualstudio\.com$/.test(url.hostname)) return 'https://' + url.hostname;
  throw configurationError('Use https://dev.azure.com/your-organization or https://your-organization.visualstudio.com. A project path is optional.');
}
function connection(id) {
  const found = read().connections.find(c => c.id === id);
  if (!found) throw configurationError('Choose a saved Azure DevOps repository connection.');
  return { ...found, organization: organization(found.organization) };
}
function organizationEndpoint(value) {
  const root = organization(value);
  const legacyHost = new URL(root).hostname.match(/^([A-Za-z0-9_-]+)\.visualstudio\.com$/);
  return legacyHost ? 'https://dev.azure.com/' + legacyHost[1] : root;
}
async function request(c, suffix, { method = 'GET', body, allowMissing = false } = {}) {
  let token;
  try { token = credentials.get('azureRepos:' + c.id); }
  catch { throw configurationError('Repository credential storage could not be read. Restore local credential access before retrying.'); }
  if (!token) throw configurationError('The repository connection needs a credential. Update its token in Settings.');
  // Use the modern REST endpoint without changing saved URLs or captured archive destinations.
  const apiOrganization = organizationEndpoint(c.organization);
  const response = await fetch(apiOrganization + suffix, { method, redirect: 'error',
    headers: { Authorization: 'Basic ' + Buffer.from(':' + token).toString('base64'), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(method === 'POST' ? 180000 : 30000) });
  if (response.status === 404 && allowMissing) return { data: null, headers: response.headers };
  if (!response.ok) {
    const error = new Error(response.status === 401 || response.status === 403
      ? 'Repository access was denied. Check the connection credential, Code read/write scope and branch permissions.'
      : `Azure DevOps repository request failed (${response.status}). Retry the archive after checking repository access.`);
    error.status = response.status;
    const seconds = Number(response.headers.get('retry-after'));
    error.retryAfterMs = Number.isFinite(seconds) ? Math.min(3600000, Math.max(0, seconds * 1000)) : 0;
    throw error;
  }
  return { data: await response.json(), headers: response.headers };
}
async function pages(c, suffix) {
  const items = [];
  for (let page = 0, continuation = ''; page < 100; page++) {
    const { data, headers } = await request(c, suffix + '&$top=100' + (continuation ? '&continuationToken=' + encodeURIComponent(continuation) : ''));
    if (!Array.isArray(data.value)) throw new Error('Azure DevOps returned an invalid repository list.');
    items.push(...data.value);
    continuation = headers.get('x-ms-continuationtoken') || '';
    if (!continuation) return items;
  }
  throw new Error('Too many repository results. Choose a smaller organization.');
}
async function add(draft) {
  const c = { id: crypto.randomUUID(), name: String(draft.name || '').trim().slice(0, 100), organization: organization(draft.organization) };
  if (!c.name || !draft.token?.trim()) throw new Error('Enter a connection name and personal access token with Code read/write access.');
  credentials.save('azureRepos:' + c.id, draft.token);
  try {
    await pages(c, '/_apis/projects?api-version=7.1');
    const data = read(); data.connections.push(c); atomic(configFile, data); return c;
  } catch (error) { credentials.remove('azureRepos:' + c.id); throw error; }
}
function removeDefaults(data, id) {
  let count = 0;
  for (const key of Object.keys(data.defaults)) {
    if (data.defaults[key]?.connectionId === id) { delete data.defaults[key]; count++; }
  }
  return count;
}
async function update(id, draft, beforeOrganizationChange) {
  const previous = connection(id);
  const name = String(draft?.name || '').trim().slice(0, 100);
  const root = organization(draft?.organization);
  if (!name) throw new Error('Enter an organization label.');
  const changed = organizationEndpoint(root).toLowerCase() !== organizationEndpoint(previous.organization).toLowerCase();
  const token = typeof draft?.token === 'string' ? draft.token.trim() : '';
  if (changed && !token) throw new Error('Enter a new access token when changing to a different organization.');
  if (changed) await beforeOrganizationChange(id);
  // A different organization gets a new identity; captured destinations are never redirected.
  const next = { ...previous, name, id: changed ? crypto.randomUUID() : id, organization: changed ? root : previous.organization };
  const probe = token ? { ...next, id: changed ? next.id : crypto.randomUUID() } : null;
  let committed = false, warning = '', clearedDefaults = 0;
  try {
    if (probe) { credentials.save('azureRepos:' + probe.id, token); await pages(probe, '/_apis/projects?api-version=7.1'); }
    if (changed) await beforeOrganizationChange(id);
    const data = read();
    const index = data.connections.findIndex(c => c.id === id);
    if (index < 0 || organization(data.connections[index].organization) !== previous.organization) throw configurationError('The saved organization changed. Reload connections before editing it.');
    if (changed) clearedDefaults = removeDefaults(data, id);
    data.connections[index] = next;
    const previousToken = !changed && token ? credentials.get('azureRepos:' + id) : '';
    try {
      if (!changed && token) credentials.save('azureRepos:' + id, token);
      atomic(configFile, data);
    } catch (error) {
      if (!changed && token) {
        try { if (previousToken) credentials.save('azureRepos:' + id, previousToken); else credentials.remove('azureRepos:' + id); }
        catch { throw configurationError('The organization could not be saved and its token could not be restored. Restore local credential access and update its token.'); }
      }
      throw error;
    }
    committed = true; clearDiscovery(id); if (changed) clearDiscovery(next.id);
    if (changed) {
      try { credentials.remove('azureRepos:' + id); }
      catch { warning = 'Organization saved, but the old encrypted token could not be removed. Restore local credential access before removing unused credentials.'; }
    }
  } finally {
    if (probe && (!changed || !committed)) {
      try { credentials.remove('azureRepos:' + probe.id); }
      catch {
        if (!committed) throw configurationError('Organization changes were not saved and temporary token cleanup failed. Restore local credential access before retrying.');
        // A successful same-organization save remains authoritative if temporary cleanup fails.
        warning = 'Organization saved, but a temporary encrypted token could not be removed. Restore local credential access before removing unused credentials.';
      }
    }
  }
  return { connection: next, organizationChanged: changed, clearedDefaults, warning };
}
function remove(id) {
  connection(id);
  const previous = read(), data = { ...previous, connections: previous.connections.filter(c => c.id !== id), defaults: { ...previous.defaults } };
  const clearedDefaults = removeDefaults(data, id);
  const previousToken = credentials.get('azureRepos:' + id);
  atomic(configFile, data);
  try { credentials.remove('azureRepos:' + id); }
  catch (error) {
    try { atomic(configFile, previous); if (previousToken) credentials.save('azureRepos:' + id, previousToken); }
    catch { throw configurationError('Organization removal could not be completed or restored. Restore repository settings and local credential access before continuing.'); }
    throw configurationError('Organization was not deleted because its encrypted token could not be removed. Restore local credential access and retry.');
  }
  clearDiscovery(id);
  return { removedConnectionId: id, clearedDefaults };
}
function validateStoredDestination(draft) {
  if (!GUID.test(draft?.connectionId || '') || !GUID.test(draft.projectId || '') || !GUID.test(draft.repositoryId || '') ||
      typeof draft.branch !== 'string' || !draft.branch.startsWith('refs/heads/') || draft.branch.length > 240 ||
      draft.branch === 'refs/heads/' || draft.branch.split('/').some(part => part.startsWith('.')) ||
      /[\x00-\x20~^:?*\[\\]/.test(draft.branch) || /\.\.|@\{|\/\/|\/$|\.$|\.lock(?:\/|$)/.test(draft.branch)) throw configurationError('Choose a valid project, repository and branch.');
  return { ...draft, organization: organization(draft.organization) };
}
function validateDestination(draft) {
  const c = connection(draft?.connectionId);
  validateStoredDestination({ ...draft, organization: c.organization });
  return { connectionId: c.id, organization: c.organization, projectId: draft.projectId.toLowerCase(),
    repositoryId: draft.repositoryId.toLowerCase(), branch: draft.branch,
    projectName: String(draft.projectName || '').slice(0, 120), repositoryName: String(draft.repositoryName || '').slice(0, 120) };
}
function base(d) { return '/' + encodeURIComponent(d.projectId) + '/_apis/git/repositories/' + encodeURIComponent(d.repositoryId); }
async function cached(key, load) {
  const entry = discoveryCache.get(key);
  if (entry && entry.expires > Date.now()) return entry.value;
  const value = await load(); discoveryCache.set(key, { expires: Date.now() + 60000, value }); return value;
}
function clearDiscovery(id) { for (const key of discoveryCache.keys()) if (key.startsWith(id + ':')) discoveryCache.delete(key); }
async function projects(id) { return cached(id + ':projects', async () => (await pages(connection(id), '/_apis/projects?api-version=7.1')).map(p => ({ id: p.id, name: p.name }))); }
async function repositories(id, project) {
  if (!GUID.test(project || '')) throw new Error('Choose a project.');
  return cached(id + ':repos:' + project, async () => (await pages(connection(id), '/' + encodeURIComponent(project) + '/_apis/git/repositories?api-version=7.1')).map(r => ({ id: r.id, name: r.name, defaultBranch: r.defaultBranch || '' })));
}
async function branches(draft) {
  const d = validateDestination({ ...draft, branch: draft.branch || 'refs/heads/main' });
  return cached(d.connectionId + ':branches:' + d.repositoryId, async () => (await pages(connection(d.connectionId), base(d) + '/refs?filter=heads/&api-version=7.1')).map(b => ({ name: b.name, objectId: b.objectId })));
}
async function head(d) {
  const refs = await pages(connection(d.connectionId), base(d) + '/refs?filter=' + encodeURIComponent(d.branch.slice(5)) + '&api-version=7.1');
  const found = refs.find(r => r.name === d.branch);
  if (!found || !/^[0-9a-f]{40}$/i.test(found.objectId)) throw configurationError('The selected branch no longer exists. Create the branch in Azure DevOps before archiving.');
  return found.objectId;
}
async function item(d, file, commit, content = false) {
  const { data } = await request(connection(d.connectionId), base(d) + '/items?path=' + encodeURIComponent('/' + file) + '&versionDescriptor.versionType=commit&versionDescriptor.version=' + commit + '&includeContent=' + content + '&api-version=7.1', { allowMissing: true });
  return data;
}
async function push(d, body) { return (await request(connection(d.connectionId), base(d) + '/pushes?api-version=7.1', { method: 'POST', body })).data; }
function saveDefault(clientKey, draft) {
  const destination = validateDestination(draft);
  const data = read(); data.defaults[clientKey] = { ...destination, clientName: String(draft.clientName || '').trim().slice(0, 80) }; atomic(configFile, data);
  return data.defaults[clientKey];
}
function clearDefault(clientKey) { const data = read(); delete data.defaults[clientKey]; atomic(configFile, data); }
async function replaceToken(id, token) {
  const c = connection(id);
  if (typeof token !== 'string' || !token.trim()) throw new Error('Enter a replacement personal access token.');
  const previous = credentials.get('azureRepos:' + id);
  credentials.save('azureRepos:' + id, token);
  try { await pages(c, '/_apis/projects?api-version=7.1'); clearDiscovery(id); }
  catch (error) { if (previous) credentials.save('azureRepos:' + id, previous); else credentials.remove('azureRepos:' + id); throw error; }
}
function list(clientKey) {
  const data = read(), defaultCounts = new Map();
  for (const d of Object.values(data.defaults)) if (d?.connectionId) defaultCounts.set(d.connectionId, (defaultCounts.get(d.connectionId) || 0) + 1);
  return { connections: data.connections.map(c => ({ id: c.id, name: c.name, organization: organization(c.organization), defaultCount: defaultCounts.get(c.id) || 0 })), defaultDestination: data.defaults[clientKey] || null };
}
module.exports = { init, atomic, add, update, remove, list, projects, repositories, branches, head, item, push, saveDefault, clearDefault, replaceToken, clearDiscovery, validateDestination, validateStoredDestination };
