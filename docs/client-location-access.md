# Client location access — implementation revision 1.0.1

Implementation date: 3 December 2026. Included in the local Windows x64 [0.1.9 release candidate](releases/0.1.9.md), prepared 7 December 2026. Installer execution and live compatibility checks remain pending.

## Saved behavior

1. Add client/account opens local intake before Microsoft sign-in. A new client requires an explicit Yes/No decision and a name.
2. No saves normal access without a country lookup. Yes requires a country from the shared ISO country-code list. Region/city is an optional text preference; every region/city within the saved country is allowed.
3. The first saved country and Yes/No decision cannot be changed through the connection UI or its save API. Region/city and the selected VPN application can be updated. Choosing/checking a VPN saves the profile even if sign-in is later cancelled.
4. Select a saved client to connect another account. Successful sign-in binds the Microsoft home account ID and tenant ID to that profile. An existing binding cannot be reassigned through intake. Removing an account retains the client profile and binding for reconnects.
5. Existing cached accounts without a binding must complete setup. Missing bindings or unreadable settings pause Microsoft/environment access. The local account list and history remain available.
6. Choose an installed VPN application, including ExpressVPN. Helper stores its executable/bundle path and can launch it without arguments. Connection, credentials and region selection remain in that application. Automatic provider control is not implemented because the installed providers' supported control interfaces have not been verified.
7. Each user-initiated switch to a saved restricted account opens **Verify VPN before switching**, including **Use account**, opening an inactive account's **Client access**, and removing the active account when the next cached account is restricted. The dialog requires a new explicit confirmation that the VPN is connected to the saved country. Cancel leaves the current account in place (and cancels any deferred removal). Unrestricted accounts switch normally. **Check location** displays country, region, city and check time; unavailable region/city fields are labelled accordingly. A detected wrong country remains visible with the blocking error. **Verify and switch tenant** performs a fresh country check and account activation checks again in main. No confirmation is remembered across switches. Location observations do not prove VPN application status; the user confirms that status in the VPN app.

Country checks run in the Electron main process, including when a renderer call is made directly. Microsoft sign-in checks cover browser launch, code exchange and device-code polling through MSAL's supported network-client interface. Cancellation and the five-minute sign-in deadline include the preliminary country check. An already submitted network request can still finish; cancellation cannot recall it.

Dataverse, OneDrive, tenant metadata, deployment reporting and Teams requests check access before sending. Write requests and sign-in force fresh country observations. Read checks reuse an observation for at most five seconds, invalidate it on a local network-interface change, and share an ongoing observation for the same interfaces. Account operations and deployment starts exclude each other. Dataverse reauthentication, OneDrive and MCP reject a newly authenticated identity belonging to another account/tenant; OneDrive and MCP also reject unrelated cached identities.

Microsoft and environment links opened through Helper are checked. Environment opening uses the active account's policy, independently of an account currently being added. The compatible Dataverse MCP transport also checks each SDK HTTP request through its documented custom fetch option; the desktop repair path continues to use the Dataverse API.

## Storage and public contracts

Separate file: `app.getPath('userData')/powerapps-helper/client-access.json`.

Version-1 schema:

```json
{
  "version": 1,
  "profiles": [
    {
      "id": "generated-profile-id",
      "name": "Example client",
      "required": true,
      "countryCode": "GB",
      "preferredRegion": "London",
      "vpnPath": ""
    }
  ],
  "accounts": [
    {
      "homeAccountId": "synthetic-home-account-id",
      "tenantId": "synthetic-tenant-id",
      "profileId": "generated-profile-id"
    }
  ]
}
```

Unrestricted profiles have an empty country code. The country observation and public IP are not persisted. Writes replace the file through a temporary file; binding re-reads after the asynchronous country check to preserve intervening saves. These are local application settings, not tamper-resistant administrative policy.

New preload API: `clientAccess.info`, `save`, `check`, `assign`, `chooseVpn`, `openVpn`. Results use `{ok:true,...}` or `{ok:false,error}`. `check` returns the profile and either null for unrestricted access or `{countryCode,region,city,checkedAt}`. On a country mismatch, `check` adds the sanitized observation as `location` to its existing `{ok:false,error}` response; other failures do not return a location. This additive field is consumed only by `ClientAccessPrompt.jsx` and never permits activation. Cancelled app selection returns `canceled:true`.

