import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import countryCodes from '../../shared/countryCodes.json';

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countries = countryCodes.map(code => ({ code, name: countryNames.of(code) })).sort((a, b) => a.name.localeCompare(b.name));
export const countryName = code => code ? countryNames.of(code) : '';

export default function ClientAccessPrompt({ account, connecting = false, switching = false, onContinue, onCancel }) {
  const dialogRef = useRef(null);
  const [info, setInfo] = useState(null);
  const [profileId, setProfileId] = useState(account?.clientAccess?.id || '');
  const [name, setName] = useState('');
  const [required, setRequired] = useState(null);
  const [countryCode, setCountryCode] = useState('');
  const [preferredRegion, setPreferredRegion] = useState(account?.clientAccess?.preferredRegion || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [location, setLocation] = useState(null);
  const [vpnConfirmed, setVpnConfirmed] = useState(false);
  const pending = useRef(false);
  const selected = info?.profiles.find(profile => profile.id === profileId);
  const needsCountry = selected ? selected.required : required === true;
  const selectedCountry = selected ? selected.countryCode : countryCode;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    let active = true;
    api.clientAccess.info().then(result => {
      if (!active) return;
      if (!result.ok) setError(result.error || 'Could not load client access settings.');
      else setInfo(result);
    }).catch(() => { if (active) setError('Could not load client access settings. Restart Helper and try again.'); });
    return () => { active = false; if (dialog.open) dialog.close(); };
  }, []);

  function updateProfile(profile) {
    setInfo(current => ({ ...current, profiles: [...current.profiles.filter(item => item.id !== profile.id), profile] }));
    setProfileId(profile.id);
  }

  async function save() {
    const draft = selected ? { ...selected, preferredRegion } : { name, required, countryCode, preferredRegion };
    const result = await api.clientAccess.save(draft);
    if (!result.ok) throw new Error(result.error || 'Could not save client access settings.');
    updateProfile(result.profile);
    return result.profile;
  }

  async function action(task) {
    if (pending.current || !info) return;
    pending.current = true;
    setBusy(true); setError(''); setLocation(null);
    try { await task(); }
    catch (failure) { setError(failure.message || 'Client access could not be verified.'); }
    finally { pending.current = false; setBusy(false); }
  }

  const check = () => action(async () => {
    const profile = await save();
    const result = await api.clientAccess.check(profile.id);
    setLocation(result.location || null);
    if (!result.ok) throw new Error(result.error || 'Could not check the connection.');
  });
  const proceed = event => {
    event.preventDefault();
    if (switching && !vpnConfirmed) return;
    void action(async () => {
      const profile = await save();
      // A fresh main-process check is also required by sign-in/account activation.
      if (profile.required) {
        const result = await api.clientAccess.check(profile.id);
        setLocation(result.location || null);
        if (!result.ok) throw new Error(result.error || 'Could not check the connection.');
      }
      onContinue(profile);
    });
  };
  const chooseVpn = () => action(async () => {
    setVpnConfirmed(false);
    const profile = await save();
    const result = await api.clientAccess.chooseVpn(profile.id);
    if (!result.ok) throw new Error(result.error || 'Could not save the VPN app.');
    if (result.profile) updateProfile(result.profile);
  });
  const openVpn = () => action(async () => {
    setVpnConfirmed(false);
    const result = await api.clientAccess.openVpn(selected.id);
    if (!result.ok) throw new Error(result.error || 'Could not open the VPN app.');
  });

  return <dialog ref={dialogRef} className="sign-in-dialog client-access-dialog" aria-labelledby="client-access-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id="client-access-heading">{switching ? 'Verify VPN before switching' : account ? 'Client access' : 'Add a client'}</h2>
    {account && <p>{switching ? 'Switch to' : 'Set access for'} <strong>{account.username}</strong>.</p>}
    {switching && account?.tenantId && <p className="muted">Tenant {account.tenantId}</p>}
    <form onSubmit={proceed}>
      <fieldset disabled={busy || !info} className="client-access-fields">
        {!account?.clientAccess && <>
          {!!info?.profiles.length && <>
            <label htmlFor="access-client">Client</label>
            <select id="access-client" value={profileId} onChange={event => {
              const next = info.profiles.find(profile => profile.id === event.target.value);
              setProfileId(event.target.value); setPreferredRegion(next?.preferredRegion || ''); setLocation(null); setError('');
            }}>
              <option value="">Add new client…</option>
              {info.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
            </select>
          </>}
          {!selected && <>
            <label htmlFor="access-client-name">Client name</label>
            <input id="access-client-name" value={name} maxLength={120} required onChange={event => setName(event.target.value)} autoComplete="off" />
          </>}
        </>}
        {selected ? <>
          <h3>{selected.name}</h3>
          <p>{selected.required ? `Required country: ${countryName(selected.countryCode)}. This rule is saved for future access.` : 'No location restriction. This client uses normal sign-in.'}</p>
        </> : <fieldset className="client-access-choice">
          <legend>Does this customer require access from a specific country?</legend>
          <label><input type="radio" name="access-required" required checked={required === false} onChange={() => { setRequired(false); setLocation(null); }} /> No — connect normally</label>
          <label><input type="radio" name="access-required" required checked={required === true} onChange={() => { setRequired(true); setLocation(null); }} /> Yes — require a country</label>
        </fieldset>}
        {needsCountry && <>
          <label htmlFor="access-country">Required country</label>
          {selected ? <input id="access-country" readOnly value={countryName(selected.countryCode)} />
            : <select id="access-country" required value={countryCode} onChange={event => { setCountryCode(event.target.value); setLocation(null); }}>
              <option value="">Choose country…</option>
              {countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
            </select>}
          <label htmlFor="access-region">Preferred VPN region or city (optional)</label>
          <input id="access-region" value={preferredRegion} maxLength={120} placeholder="For example, London" onChange={event => setPreferredRegion(event.target.value)} />
          <p className="muted">Any region or city inside {countryName(selectedCountry) || 'the selected country'} is allowed. You can change this preference on future connections.</p>
          {switching && <div className="client-access-vpn-confirmation">
            <label><input type="checkbox" required checked={vpnConfirmed} onChange={event => setVpnConfirmed(event.target.checked)} />
              My VPN is connected to {countryName(selectedCountry)}.
            </label>
            <p className="muted">Confirm the connection in your VPN app. Use Check location to see this connection’s country, region and city.</p>
          </div>}
          <div className="sign-in-actions">
            <button type="button" className="btn small secondary" onClick={chooseVpn}>{selected?.vpnPath ? 'Change VPN app' : 'Choose VPN app'}</button>
            {selected?.vpnPath && <button type="button" className="btn small secondary" onClick={openVpn}>Open VPN app</button>}
            <button type="button" className="btn small secondary" onClick={check}>Check location</button>
          </div>
          {selected?.vpnPath && <p className="muted">Saved VPN app: {selected.vpnPath.split(/[\\/]/).pop()}</p>}
          <p className="muted">Connect in your VPN app using its saved credentials and select the required country, then continue.</p>
          {info && <p className="muted">Country checks use {info.verificationService}, which sees your public IP. Microsoft and VPN credentials are never sent to that service.</p>}
        </>}
      </fieldset>
      {location && <div className={`alert${location.countryCode === selectedCountry ? '' : ' warn'}`} role="status">
        <strong>Detected location</strong>
        <div>Country: {countryName(location.countryCode)}</div>
        <div>Region: {location.region || 'Unavailable'}</div>
        <div>City: {location.city || 'Unavailable'}</div>
        <div className="muted">Checked {new Date(location.checkedAt).toLocaleTimeString()}.</div>
      </div>}
      {error && <div className="alert err" role="alert">{error}</div>}
      {busy && <p role="status"><span className="spin" /> {switching ? 'Checking client access…' : 'Saving and checking client access…'}</p>}
      <div className="sign-in-actions">
        <button type="button" className="btn secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn" disabled={busy || !info || (switching && !vpnConfirmed)}>
          {switching ? 'Verify and switch tenant' : connecting ? needsCountry ? 'Check and sign in' : 'Continue to sign-in' : needsCountry ? 'Check and continue' : 'Save and continue'}
        </button>
      </div>
    </form>
  </dialog>;
}
