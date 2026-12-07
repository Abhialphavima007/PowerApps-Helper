import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
const empty = { enabled: false, connectionId: '', projectId: '', repositoryId: '', branch: '', clientName: '', ready: false, loaded: false };
const validFolder = name => !!name.trim() && !/[\\/:*?"<>|#%~\x00-\x1f]/.test(name.trim()) && !/[. ]$/.test(name.trim()) && !/^(\.|\.\.|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name.trim());
const optionId = item => item.id;
const optionName = item => item.name;
const branchName = item => item.name.replace('refs/heads/', '');

function RepositorySearchSelect({ id, label, plural, items, value, onSelect, disabled, loading, getValue = optionId, getLabel = optionName }) {
  const [query, setQuery] = useState(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef(null), inputRef = useRef(null), optionRefs = useRef([]);
  const options = useMemo(() => items.map(item => {
    const text = getLabel(item);
    return { value: getValue(item), label: text, searchText: text.toLowerCase() };
  }), [items, getValue, getLabel]);
  const term = (query || '').trim().toLowerCase();
  const matches = useMemo(() => term ? options.filter(option => option.searchText.includes(term)) : options, [options, term]);
  const listOptions = useMemo(() => value && !term ? [...matches, { value: '', label: 'Clear selection' }] : matches, [matches, term, value]);
  const selectedLabel = options.find(option => option.value === value)?.label || '';
  const isOpen = open && !disabled;
  const active = Math.max(0, Math.min(activeIndex, listOptions.length - 1));
  const listId = `${id}-options`;
  const closeList = () => { setOpen(false); setQuery(null); };
  const openList = (fromEnd = false) => {
    if (disabled) return;
    setQuery(null);
    const selectedIndex = options.findIndex(option => option.value === value);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : fromEnd ? Math.max(0, options.length - 1) : 0);
    setOpen(true);
  };
  const choose = option => {
    if (disabled) return;
    onSelect(option.value);
    closeList();
  };
  useEffect(() => { if (disabled) { setOpen(false); setQuery(null); } }, [disabled]);
  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = event => {
      if (!rootRef.current?.contains(event.target)) { setOpen(false); setQuery(null); }
    };
    document.addEventListener('pointerdown', handleOutsideClick);
    return () => document.removeEventListener('pointerdown', handleOutsideClick);
  }, [isOpen]);
  useEffect(() => { if (isOpen) optionRefs.current[active]?.scrollIntoView({ block: 'nearest' }); }, [isOpen, active, listOptions]);
  const handleKeyDown = event => {
    if (disabled || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      if (isOpen) event.preventDefault();
      closeList();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) openList(event.key === 'ArrowUp');
      else setActiveIndex(Math.max(0, Math.min(listOptions.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!isOpen) openList();
      else if (listOptions[active]) choose(listOptions[active]);
    } else if (event.key === 'Tab') closeList();
  };
  return <div>
    <label htmlFor={id}>{label}</label>
    <div ref={rootRef} className="repository-combobox" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) closeList();
    }}>
      <div className="repository-combobox-field">
        <input ref={inputRef} id={id} role="combobox" aria-autocomplete="list" aria-controls={listId} aria-expanded={isOpen} aria-activedescendant={isOpen && listOptions[active] ? `${id}-option-${active}` : undefined} autoComplete="off" disabled={disabled} value={isOpen && query !== null ? query : selectedLabel} placeholder={loading ? `Loading ${plural}…` : `Search or choose ${label.toLowerCase()}…`} onFocus={() => { openList(); inputRef.current?.select(); }} onClick={() => { if (!isOpen) { openList(); inputRef.current?.select(); } }} onChange={event => { setQuery(event.target.value); setActiveIndex(0); setOpen(true); }} onKeyDown={handleKeyDown} />
        <button type="button" tabIndex={-1} disabled={disabled} aria-label={`${isOpen ? 'Close' : 'Show'} ${plural}`} aria-controls={listId} aria-expanded={isOpen} onMouseDown={event => event.preventDefault()} onClick={() => {
          if (isOpen) closeList();
          else { inputRef.current?.focus(); openList(); inputRef.current?.select(); }
        }}>▾</button>
      </div>
      {isOpen && <div className="repository-combobox-popup">
        <div id={listId} role="listbox" aria-label={label}>
          {listOptions.map((option, index) => <button ref={element => { optionRefs.current[index] = element; }} id={`${id}-option-${index}`} key={option.value} type="button" role="option" tabIndex={-1} aria-selected={option.value === value} className={`${index === active ? 'active' : ''}${option.value === '' ? ' repository-combobox-clear' : ''}`} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(option)}>{option.label}</button>)}
        </div>
        {!matches.length && <p className="repository-combobox-empty" role="status">{term ? `No matching ${plural}.` : `No ${plural} available.`}</p>}
      </div>}
    </div>
  </div>;
}

