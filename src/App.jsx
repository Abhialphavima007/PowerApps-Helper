import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { api, hasApi } from './api.js';
import AccountView from './views/AccountView.jsx';
import DeployView from './views/DeployView.jsx';
import HistoryView from './views/HistoryView.jsx';
import SettingsView from './views/SettingsView.jsx';
import SignInPrompt from './components/SignInPrompt.jsx';
import ClientAccessPrompt from './components/ClientAccessPrompt.jsx';
import { applyTheme, normalizeTheme } from './theme.mjs';

export default function App({ initialTheme = 'dark' }) {
  const [theme, setTheme] = useState(() => normalizeTheme(initialTheme));
  const [themeSaving, setThemeSaving] = useState(false);
  const [themeError, setThemeError] = useState('');
  const themeSavePending = useRef(false);
  useLayoutEffect(() => applyTheme(theme), [theme]);

  const changeTheme = async (nextTheme) => {
    if (themeSavePending.current || nextTheme === theme) return;
    if (!['light', 'dark'].includes(nextTheme)) return;
    const previousTheme = theme;
    themeSavePending.current = true;
    setThemeSaving(true);
    setThemeError('');
    setTheme(nextTheme);
    try {
      const saved = await api.settings.save({ theme: nextTheme });
      if (saved?.theme !== nextTheme) throw new Error('Theme preference was not saved.');
    } catch {
      setTheme(previousTheme);
      setThemeError('Could not save the appearance setting. Please try again.');
    } finally {
      themeSavePending.current = false;
      setThemeSaving(false);
    }
  };
  const [tab, setTab] = useState('deploy');
  const [account, setAccount] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [authReady, setAuthReady] = useState(false);
  const [busyAuth, setBusyAuth] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authProgress, setAuthProgress] = useState(null);
  const [clientPrompt, setClientPrompt] = useState(null);
  const promptedAccounts = useRef(new Set());
  const [deploymentNotification, setDeploymentNotification] = useState(null);
  const [envs, setEnvs] = useState([]);
  const [envLoading, setEnvLoading] = useState(false);
  const [envError, setEnvError] = useState('');
  const [envAccess, setEnvAccess] = useState({ unavailableEnvironments: [], checkedAt: null });
  const activeAccountId = useRef(null);
  const envRequest = useRef(0);
  const accountOperation = useRef(false);
  const [providers, setProviders] = useState({ gemini: false, grok: false });
  const refreshProviders = useCallback(() => api.ai.providers().then(setProviders), []);

  const refreshEnvs = useCallback(async () => {
    if (!hasApi) return;
    const request = ++envRequest.current;
    const accountId = activeAccountId.current;
    if (!accountId) return;
    setEnvLoading(true);
    setEnvError('');
    setEnvs([]);
    setEnvAccess({ unavailableEnvironments: [], checkedAt: null });
    try {
      const r = await api.env.list();
      if (request !== envRequest.current || accountId !== activeAccountId.current) return;
      if (r.accountId && r.accountId !== accountId) {
        setEnvError('The account changed during verification. Refresh its environments.');
        return;
      }
      if (r.ok) {
        if (!r.checkedAt || (r.environments || []).some(environment => environment.accessStatus !== 'verified')) {
          setEnvError('Environment access verification is unavailable. Restart PowerApps Helper, then refresh Accounts.');
          return;
        }
        setEnvs(r.environments || []);
        setEnvAccess({ unavailableEnvironments: r.unavailableEnvironments || [], checkedAt: r.checkedAt || null });
      }
      else setEnvError(r.error || 'Could not list environments.');
    } catch (e) {
      if (request === envRequest.current) setEnvError(String(e));
    } finally {
      if (request === envRequest.current) setEnvLoading(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    const s = await api.auth.status();
    activeAccountId.current = s.account?.homeAccountId || null;
    setAccount(s.account);
    setAccounts(s.accounts || []);
    setAuthReady(true);
    if (s.account && !s.account.clientAccess && !s.account.clientAccessError && !promptedAccounts.current.has(s.account.homeAccountId)) {
      promptedAccounts.current.add(s.account.homeAccountId);
      setClientPrompt({ kind: 'setup', account: s.account });
    }
    return s;
  }, []);

  useEffect(() => {
    if (!hasApi) return;
    refreshProviders();
    refreshStatus().then((s) => {
      if (s.signedIn) refreshEnvs();
    });
  }, [refreshStatus, refreshEnvs, refreshProviders]);

  useEffect(() => {
    if (!hasApi) return;
    return api.auth.onProgress((data) => {
      setAuthProgress((current) => data.stage === 'finished'
        ? (current?.requestId === data.requestId ? null : current)
        : data);
    });
  }, []);

  useEffect(() => {
    if (!hasApi) return;
    return api.notifications.onDeployment(setDeploymentNotification);
  }, []);

  useEffect(() => {
    if (!deploymentNotification) return undefined;
    const timeout = setTimeout(() => setDeploymentNotification(null), 10000);
    return () => clearTimeout(timeout);
  }, [deploymentNotification]);

  const addAccount = async () => {
    if (!accountOperation.current) setClientPrompt({ kind: 'add', method: 'browser' });
  };
  const addDeviceAccount = async () => {
    if (!accountOperation.current) setClientPrompt({ kind: 'add', method: 'deviceCode' });
  };
  const connectAccount = async (method, profile) => {
    if (accountOperation.current) return;
    accountOperation.current = true;
    setBusyAuth(true);
    setAuthError('');
    invalidateEnvironments();
    try {
      const r = await api.auth.add({ method, clientId: profile.id });
      if (!r.ok) {
        setAuthError(/sign-in cancelled/i.test(r.error || '') ? '' : (r.error || 'Sign-in failed.'));
      }
    } catch (e) {
      setAuthError(String(e));
    } finally {
      try {
        const status = await refreshStatus();
        if (status.signedIn) await refreshEnvs();
      } catch {
        setEnvError('Could not verify the account after sign-in. Refresh its environments.');
      }
      accountOperation.current = false;
      setBusyAuth(false);
    }
  };
  const cancelAccount = () => api.auth.cancel();
  const setSignInMethod = async (method) => {
    setAuthError('');
    try {
      const result = await api.auth.setMethod(method);
      if (result.ok) await refreshStatus();
      else setAuthError(result.error || 'Could not change sign-in method.');
    } catch (error) { setAuthError(String(error)); }
  };

  const changeAccount = async action => {
    if (accountOperation.current) return;
    accountOperation.current = true; setBusyAuth(true); setAuthError('');
    invalidateEnvironments();
    try {
      const result = await action();
      if (result?.ok === false) setAuthError(result.error || 'Could not change account.');
      const status = await refreshStatus();
      if (status.signedIn) await refreshEnvs();
    } catch (error) { setAuthError(String(error)); }
    finally { accountOperation.current = false; setBusyAuth(false); }
  };
  const switchAccount = id => {
    if (accountOperation.current) return;
    const selected = accounts.find(item => item.homeAccountId === id);
    if (selected?.active) return;
    if (selected && !selected.clientAccess) setClientPrompt({ kind: 'setup', account: selected });
    else if (selected?.clientAccess?.required) setClientPrompt({ kind: 'switch', account: selected });
    else return changeAccount(() => api.auth.setActive(id));
  };
  const signOut = id => {
    if (accountOperation.current) return;
    const nextAccount = accounts.find(item => item.homeAccountId !== id);
    if (id === account?.homeAccountId && nextAccount?.clientAccess?.required) {
      setClientPrompt({ kind: 'switch', account: nextAccount, removeAccountId: id });
    } else return changeAccount(() => api.auth.signOut(id));
  };
  const editClientAccess = item => {
    if (accountOperation.current) return;
    setClientPrompt({ kind: !item.active && item.clientAccess?.required ? 'switch' : 'setup', account: item });
  };
  const clientReady = profile => {
    const prompt = clientPrompt;
    setClientPrompt(null);
    if (prompt.kind === 'add') { void connectAccount(prompt.method, profile); return; }
    void changeAccount(async () => {
      if (prompt.removeAccountId) {
        const result = await api.auth.signOut(prompt.removeAccountId);
        if (!result.ok) return result;
      }
      if (!prompt.account.clientAccess) {
        const result = await api.clientAccess.assign(prompt.account.homeAccountId, prompt.account.tenantId, profile.id);
        if (!result.ok) return result;
      }
      return api.auth.setActive(prompt.account.homeAccountId);
    });
  };

  const invalidateEnvironments = () => {
    envRequest.current += 1;
    activeAccountId.current = null;
    setEnvs([]); setEnvError(''); setEnvLoading(false);
    setEnvAccess({ unavailableEnvironments: [], checkedAt: null });
  };

  if (!hasApi) {
    return (
      <div className="main">
        <p className="h1">PowerApps Helper</p>
        <div className="alert warn">
          This UI must run inside the Electron shell. Use <code>npm run dev</code> (or the packaged app).
        </div>
      </div>
    );
  }

  const signedIn = !!account;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><span className="sidebar-icon brand-icon" aria-hidden="true">P</span><span className="sidebar-label">Power<span>Apps</span> Helper</span></div>
        <nav className="nav" aria-label="Main navigation">
          {[
            ['deploy', '🚀', 'Deploy'], ['history', '🕓', 'History'],
            ['account', '👤', 'Accounts'], ['settings', '⚙️', 'Settings']
          ].map(([id, icon, label]) => <button key={id} className={tab === id ? 'active' : ''} aria-label={label} aria-current={tab === id ? 'page' : undefined} title={label} onClick={() => setTab(id)}><span className="sidebar-icon" aria-hidden="true">{icon}</span><span className="sidebar-label">{label}</span></button>)}
        </nav>
        <div className="spacer" />
        <div className="sidebar-appearance">
          <button type="button" className="sidebar-auth-button" disabled={themeSaving}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            onClick={() => changeTheme(theme === 'dark' ? 'light' : 'dark')}>
            <span className="sidebar-icon" aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
            <span className="sidebar-label">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
          </button>
        </div>
        {signedIn ? (
          <div className="acct-box" title={account.username}>
            <div className="sidebar-icon"><div className="acct-dot ok" /></div>
            <div className="acct-meta sidebar-label">
              <div className="acct-name">{account.name || account.username}</div>
              <div className="acct-mail">{account.username}</div>
            </div>
          </div>
        ) : (
          <div className="sidebar-auth">
            <button className="sidebar-auth-button" aria-label={busyAuth ? 'Signing in' : 'Sign in'} title={busyAuth ? 'Signing in' : 'Sign in'} disabled={busyAuth} onClick={addAccount}>
              <span className="sidebar-icon" aria-hidden="true">{busyAuth ? <span className="spin" /> : '🔐'}</span><span className="sidebar-label">{busyAuth ? 'Signing in…' : 'Sign in'}</span>
            </button>
            {busyAuth && <button className="sidebar-auth-button" aria-label="Cancel sign-in" title="Cancel sign-in" onClick={cancelAccount}><span className="sidebar-icon" aria-hidden="true">×</span><span className="sidebar-label">Cancel sign-in</span></button>}
          </div>
        )}
      </aside>

      <main className="main">
        {themeError && <div className="alert err" role="alert">{themeError}</div>}
        {!signedIn && authReady && tab !== 'account' && (
          <SignInGate onSignIn={addAccount} onDeviceSignIn={addDeviceAccount} onCancel={cancelAccount} signingIn={busyAuth} error={authError} />
        )}

        {/* Deploy stays mounted so an in-progress export/analysis survives tab switches */}
        {signedIn && (
          <div style={{ display: tab === 'deploy' ? 'block' : 'none' }}>
            <DeployView account={account} envs={envs} envLoading={envLoading} envError={envError} refreshEnvs={refreshEnvs} providers={providers} active={tab === 'deploy'} />
          </div>
        )}

        {signedIn && tab === 'history' && <HistoryView />}
        {tab === 'account' && (
          <AccountView
            account={account} accounts={accounts} envs={envs} envLoading={envLoading} envError={envError} envAccess={envAccess}
            refreshEnvs={refreshEnvs}
            addAccount={addAccount} addDeviceAccount={addDeviceAccount} setSignInMethod={setSignInMethod} cancelAccount={cancelAccount} switchAccount={switchAccount} signOut={signOut} busyAuth={busyAuth} authError={authError}
            editClientAccess={editClientAccess}
          />
        )}
        {signedIn && tab === 'settings' && <SettingsView key={`${account.homeAccountId}:${account.tenantId}`} providers={providers} onCredentialsChanged={refreshProviders} theme={theme} themeSaving={themeSaving} onThemeChange={changeTheme} />}
      </main>
      {deploymentNotification && <div
        className={`deployment-toast ${deploymentNotification.level || 'success'}`}
        role={deploymentNotification.level === 'error' ? 'alert' : 'status'}
        aria-live={deploymentNotification.level === 'error' ? 'assertive' : 'polite'}
      >
        <div className="deployment-toast-copy">
          <b>{deploymentNotification.title}</b>
          <span>{deploymentNotification.message}</span>
        </div>
        <button type="button" aria-label="Dismiss notification" onClick={() => setDeploymentNotification(null)}>×</button>
      </div>}
      {authProgress && <SignInPrompt key={authProgress.requestId} progress={authProgress} onCancel={cancelAccount} />}
      {clientPrompt && <ClientAccessPrompt key={`${clientPrompt.kind}:${clientPrompt.account?.homeAccountId || clientPrompt.method}`}
        account={clientPrompt.account} connecting={clientPrompt.kind === 'add'} switching={clientPrompt.kind === 'switch'}
        onContinue={clientReady} onCancel={() => setClientPrompt(null)} />}
    </div>
  );
}

function SignInGate({ onSignIn, onDeviceSignIn, onCancel, signingIn, error }) {
  return (
    <div className="gate">
      <div className="gate-card">
        <div className="gate-logo">Power<span>Apps</span> Helper</div>
        <p className="muted">Sign in with your Microsoft work account to list your environments and deploy solutions. No app registration required.</p>
        {error && <div className="alert err" style={{ textAlign: 'left' }}>{error}</div>}
        <button className="btn" disabled={signingIn} onClick={onSignIn}>
          {signingIn ? <span className="spin" /> : '🔐 Sign in with Microsoft'}
        </button>
        <button className="btn secondary" disabled={signingIn} onClick={onDeviceSignIn}>Sign in with device code</button>
        {signingIn && <button className="btn secondary" onClick={onCancel}>Cancel sign-in</button>}
      </div>
    </div>
  );
}
