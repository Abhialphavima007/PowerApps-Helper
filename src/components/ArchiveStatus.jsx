import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
const importLabels = { prepared: 'Ready to submit', submitting: 'Submitting', accepted: 'Running', unknown: 'Checking original import', success: 'Succeeded', failed: 'Failed', skipped: 'Skipped' };
const exportLabels = { waiting: 'Waiting for import acceptance', running: 'Exporting', complete: 'Saved and verified', failed: 'Needs attention', interrupted: 'Interrupted — source review needed' };
const syncLabels = { waiting: 'Waiting for import and export', pending: 'Queued for upload', uploading: 'Uploading', synced: 'Saved', excluded: 'Excluded from upload', attention: 'Needs attention' };
export default function ArchiveStatus({ archive }) {
  const [job, setJob] = useState(archive), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { setJob(archive); }, [archive]);
  useEffect(() => {
    if (!archive?.id) return;
    let live = true;
    const unsubscribe = api.archives.onStatus(next => { if (next.id === archive.id) setJob(next); });
    api.archives.get(archive.id).then(r => { if (live && r.ok && r.archive) setJob(r.archive); }).catch(() => {});
    return () => { live = false; unsubscribe(); };
  }, [archive?.id]);
  if (!job) return null;
  async function retry() {
    setBusy(true); setError('');
    try { const r = await api.archives.retry(job.id); if (!r.ok) throw new Error(r.error); setJob(r.archive); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <div className="card" style={{ marginTop: 12 }}><h3>Solution archive</h3>
    <p className="muted">{job.clientName} · {job.solution} v{job.version}</p>
    <p aria-live="polite">Import: {importLabels[job.importStatus] || job.importStatus} · Companion export: {exportLabels[job.exportStatus] || job.exportStatus} · Repository: {syncLabels[job.syncStatus] || job.syncStatus}</p>
    <p className="muted">{job.destination.projectName} / {job.destination.repositoryName} / {job.destination.branch.replace('refs/heads/', '')}</p>
    {(error || job.error) && <p className="alert warn" role="status">{error || job.error}</p>}
    <div className="right"><button className="btn small secondary" onClick={() => api.util.revealPath(job.localPath)}>Open local archive</button>
      {job.commitUrl && <button className="btn small secondary" onClick={() => api.util.openExternal(job.commitUrl)}>{job.reconciled ? 'Open verified repository snapshot' : 'Open commit'}</button>}
      {!['synced', 'excluded'].includes(job.syncStatus) && (job.importStatus === 'unknown' || job.importStatus === 'success' && job.exportStatus === 'complete') && <button className="btn small secondary" disabled={busy || job.syncStatus === 'uploading'} onClick={retry}>{busy ? 'Checking…' : 'Retry archive only'}</button>}
    </div></div>;
}