export default function RepositoryDestination({ value, onChange, disabled = false, available = true, active = true, clientKey, sourceName = 'Source', targetName = 'Target', reload = 0, variant = 'deployment' }) {
  const settingsMode = variant === 'settings';
  const draft = value || empty;
  const inputId = useId();
  const latest = useRef(draft), change = useRef(onChange);
  latest.current = draft; change.current = onChange;
  const [refresh, setRefresh] = useState(0);
  const searchContext = JSON.stringify([draft.clientKey, draft.accountId, draft.tenantId, draft.connectionId, refresh, reload]);
  const [info, setInfo] = useState(null), [projects, setProjects] = useState([]), [repositories, setRepositories] = useState([]), [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true), [projectLoading, setProjectLoading] = useState(false), [repoLoading, setRepoLoading] = useState(false), [branchLoading, setBranchLoading] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [saving, setSaving] = useState(false);
  const update = patch => { setMessage(''); onChange({ ...draft, ...patch, edited: true, ready: false }); };
  useEffect(() => {
    if (!active || disabled) return;
    let live = true; setLoading(true); setInfo(null); setError('');
    change.current({ ...latest.current, loaded: false, ready: false });
    api.repositories.info(clientKey).then(r => { if (!live) return; if (!r.ok) throw new Error(r.error); setInfo(r);
      const previous = latest.current;
      const keep = previous.edited && previous.clientKey === r.clientKey && previous.accountId === r.accountId && previous.tenantId === r.tenantId;
      change.current({ ...(keep ? previous : { ...empty, clientName: r.clientName, connectionId: settingsMode && r.connections.length === 1 ? r.connections[0].id : '', ...(r.defaultDestination || {}), enabled: !!r.defaultDestination }), clientKey: r.clientKey, accountId: r.accountId, tenantId: r.tenantId, loaded: true, ready: false });
    }).catch(e => { if (live) { setError(e.message); change.current({ ...latest.current, loaded: false, ready: false }); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [reload, refresh, clientKey, active, disabled, settingsMode]);
  useEffect(() => {
    let live = true; setProjects([]); setProjectLoading(!!draft.connectionId);
    if (draft.connectionId) api.repositories.projects(draft.connectionId).then(r => { if (!live) return; if (!r.ok) throw new Error(r.error); setProjects(r.items); }).catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setProjectLoading(false); });
    return () => { live = false; };
  }, [draft.connectionId, refresh, reload]);
  useEffect(() => {
    let live = true; setRepositories([]); setRepoLoading(!!draft.connectionId && !!draft.projectId);
    if (draft.connectionId && draft.projectId) api.repositories.list(draft.connectionId, draft.projectId).then(r => { if (!live) return; if (!r.ok) throw new Error(r.error); setRepositories(r.items); }).catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setRepoLoading(false); });
    return () => { live = false; };
  }, [draft.connectionId, draft.projectId, refresh, reload]);
  useEffect(() => {
    let live = true; setBranches([]); setBranchLoading(!!draft.connectionId && !!draft.projectId && !!draft.repositoryId);
    if (draft.connectionId && draft.projectId && draft.repositoryId) api.repositories.branches(draft).then(r => { if (!live) return; if (!r.ok) throw new Error(r.error); setBranches(r.items); }).catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setBranchLoading(false); });
    return () => { live = false; };
  }, [draft.connectionId, draft.projectId, draft.repositoryId, refresh, reload]);
  const ready = !!info && draft.clientKey === info.clientKey && draft.accountId === info.accountId && draft.tenantId === info.tenantId && draft.loaded && !loading && !projectLoading && !repoLoading && !branchLoading && projects.some(p => p.id === draft.projectId) && repositories.some(r => r.id === draft.repositoryId) && branches.some(b => b.name === draft.branch) && validFolder(draft.clientName);
  useEffect(() => { if (latest.current.ready !== ready) change.current({ ...latest.current, ready }); }, [ready, draft.ready]);
  const sameClientContext = context => latest.current.clientKey === context.clientKey &&
    latest.current.accountId === context.accountId && latest.current.tenantId === context.tenantId;
  async function refreshChoices() {
    setError('');
    try { if (draft.connectionId) { const r = await api.repositories.refresh(draft.connectionId); if (!r.ok) throw new Error(r.error); } setRefresh(n => n + 1); }
    catch (e) { setError(e.message); }
  }
  async function saveDefault() {
    const context = info;
    setSaving(true); setError(''); setMessage('');
    try {
      const r = await api.repositories.saveDefault({ ...draft, clientKey: context.clientKey, accountId: context.accountId, tenantId: context.tenantId });
      if (!r.ok) throw new Error(r.error);
      if (sameClientContext(context)) {
        setInfo(previous => previous && ({ ...previous, defaultDestination: r.defaultDestination }));
        if (settingsMode) change.current({ ...latest.current, enabled: true });
        setMessage('Default destination saved for this client. You can override it during deployment.');
      }
    } catch (e) { if (sameClientContext(context)) setError(e.message); } finally { setSaving(false); }
  }
  async function clearDefault() {
    const context = info;
    setSaving(true); setError(''); setMessage('');
    try {
      const r = await api.repositories.clearDefault({ clientKey: context.clientKey, accountId: context.accountId, tenantId: context.tenantId });
      if (!r.ok) throw new Error(r.error);
      if (sameClientContext(context)) {
        setInfo(previous => previous && ({ ...previous, defaultDestination: null }));
        change.current({ ...latest.current, enabled: false, edited: true });
        setMessage('Client default removed. You can still choose an archive destination during deployment.');
      }
    } catch (e) { if (sameClientContext(context)) setError(e.message); } finally { setSaving(false); }
  }
  const showFields = available && !loading && (settingsMode ? !!info?.connections.length : draft.enabled);
  return <section className={`repository-destination${settingsMode ? ' repository-destination-settings' : ''}`} aria-label={settingsMode ? 'Client archive destination' : 'Azure DevOps solution archive'}>
    {!settingsMode && <>
      <h3>Where should this deployment be saved?</h3>
      <p className="muted">Choose an Azure DevOps project, then its repository. A saved client default is filled in automatically; you can change it for this deployment.</p>
      <label className="check repository-toggle"><input type="checkbox" checked={!!draft.enabled && available} disabled={disabled || !available || loading || !draft.enabled && !info?.connections.length} onChange={e => update({ enabled: e.target.checked, connectionId: draft.connectionId || (info?.connections.length === 1 ? info.connections[0].id : '') })} /><span><b>Save both packages after successful import</b><small>Managed and unmanaged packages are saved together in your chosen repository.</small></span></label>
    </>}
    {settingsMode && info && !loading && <div className="repository-default-summary">
      <b>{info.defaultDestination ? 'Saved default' : 'No default saved for this client'}</b>
      {info.defaultDestination ? <span>{info.defaultDestination.projectName} / {info.defaultDestination.repositoryName} / {info.defaultDestination.branch.replace('refs/heads/', '')}</span> : <span>Choose a destination below, then save it to use for future deployments.</span>}
    </div>}
    {!available && <p className="muted">Archiving requires a source environment. File-only deployments cannot produce a verified companion export.</p>}
    {loading && <p className="muted">Loading repository connections…</p>}
    {info && !info.connections.length && <p className="muted">{settingsMode ? 'Save an organization in step 1 above.' : 'Save an organization under Settings → Azure DevOps → Solution archives.'}</p>}
    {showFields && <fieldset className="deployment-fields" disabled={disabled || saving}>
      <legend className="settings-group-title">{settingsMode ? 'Repository destination' : 'Destination for this deployment'}</legend>
      <div className="repository-fields">
        <div><label htmlFor={`${inputId}-connection`}>Saved organization</label><select id={`${inputId}-connection`} value={draft.connectionId} onChange={e => { setError(''); update({ connectionId: e.target.value, projectId: '', projectName: '', repositoryId: '', repositoryName: '', branch: '', ready: false }); }}><option value="">Choose organization</option>{info?.connections.map(c => <option key={c.id} value={c.id}>{c.name} — {c.organization}</option>)}</select></div>
        <RepositorySearchSelect key={searchContext} id={`${inputId}-project`} label="Project" plural="projects" items={projects} disabled={disabled || saving || !draft.connectionId || projectLoading} loading={projectLoading} value={draft.projectId} onSelect={projectId => update({ projectId, projectName: projects.find(p => p.id === projectId)?.name || '', repositoryId: '', repositoryName: '', branch: '', ready: false })} />
        <RepositorySearchSelect key={JSON.stringify([searchContext, draft.projectId])} id={`${inputId}-repository`} label="Repository" plural="repositories" items={repositories} disabled={disabled || saving || !draft.projectId || repoLoading} loading={repoLoading} value={draft.repositoryId} onSelect={repositoryId => { const r = repositories.find(r => r.id === repositoryId); update({ repositoryId, repositoryName: r?.name || '', branch: r?.defaultBranch || '', ready: false }); }} />
        <RepositorySearchSelect key={JSON.stringify([searchContext, draft.projectId, draft.repositoryId])} id={`${inputId}-branch`} label="Branch" plural="branches" items={branches} getValue={optionName} getLabel={branchName} disabled={disabled || saving || !draft.repositoryId || branchLoading} loading={branchLoading} value={draft.branch} onSelect={branch => update({ branch })} />
        <div className="repository-client-folder"><label htmlFor={`${inputId}-client`}>Client folder name</label><input id={`${inputId}-client`} maxLength={80} value={draft.clientName} onChange={e => update({ clientName: e.target.value })} aria-describedby={`${inputId}-folder-help`} /><p id={`${inputId}-folder-help`} className="devops-field-help">Edit the client name used in the repository folder.</p></div>
      </div>
      {!branchLoading && draft.repositoryId && !branches.length && <p className="muted">Create a branch in Azure DevOps first, then refresh the choices.</p>}
      {!!draft.clientName && !validFolder(draft.clientName) && <p className="alert warn">Choose a folder name without folder punctuation, reserved names or trailing dots.</p>}
      <div className="repository-folder-preview">
        <b>Repository folder preview</b>
        <pre>{`${draft.clientName || 'Client'}/\n  ${sourceName} to ${targetName}/\n    1.Managed/\n    2. Unmanaged/`}</pre>
        <p>Each package is grouped by solution, version and deployment.</p>
      </div>
      <p className="muted">{settingsMode ? 'Saving this default enables solution archives for this client’s future source deployments. Changes take effect when you save.' : 'Only the selected package is imported. The other type is exported from the source in parallel and both are saved after import succeeds.'}</p>
    </fieldset>}
    <div className="repository-actions">
      {showFields && !settingsMode && <p className="devops-field-help repository-default-help">These choices apply to this deployment. Choose Save client default to also use them for future deployments.</p>}
      {showFields && <button type="button" className={`btn small${settingsMode ? '' : ' secondary'}`} disabled={disabled || !ready || saving} onClick={saveDefault}>{saving ? 'Saving…' : 'Save client default'}</button>}
      <button type="button" className="btn small secondary" disabled={disabled || loading || saving} onClick={refreshChoices}>Refresh choices</button>
      {settingsMode && info?.defaultDestination && <button type="button" className="btn small secondary" disabled={disabled || loading || saving} onClick={clearDefault}>Remove client default</button>}
    </div>
    {message && <p className="alert info" role="status">{message}</p>}{error && <p className="alert err" role="alert">{error}</p>}
  </section>;
}
