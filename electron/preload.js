'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  auth: {
    status: () => ipcRenderer.invoke('auth:status'),
    add: (options) => ipcRenderer.invoke('auth:add', options),
    setMethod: (method) => ipcRenderer.invoke('auth:setMethod', method),
    setActive: (id) => ipcRenderer.invoke('auth:setActive', id),
    signOut: (id) => ipcRenderer.invoke('auth:signOut', id),
    cancel: () => ipcRenderer.invoke('auth:cancel'),
    onProgress: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on('auth:progress', listener);
      return () => ipcRenderer.removeListener('auth:progress', listener);
    }
  },
  env: {
    list: () => ipcRenderer.invoke('env:list')
  },
  clientAccess: {
    info: () => ipcRenderer.invoke('clientAccess:info'),
    save: (draft) => ipcRenderer.invoke('clientAccess:save', draft),
    check: (id) => ipcRenderer.invoke('clientAccess:check', id),
    assign: (accountId, tenantId, clientId) => ipcRenderer.invoke('clientAccess:assign', { accountId, tenantId, clientId }),
    chooseVpn: (id) => ipcRenderer.invoke('clientAccess:chooseVpn', id),
    openVpn: (id) => ipcRenderer.invoke('clientAccess:openVpn', id)
  },
  solution: {
    list: (orgUrl) => ipcRenderer.invoke('solution:list', orgUrl)
  },
  packages: {
    list: () => ipcRenderer.invoke('packages:list'),
    save: (draft) => ipcRenderer.invoke('packages:save', draft),
    remove: (reference) => ipcRenderer.invoke('packages:remove', reference),
    load: (reference) => ipcRenderer.invoke('packages:load', reference),
    chooseFolder: () => ipcRenderer.invoke('packages:chooseFolder')
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (patch) => ipcRenderer.invoke('settings:save', patch),
    getClientName: () => ipcRenderer.invoke('settings:clientName:get'),
    saveClientName: (value, account) => ipcRenderer.invoke('settings:clientName:save', value, account),
    chooseFolder: () => ipcRenderer.invoke('settings:chooseFolder')
  },
  credentials: {
    status: () => ipcRenderer.invoke('credentials:status'),
    save: (name, value) => ipcRenderer.invoke('credentials:save', name, value),
    remove: (name) => ipcRenderer.invoke('credentials:remove', name),
    reveal: (name) => ipcRenderer.invoke('credentials:reveal', name)
  },
  devops: {
    fetch: (references, onProgress) => {
      const requestId = `${Date.now()}-${Math.random()}`;
      const listener = (_e, data) => { if (data.requestId === requestId && onProgress) onProgress(data); };
      ipcRenderer.on('devops:progress', listener);
      return ipcRenderer.invoke('devops:fetch', references, requestId).finally(() => ipcRenderer.removeListener('devops:progress', listener));
    }
  },
  oneDrive: {
    connect: () => ipcRenderer.invoke('onedrive:connect')
  },
  repositories: {
    info: clientKey => ipcRenderer.invoke('repositories:info', clientKey),
    add: draft => ipcRenderer.invoke('repositories:add', draft),
    update: (id, draft) => ipcRenderer.invoke('repositories:update', id, draft),
    remove: id => ipcRenderer.invoke('repositories:remove', id),
    replaceToken: (id, token) => ipcRenderer.invoke('repositories:token', id, token),
    clearDefault: draft => ipcRenderer.invoke('repositories:clearDefault', draft),
    refresh: id => ipcRenderer.invoke('repositories:refresh', id),
    projects: id => ipcRenderer.invoke('repositories:projects', id),
    list: (id, project) => ipcRenderer.invoke('repositories:repositories', id, project),
    branches: draft => ipcRenderer.invoke('repositories:branches', draft),
    saveDefault: draft => ipcRenderer.invoke('repositories:default', draft)
  },
  archives: {
    list: () => ipcRenderer.invoke('archives:list'),
    get: id => ipcRenderer.invoke('archives:get', id),
    retry: id => ipcRenderer.invoke('archives:retry', id),
    onStatus: cb => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on('archives:status', listener);
      return () => ipcRenderer.removeListener('archives:status', listener);
    }
  },
  ai: {
    providers: () => ipcRenderer.invoke('ai:providers'),
    generateNotes: (payload) => ipcRenderer.invoke('ai:generateNotes', payload),
    summarizeWorkItems: (payload, onProgress) => {
      const requestId = `${Date.now()}-${Math.random()}`;
      const listener = (_e, data) => { if (data.requestId === requestId && onProgress) onProgress(data); };
      ipcRenderer.on('ai:progress', listener);
      return ipcRenderer.invoke('ai:summarizeWorkItems', payload, requestId).finally(() => ipcRenderer.removeListener('ai:progress', listener));
    }
  },
  deploy: {
    exportSolution: (params) => ipcRenderer.invoke('deploy:export', params),
    importSolution: (params) => ipcRenderer.invoke('deploy:import', params),
    runAgent: (snapshot) => ipcRenderer.invoke('deploy:agent', snapshot),
    inspectFile: (filePath) => ipcRenderer.invoke('deploy:inspectFile', { filePath }),
    assessVersions: (items, mode = 'file') => ipcRenderer.invoke('deploy:assessVersions', { items, mode }),
    pickZip: (options) => ipcRenderer.invoke('dialog:pickZip', options),
    prepareQueue: (snapshot) => ipcRenderer.invoke('deploy:prepareQueue', snapshot),
    runQueue: (snapshot) => ipcRenderer.invoke('deploy:queue', snapshot),
    onQueueProgress: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on('deploy:queueProgress', listener);
      return () => ipcRenderer.removeListener('deploy:queueProgress', listener);
    },
    record: (record) => ipcRenderer.invoke('deploy:record', record),
    onProgress: (cb) => {
      const listener = (_e, data) => cb(data);
      ipcRenderer.on('deploy:progress', listener);
      return () => ipcRenderer.removeListener('deploy:progress', listener);
    }
  },
  notifications: {
    setupStatus: () => ipcRenderer.invoke('automation:status'),
    retryPending: () => ipcRenderer.invoke('automation:retry'),
    onDeployment: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on('deployment:notification', listener);
      return () => ipcRenderer.removeListener('deployment:notification', listener);
    }
  },
  teams: {
    connect: (expectedTransport) => ipcRenderer.invoke('teams:connect', expectedTransport),
    checkWorkflow: () => ipcRenderer.invoke('teams:checkWorkflow'),
    revealWorkflow: () => ipcRenderer.invoke('teams:revealWorkflow'),
    saveWorkflow: (url, choices) => ipcRenderer.invoke('teams:saveWorkflow', url, choices),
    removeWorkflow: () => ipcRenderer.invoke('teams:removeWorkflow'),
    status: () => ipcRenderer.invoke('teams:status'),
    onProgress: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on('teams:progress', listener);
      return () => ipcRenderer.removeListener('teams:progress', listener);
    }
  },
  history: {
    list: () => ipcRenderer.invoke('history:list'),
    query: (options) => ipcRenderer.invoke('history:query', options),
    matchingIds: (filters) => ipcRenderer.invoke('history:matchingIds', filters),
    get: (id) => ipcRenderer.invoke('history:get', id),
    retry: (id, requestId, artifacts) => ipcRenderer.invoke('history:retry', { id, requestId, artifacts }),
    delete: (ids) => ipcRenderer.invoke('history:delete', ids),
    export: (ids, format) => ipcRenderer.invoke('history:export', ids, format)
  },
  git: {
    commit: (cwd, message) => ipcRenderer.invoke('git:commit', { cwd, message })
  },
  util: {
    revealPath: (p) => ipcRenderer.invoke('open:path', p),
    openExternal: (url) => ipcRenderer.invoke('open:external', url),
    artifactsDir: () => ipcRenderer.invoke('artifacts:dir')
  }
});