Auth retains its public method names. `init` accepts an optional third access-service argument; production supplies it. `addAccount` accepts an additional `clientId` identifying the saved profile, required when that service is enabled. Account DTOs add `clientAccess` and `clientAccessError`. New `assertAccess(expectedAccountId, options)` rejects blocked access with `CLIENT_ACCESS_BLOCKED`; MSAL may wrap network-adapter errors in its own error type. No Microsoft client IDs, scopes, Dataverse schema or publisher prefixes changed.

## Country service and configuration

Default endpoint: `https://ipwho.is/`. The provider's [documentation](https://ipwhois.io/documentation) was inspected for the current-IP lookup, HTTPS and response fields. It documents a free limit of 1,000 requests/day per client public IP and HTTP 429 handling. Long monitoring runs and other users sharing a VPN exit can exhaust this allowance. Availability, licensing and customer privacy approval must be established before production use; use an approved service with sufficient capacity for regular enterprise operations.

Override `POWERAPPS_LOCATION_CHECK_URL` in the main process environment or the development `.env`, then restart Helper. The endpoint must use HTTPS, without URL credentials, a query or fragment, and return the observed request source country with this contract:

```json
{ "success": true, "country_code": "GB", "region": "England", "city": "London" }
```

`country_code` must be a supported uppercase two-letter code. Region and city are optional display fields. The service must observe the caller's egress, not its own server location. No authentication headers are sent to this service. Do not put VPN, Microsoft or service credentials in the URL, source, screenshots, logs or prompts.

Checks use an eight-second timeout and reject redirects, invalid results, country mismatches and network changes during a check. HTTP 429 pauses requests for Retry-After seconds, bounded to one day, or 60 seconds when unavailable. A provider outage pauses restricted clients. Unrestricted clients do not use the service.

## Consumer inventory and compatibility

| Component | Affected contract/behavior |
| --- | --- |
| `src/App.jsx`, `ClientAccessPrompt.jsx`, `AccountView.jsx`, `SignInPrompt.jsx` | First-time setup, saved access preferences, blocked-opening messages |
| `electron/preload.js`, `electron/main.js` | New access IPC; VPN selection/opening; account/deployment exclusion; guarded Microsoft/environment links |
| `electron/services/auth.js`, `guardedMsalNetwork.js` | Optional service injection, client selection/binding, account DTO additions, guarded MSAL traffic |
| `electron/services/dataverse.js`, `graph.js`, `clientName.js` | Guarded API sends and account checks after token acquisition |
| `deploymentAutomation.js`, `teamsNotifications.js` | Guarded background reports and Teams delivery; later workflow progress events can retry a location check |
| `dataverseMcp.js` | Guarded SDK fetch, retained compatibility API |
| `clientAccess.js`, `shared/countryCodes.json`, `package.json` | Local policy store, shared country list and its packaging dependency |
| Existing auth/Dataverse/Graph/Teams/MCP fixtures under `tests/` | Consumer inventory includes these fixtures; regression compatibility remains unverified |

No package or lockfile dependency version changed. The installed MSAL 2.16.3 types and implementation were inspected for `system.networkClient`, `INetworkModule` methods and timeout units. The installed MCP transport type declares its custom fetch option. The client-access helper has revision 1.0.1; the desktop package is now the local 0.1.9 release candidate, pending release review. This is not a certification of existing token-cache encryption or external-link behavior.

### Changelog

- 1.0.1: Added per-switch VPN confirmation, an inline country/region/city observation, and the additive mismatch-location field. `src/App.jsx`, `ClientAccessPrompt.jsx`, scoped CSS, main access IPC and `clientAccess.js` are affected. Storage and other auth/IPC contracts are unchanged. Release, consumer regression and staged host checks remain pending.
- 1.0.0: Initial saved-country rules and guarded Microsoft/environment access.

## Build evidence and pending validation

Verified repository commands are defined in `package.json`, README and `.github/workflows/release.yml`. The release workflow uses the lockfile through `npm ci`, the renderer build, and platform-specific electron-builder packaging. No configured lint or solution-checker command was found.

Performed on Windows with installed dependencies:

- `npm run build:renderer` passed: Vite 5.4.21, 45 modules. The existing Vite CommonJS API deprecation warning remains.
- `node --check` passed for all changed Electron scripts, including both new services.
- `git -c core.safecrlf=false diff --check` reports the pre-existing user trailing space in auth's `deviceCodeCallback` closing brace. That edit is preserved; the full whitespace check is not clean.

