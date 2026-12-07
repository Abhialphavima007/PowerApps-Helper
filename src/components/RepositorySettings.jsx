import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import RepositoryDestination from './RepositoryDestination.jsx';
import ArchiveStatus from './ArchiveStatus.jsx';
export default function RepositorySettings() {
  const [name, setName] = useState(''), [organization, setOrganization] = useState(''), [token, setToken] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [reload, setReload] = useState(0), [destination, setDestination] = useState(null), [jobs, setJobs] = useState([]);
  const [info, setInfo] = useState(null), [clientKey, setClientKey] = useState(''), [connectionId, setConnectionId] = useState('');
  const [replacementToken, setReplacementToken] = useState(''), [recovery, setRecovery] = useState(null);
  const [loading, setLoading] = useState(true), [addingConnection, setAddingConnection] = useState(false);
  const [editingOrganizationId, setEditingOrganizationId] = useState(''), [deletingOrganizationId, setDeletingOrganizationId] = useState('');
  const [archivesLoading, setArchivesLoading] = useState(true), [archiveError, setArchiveError] = useState(''), [activityOpen, setActivityOpen] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true); setError(''); setInfo(null);
    api.repositories.info().then(settings => {
      if (!live) return;
      if (!settings.ok) throw new Error(settings.error);
      setInfo(settings); setClientKey(key => settings.clients.some(c => c.clientKey === key) ? key : settings.currentClientKey);
      setConnectionId(id => settings.connections.some(c => c.id === id) ? id : '');
      setEditingOrganizationId(id => settings.connections.some(c => c.id === id) ? id : '');
      setDeletingOrganizationId(id => settings.connections.some(c => c.id === id) ? id : '');
    }).catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setLoading(false); });
    setArchivesLoading(true); setArchiveError('');
    api.archives.list().then(archives => {
      if (!live) return;
      if (!archives.ok) throw new Error(archives.error);
      setJobs(archives.jobs); setRecovery(archives.recovery);
    }).catch(e => { if (live) setArchiveError(e.message); }).finally(() => { if (live) setArchivesLoading(false); });
    return () => { live = false; };
  }, [reload]);
  function closeConnectionEditors() {
    setAddingConnection(false); setEditingOrganizationId(''); setDeletingOrganizationId(''); setConnectionId('');
    setName(''); setOrganization(''); setToken(''); setReplacementToken('');
  }
  function openConnectionEditor(mode, c) {
    const wasOpen = mode === 'edit' ? editingOrganizationId === c.id : mode === 'delete' ? deletingOrganizationId === c.id : mode === 'token' ? connectionId === c.id : addingConnection;
    closeConnectionEditors(); setError(''); setMessage('');
    if (wasOpen) return;
    if (mode === 'add') setAddingConnection(true);
    else if (mode === 'edit') { setEditingOrganizationId(c.id); setName(c.name); setOrganization(c.organization); }
    else if (mode === 'delete') setDeletingOrganizationId(c.id);
    else setConnectionId(c.id);
  }
  async function saveOrganization() {
    setBusy(true); setError(''); setMessage('');
    try {
      const editing = !!editingOrganizationId;
      const r = editing ? await api.repositories.update(editingOrganizationId, { name, organization, token }) : await api.repositories.add({ name, organization, token });
      if (!r.ok) throw new Error(r.error);
      closeConnectionEditors(); setDestination(null);
      const defaultsMessage = r.clearedDefaults ? ` ${r.clearedDefaults} client default${r.clearedDefaults === 1 ? ' was' : 's were'} cleared. Choose new defaults below.` : '';
      setMessage(`${editing ? 'Organization updated' : 'Organization saved'} as ${r.connection.organization}.${defaultsMessage}${r.warning ? ' ' + r.warning : ''}`);
      setReload(n => n + 1);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function deleteOrganization() {
    setBusy(true); setError(''); setMessage('');
    try {
      const r = await api.repositories.remove(deletingOrganizationId);
      if (!r.ok) throw new Error(r.error);
      closeConnectionEditors(); setDestination(null);
      setMessage(`Saved organization and access token deleted.${r.clearedDefaults ? ` ${r.clearedDefaults} client default${r.clearedDefaults === 1 ? ' was' : 's were'} also cleared.` : ''}`);
      setReload(n => n + 1);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function replaceToken() {
    setBusy(true); setError(''); setMessage('');
    try {
      const r = await api.repositories.replaceToken(connectionId, replacementToken);
      if (!r.ok) throw new Error(r.error);
      closeConnectionEditors(); setMessage('Token updated. You can retry pending uploads under Archive activity.'); setReload(n => n + 1);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const connections = info?.connections || [];
  const tokenConnection = connections.find(c => c.id === connectionId);
  const editingOrganization = connections.find(c => c.id === editingOrganizationId);
  const deletingOrganization = connections.find(c => c.id === deletingOrganizationId);
  const showConnectionForm = !!info && (!connections.length || addingConnection || !!editingOrganization);
  return <div className="repository-settings">
    <section className="devops-setup-step" aria-labelledby="repo-connect-title">
      <div className="devops-step-heading">
        <span className="devops-step-number" aria-hidden="true">1</span>
        <div><h3 id="repo-connect-title">Connect Azure DevOps organizations</h3><p className="muted">Save multiple organizations here. Reuse any saved organization across clients, projects and deployments.</p></div>
      </div>
      {loading && <p className="muted" role="status">Loading saved connections…</p>}
      {!!connections.length && <>
        <div className="toolbar devops-organization-heading">
          <h4>Saved organizations ({connections.length})</h4>
          {!addingConnection && <button type="button" className="btn small secondary" disabled={busy || loading} onClick={() => openConnectionEditor('add')}>Add another organization</button>}
        </div>
        <ul className="devops-connections" aria-label="Saved Azure DevOps organizations">
          {connections.map(c => <li key={c.id}>
            <div className="devops-connection-details"><b>{c.name}</b><span>{c.organization}</span></div>
            <div className="devops-connection-actions">
              <button type="button" className="btn small secondary" disabled={busy || loading} aria-label={`Edit ${c.name}`} aria-expanded={editingOrganizationId === c.id} aria-controls="repo-organization-editor" onClick={() => openConnectionEditor('edit', c)}>Edit</button>
              <button type="button" className="btn small secondary" disabled={busy || loading} aria-label={`Update access token for ${c.name}`} aria-expanded={connectionId === c.id} aria-controls="repo-token-editor" onClick={() => openConnectionEditor('token', c)}>Update token</button>
              <button type="button" className="btn small secondary danger" disabled={busy || loading} aria-label={`Delete saved organization ${c.name}`} aria-expanded={deletingOrganizationId === c.id} aria-controls="repo-organization-delete" onClick={() => openConnectionEditor('delete', c)}>Delete</button>
            </div>
          </li>)}
        </ul>
        {tokenConnection && <fieldset id="repo-token-editor" className="deployment-fields devops-token-editor" disabled={busy || loading}>
          <legend className="settings-group-title">Update token for {tokenConnection.name}</legend>
          <label htmlFor="repo-replacement-token">New access token for {tokenConnection.name}</label>
          <input id="repo-replacement-token" type="password" autoComplete="off" value={replacementToken} onChange={e => setReplacementToken(e.target.value)} placeholder="Code: Read & write" />
          <div className="repository-actions">
            <button type="button" className="btn small" disabled={!replacementToken.trim() || busy} onClick={replaceToken}>{busy ? 'Updating…' : 'Save token'}</button>
            <button type="button" className="btn small secondary" onClick={closeConnectionEditors}>Cancel</button>
          </div>
        </fieldset>}
        {deletingOrganization && <fieldset id="repo-organization-delete" className="deployment-fields devops-delete-confirmation" disabled={busy || loading}>
          <legend className="settings-group-title">Delete {deletingOrganization.name}?</legend>
          <p>This removes the saved connection, its access token{deletingOrganization.defaultCount ? ` and ${deletingOrganization.defaultCount} client default${deletingOrganization.defaultCount === 1 ? '' : 's'}` : ''} from Helper. Local packages, deployment history and existing Azure DevOps commits are kept.</p>
          <p className="devops-field-help">Organizations needed by pending archives cannot be deleted.</p>
          <div className="repository-actions">
            <button type="button" className="btn small danger" onClick={deleteOrganization}>{busy ? 'Deleting…' : 'Delete organization'}</button>
            <button type="button" className="btn small secondary" onClick={closeConnectionEditors}>Cancel</button>
          </div>
        </fieldset>}
      </>}
      {showConnectionForm && <fieldset id="repo-organization-editor" className="deployment-fields devops-form" disabled={busy || loading}>
        <legend className="settings-group-title">{editingOrganization ? `Edit ${editingOrganization.name}` : connections.length ? 'Add another Azure DevOps organization' : 'Add your first Azure DevOps organization'}</legend>
        {editingOrganization && <p className="devops-field-help">Changing to a different organization requires a new access token and clears its client defaults{editingOrganization.defaultCount ? ` (${editingOrganization.defaultCount} currently saved)` : ''}. Editing the label keeps defaults. Pending archives must finish before changing organizations.</p>}
        <div className="devops-form-grid">
          <div><label htmlFor="repo-name">Organization label</label><input id="repo-name" value={name} maxLength={100} onChange={e => setName(e.target.value)} placeholder="e.g. Alphavima" /></div>
          <div><label htmlFor="repo-org">Organization or project URL</label><input id="repo-org" value={organization} onChange={e => setOrganization(e.target.value)} placeholder="https://dev.azure.com/organization" aria-describedby="repo-org-help" /><p id="repo-org-help" className="devops-field-help">Accepts dev.azure.com and organization.visualstudio.com addresses. Paste a project URL if easier; its project path is removed automatically.</p></div>
        </div>
        <div><label htmlFor="repo-token">Repository access token{editingOrganization ? ' (optional for the same organization)' : ''}</label><input id="repo-token" type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} placeholder={editingOrganization ? 'Leave empty to keep the current token' : 'Paste a personal access token'} aria-describedby="repo-token-help" /><p id="repo-token-help" className="devops-field-help">Needs <b>Code → Read & write</b> access and permission to contribute to your chosen branch. Stored encrypted on this computer.</p></div>
        <div className="repository-actions">
          <button type="button" className="btn small" disabled={!name.trim() || !organization.trim() || (!editingOrganization && !token.trim()) || busy} onClick={saveOrganization}>{busy ? editingOrganization ? 'Saving…' : 'Connecting…' : editingOrganization ? 'Save changes' : 'Save organization'}</button>
          {!!connections.length && <button type="button" className="btn small secondary" onClick={closeConnectionEditors}>Cancel</button>}
        </div>
        <details className="settings-details devops-token-help">
          <summary>Where do I get an access token?</summary>
          <ol><li>Open your organization in Azure DevOps.</li><li>Open <b>User settings → Personal access tokens → New Token</b>.</li><li>Choose your organization and an expiry date, then select <b>Code → Read & write</b>. Your organization must also allow the token to list projects.</li><li>Copy the token into the field above and save the connection.</li></ol>
        </details>
      </fieldset>}
      {error && <p className="alert err" role="alert">{error}</p>}
      {!info && !loading && <button type="button" className="btn small secondary" disabled={busy} onClick={() => setReload(n => n + 1)}>Reload connections</button>}
      {message && <p className="alert info" role="status">{message}</p>}
    </section>
    <section className="devops-setup-step" aria-labelledby="repo-default-title">
      <div className="devops-step-heading">
        <span className="devops-step-number" aria-hidden="true">2</span>
        <div><h3 id="repo-default-title">Choose a client’s default destination</h3><p className="muted">Save a project, repository, branch and folder name for any client. You can change them during deployment.</p></div>
      </div>
      {loading ? <p className="muted">Loading clients…</p> : !connections.length ? <p className="devops-empty">Connect an organization in step 1 to choose where solutions will be saved.</p> : <>
        <div className="devops-client-picker">
          <label htmlFor="repo-default-client">Client</label><select id="repo-default-client" disabled={busy || !info} value={clientKey} onChange={e => { setClientKey(e.target.value); setDestination(null); }}>
            {info?.clients.map(c => <option key={c.clientKey} value={c.clientKey}>{c.name}{c.clientKey === info.currentClientKey ? ' (current)' : ''}</option>)}
          </select>
        </div>
        {clientKey && <RepositoryDestination value={destination} onChange={setDestination} clientKey={clientKey} reload={reload} disabled={busy} variant="settings" />}
      </>}
    </section>
    {!!recovery?.unreadableJobs && <p className="alert warn" role="status">{recovery.unreadableJobs} saved archive journal(s) could not be read and are excluded from upload. Their local files have been preserved. <button type="button" className="btn small secondary" onClick={() => api.util.revealPath(recovery.localPath)}>Open recovery folder</button></p>}
    {archiveError && <p className="alert err" role="alert">Could not load archive activity: {archiveError}</p>}
    <details className="settings-details devops-activity" onToggle={e => setActivityOpen(e.currentTarget.open)}>
      <summary>Archive activity <span className="pill muted">{archivesLoading ? 'Loading…' : `${jobs.length} archives`}</span></summary>
      <p className="muted">Uploads continue while Helper is running and the original account has access. Retrying an archive does not repeat the import.</p>
      <button type="button" className="btn small secondary" disabled={busy || loading || archivesLoading} onClick={() => setReload(r => r + 1)}>Refresh activity</button>
      {!archivesLoading && !archiveError && !jobs.length && <p className="muted">No archives for this account yet.</p>}
      {activityOpen && jobs.map(job => <ArchiveStatus key={job.id} archive={job} />)}
    </details>
  </div>;
}
