'use strict';

// v1.0.0 — deterministic advice; version numbers alone never select Upgrade.
const { compareVersions, solutionKey } = require('./solutionVersions');

function assessVersions(items, mode = 'file') {
  if (!Array.isArray(items) || items.length > 100 || !['source', 'file'].includes(mode)) {
    throw new Error('Choose at most 100 solutions for version review.');
  }
  const groups = new Map(), identities = new Map();
  const errors = [], duplicates = [], guidance = [];
  items.forEach((item, index) => {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(item?.solutionUniqueName || '')) {
      errors.push({ index, message: 'Choose a ZIP with a valid solution unique name.' }); return;
    }
    let key;
    try { key = solutionKey(item); }
    catch { errors.push({ index, message: `${item.solutionUniqueName}: use a three or four part numeric version.` }); return; }
    if (mode === 'file' && typeof item.exportManaged !== 'boolean') {
      errors.push({ index, message: `${item.solutionUniqueName}: the solution type is missing.` }); return;
    }
    const name = item.solutionUniqueName.toLowerCase();
    const group = groups.get(name) || [];
    if (mode === 'source' && group.length) {
      errors.push({ index, message: `${item.solutionUniqueName}: choose each live source solution once; it has one current version.` });
    } else if (group.length && group[0].item.exportManaged !== item.exportManaged) {
      errors.push({ index, message: `${item.solutionUniqueName}: managed and unmanaged ZIPs conflict. Choose one type for this solution.` });
    } else if (identities.has(key)) {
      const previous = identities.get(key);
      if (/^[a-f0-9]{64}$/.test(item.sha256 || '') && item.sha256 === previous.item.sha256) {
        duplicates.push(index);
        guidance.push({ index, message: `${item.solutionUniqueName} v${item.version}: identical ZIP already selected; keep one copy.` });
      } else {
        errors.push({ index, message: `${item.solutionUniqueName} v${item.version}: the same numeric version has different or unverified ZIP content. Choose the intended build.` });
      }
    } else if (group.length) {
      const previous = group[group.length - 1].item;
      const before = previous.analysis?.inspection || {}, after = item.analysis?.inspection || {};
      if (after.publisherUniqueName && group.some(entry => entry.item.analysis?.inspection?.publisherUniqueName &&
          entry.item.analysis.inspection.publisherUniqueName !== after.publisherUniqueName)) {
        errors.push({ index, message: `${item.solutionUniqueName}: the publisher changed between ZIP versions. Verify their origin before deployment.` });
      }
      const ascending = compareVersions(item.version, previous.version) > 0;
      const sameContent = before.contentFingerprint && before.contentFingerprint === after.contentFingerprint;
      guidance.push({ index, message: `${item.solutionUniqueName}: v${previous.version} → v${item.version}. ${ascending
        ? 'Versions are ascending; each newer ZIP can update an older installed version.'
        : 'Consider moving the older version first. A target already at the same or a newer version is skipped; this queue does not downgrade.'} ${sameContent
        ? 'ZIP entry content matches after excluding the solution manifest version; this appears to be a version increment.'
        : 'A version number alone cannot show which customizations changed. Review package content and dependencies.'} Managed Upgrade is a separate operation; a major or minor increment does not select it.` });
    }
    group.push({ item, index }); groups.set(name, group);
    if (!identities.has(key)) identities.set(key, { item, index });
  });
  return { errors, duplicates, guidance };
}

function requireVersionPlan(items, mode) {
  const plan = assessVersions(items, mode);
  if (plan.errors.length) throw new Error(plan.errors.map(item => item.message).join('\n'));
  if (plan.duplicates.length) throw new Error('An identical solution ZIP is repeated. Keep one copy of each version.');
  return plan;
}
module.exports = { assessVersions, requireVersionPlan };
