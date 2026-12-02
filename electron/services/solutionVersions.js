'use strict';

// v1.1.0 — shared numeric identity for ZIP selection, packages and history.
function versionParts(value) {
  if (typeof value !== 'string' || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(value)) {
    const error = new Error('Cannot verify a solution version. Review the ZIP and target solution version before importing.');
    error.phase = 'targetVerification';
    throw error;
  }
  return value.split('.').concat(value.split('.').length === 3 ? ['0'] : []).map(BigInt);
}
function normalizeVersion(value) { return versionParts(value).join('.'); }
function solutionKey(item) {
  return `${item.solutionUniqueName.toLowerCase()}|${normalizeVersion(item.version)}|${item.exportManaged ? 'managed' : 'unmanaged'}`;
}
function compareVersions(left, right) {
  const a = versionParts(left), b = versionParts(right);
  for (let index = 0; index < 4; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

module.exports = { compareVersions, normalizeVersion, solutionKey };