No automated tests were added or run because the current task instructions disallow them without a user request. No changed-rule runtime evidence or reliable changed-code coverage measurement exists for this feature; the approved 80% target has not been established. Build/syntax results do not prove country enforcement or Microsoft compatibility.

Required staged host checks before release: first-time No and Yes; fixed country after restart/sign-out; flexible city preference; wrong/unknown country; provider timeout/429/malformed response; cancellation during checking/code exchange; correct account/tenant binding; cached token refresh; wrong Graph identity; switching countries/accounts during requests; VPN app replacement; file write/corruption recovery; browser/device-code sign-in and egress; OneDrive chunks, deployment monitoring/reporting, Teams and retained MCP behavior. Use synthetic accounts/data and non-production hosts with an approved service. Windows, macOS and Linux installer/UI checks remain pending.

Revision 1.0.1 additionally needs staged evidence for repeated restricted-account switches (including same-country accounts), unrestricted switches without a prompt, unchecked VPN confirmation, cancel without activation/removal, changing the VPN app, correct/wrong country results with optional region/city fields, unavailable provider, inactive-account preferences, and active-account removal with a restricted successor. No automated or runtime checks for these branches have been performed.

## Operational limits and recovery

Country verification is a precaution in Helper, not a network firewall. IP country data can differ from Microsoft's assessment. It does not prove VPN connectivity, an approved provider, a fixed allow-listed IP or a customer's actual policy. Verify the customer's country/exit-IP requirements first. Enable VPN drop protection and route both Helper and the browser through the required country, including IPv6; split tunnels or per-app routing can invalidate the observation.

A five-second cache, the time between observation and request, already open sockets, browser tabs and ongoing streaming connections leave routing-change windows. Helper cannot control a browser after launch or guard URLs opened outside the app. Device-code completion on another device uses that device's routing. The selected profile is checked before the account identity is known: selecting the wrong client before authentication cannot prevent that initial Microsoft authentication attempt; post-login binding only prevents reassignment. Reconnect known accounts through their saved client and keep the VPN policy active throughout the session. Customer Entra named locations/conditional access and network controls remain authoritative.

Back up the separate settings file alongside existing app data before a staged rollout. On a read failure, close Helper and restore a trusted, matching backup; reopening an intact file restores the saved bindings. Missing settings on startup create an empty store and require account setup again. Deleting the file is not a secure policy reset. A country/Yes-No correction requires an administrator-reviewed settings repair with Helper closed and a retained backup; no correction UI is included. Coordinate any change with the customer.

Rollback to the prior desktop build should be treated as removal of this guard, so restricted accounts must remain protected by the VPN and tenant policy. Preserve the new settings file for a later forward update. Recovery and rollback have not been exercised. This feature needs a rebuilt/restarted desktop to take effect; the running installed app is not updated by these source edits. No Dataverse solution or registration deployment is required.

## Open adoption inputs D01–D10

These are local unresolved-input records; the missing standard prevents checking its full D01–D10 definitions or more specific rule mappings.

| Record | Unresolved input |
| --- | --- |
| D01 | `docs/standards.md` and `AGENTS.md` are absent. Full Alphavima standard compliance cannot be confirmed. |
| D02 | Installed ExpressVPN/alternate versions, supported automation APIs and provider controls are unverified; connection stays manual. |
| D03 | Customer tenant/country/exit-IP requirements and browser, IPv6, split-tunnel and streaming routes are unverified. |
| D04 | Country-service privacy/licensing approval, capacity and production endpoint are unresolved. |
| D05 | Live Microsoft auth, tenant consent, guest accounts and policy acceptance are unverified. |
| D06 | Installed desktop, platform packaging and staged UI checks remain pending. |
| D07 | Local integrity controls, backup permissions and exercised recovery remain unresolved. |
| D08 | Changed-rule tests and the 80% changed-code coverage target lack evidence. |
| D09 | Shared-auth/SDK consumer regression and host checks are pending. Existing encryption fallback and arbitrary external-link debt are not addressed. |
| D10 | Named operational/debt owners, remediation dates, one non-author approval and a second qualified security review remain to be supplied before release. |

No exception is self-approved under STD-02. Approval of the standard does not settle SEC-01/SEC-02. Release review under REL-01 remains required; no release, account sign-in, VPN connection or client deployment was performed.
