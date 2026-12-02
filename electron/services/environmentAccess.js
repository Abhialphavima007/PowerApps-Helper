'use strict';

// v1.0.0 — discovery is a candidate list; WhoAmI proves current user access.
async function verifyEnvironments(candidates, checkAccess, { timeoutMs = 20000, concurrency = 4 } = {}) {
  if (!Array.isArray(candidates) || candidates.length > 500) throw new Error('The environment discovery response could not be verified.');
  const results = new Array(candidates.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
    while (next < candidates.length) {
      const index = next++;
      const candidate = candidates[index];
      let timer;
      try {
        const url = new URL(candidate.environmentUrl);
        if (url.protocol !== 'https:' || !url.hostname.endsWith('.dynamics.com') || url.username || url.password ||
            url.port || url.search || url.hash || !/^\/?$/.test(url.pathname)) {
          throw new Error('Unsupported discovery address');
        }
        const identity = await Promise.race([checkAccess(url.origin), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Environment access check timed out')), timeoutMs);
        })]);
        if (!identity?.UserId) throw new Error('No user identity returned');
        results[index] = { ...candidate, accessStatus: 'verified', accessMessage: 'Access verified for the active account.' };
      } catch (error) {
        const accessStatus = error.status === 403 ? 'denied' : error.status === 404 || error.status === 410 ? 'not_found' : 'unverified';
        results[index] = { ...candidate, accessStatus, accessMessage: accessStatus === 'denied'
          ? 'Microsoft denied access for this account.' : accessStatus === 'not_found'
            ? 'Microsoft could not find this environment. Refresh to check again.'
            : 'Access could not be confirmed. Check the connection or reconnect the account, then refresh.' };
      } finally { clearTimeout(timer); }
    }
  }));
  const checkedAt = new Date().toISOString();
  return { environments: results.filter(item => item.accessStatus === 'verified').map(item => ({ ...item, checkedAt })),
    unavailableEnvironments: results.filter(item => item.accessStatus !== 'verified').map(item => ({ ...item, checkedAt })), checkedAt };
}
module.exports = { verifyEnvironments };
