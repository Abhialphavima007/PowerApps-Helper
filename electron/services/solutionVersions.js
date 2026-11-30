'use strict';

// v1.0.0 — numeric Dataverse version ordering, including three-part ZIP versions.
function compareVersions(left, right) {
  const parts = value => {
    if (typeof value !== 'string' || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(value)) {
      const error = new Error('Cannot verify a solution version. Review the ZIP and target solution version before importing.');
      error.phase = 'targetVerification';
      throw error;
    }
    return value.split('.').concat(value.split('.').length === 3 ? ['0'] : []).map(BigInt);
  };
  const a = parts(left), b = parts(right);
  for (let index = 0; index < 4; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

module.exports = { compareVersions };
