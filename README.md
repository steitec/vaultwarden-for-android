<a href="https://steitec.net"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/steitec/.github/main/brand/steitec-logo-on-dark.svg">
  <img align="right" height="32" alt="steitec" src="https://raw.githubusercontent.com/steitec/.github/main/brand/steitec-logo-on-light.svg">
</picture></a>

# Vaultwarden for Android

[![CI](https://github.com/steitec/vaultwarden-for-android/actions/workflows/ci.yml/badge.svg)](https://github.com/steitec/vaultwarden-for-android/actions/workflows/ci.yml)
[![Mozilla Add-on](https://img.shields.io/amo/v/vaultwarden-for-android?label=addons.mozilla.org)](https://addons.mozilla.org/firefox/addon/vaultwarden-for-android/)

A Firefox for Android add-on that unlocks a self-hosted Vaultwarden vault and
fills logins into pages.

> **Unofficial.** This project is not affiliated with, endorsed by, or connected
> to the Vaultwarden project or to Bitwarden, Inc. It is a third-party client
> that speaks the Bitwarden client API a Vaultwarden server implements.

Walkthroughs — installing on a phone, everyday use, the security model, known
limitations and troubleshooting — are in the
[wiki](https://github.com/steitec/vaultwarden-for-android/wiki).

## Status

Version 1.0.1. In daily use by its author since 2026-08-29, on release Firefox
for Android, from a build signed by Mozilla.

**Install it from addons.mozilla.org:**
[Vaultwarden for Android](https://addons.mozilla.org/firefox/addon/vaultwarden-for-android/)
(listed since 2026-12-11). Open the page in Firefox for Android and tap
**Add to Firefox**; Firefox then keeps it up to date. The page is reviewed by
Mozilla, which is not a security audit (see [`SECURITY.md`](SECURITY.md)).

Each [release](https://github.com/steitec/vaultwarden-for-android/releases)
also carries the XPI signed by Mozilla, with a `SHA256SUMS` file, for installing
from a file, as described in the wiki under
[Installing on your phone](https://github.com/steitec/vaultwarden-for-android/wiki/Installing-on-your-phone).
To build and sign it yourself instead,
[`docs/PRIVATE-INSTALL.md`](docs/PRIVATE-INSTALL.md) is the step-by-step route
and has been walked end to end.

Requires Firefox 142 or newer. Tested against Vaultwarden 1.37.4.
What changed in each version is in [`CHANGELOG.md`](CHANGELOG.md).

## What it does

- Signs in to a self-hosted Vaultwarden server with email and master password,
  including two-step login.
- Derives keys with PBKDF2 or Argon2id, whichever the server asks for.
- Unlocks with a PIN afterwards, so the master password is typed rarely.
- Or, if you turn the PIN off in the settings, unlocks once per Firefox start
  with the master password and then stays open — no PIN and no idle lock. The
  user key is still never written to disk, so an extracted copy of the phone's
  storage is protected exactly as it is otherwise; what you give up is the
  lock on a phone someone else is holding. `SECURITY.md` says it in full.
- Draws a badge inside a page's password field and fills username and password
  on a tap. On the first screen of an email-first login (Google, Microsoft,
  Amazon), where the site marks the field `autocomplete="username"` or
  `"webauthn"`, the badge fills the username only.
- Matches entries by registrable domain, so an entry saved for `example.com` is
  offered on `login.example.com`.
- Syncs by itself when the panel is opened and after a badge fills a form, at
  most once a minute. The fill itself uses the copy already on the device.
- Keeps the last sync as ciphertext, so a vault stays readable with no network.
- Locks after 15 minutes idle by default, and the lock survives a phone that
  was asleep.
- Creates, changes and trashes a login from the panel, with a password
  generator. Writing needs the server — there is no offline queue, so what the
  vault holds is always what the server acknowledged.

## What it does not do

These are true of the current build. They are here rather than in the issue
tracker because finding them yourself is worse than being told.

- **An email-first screen gets a badge only if the site marks its field.** The
  signal is `autocomplete="username"` or `"webauthn"`; a field without either
  token is never guessed at, so a newsletter or search box stays badge-free.
  Opening the add-on and tapping the entry still works on such a page.
- **Plain `http://` pages are never filled.** No badge, and the panel refuses
  with "Refusing to fill on an insecure page": anyone on the network could read
  or fake such a page. That includes a router at home such as
  `http://fritz.box`; open it as `https://fritz.box` instead. Only
  `http://localhost` and `http://127.0.0.1` are exempt.
- **A `<select>` username is filled only on an exact match.** A FRITZ!Box with
  FRITZ!Benutzer (opened over https) renders a dropdown instead of a text field. It is set when the
  entry's username is one of its options and left alone otherwise; not yet
  tried against a real FRITZ!Box.
- **`http://[::1]` gets no badge.** It is a fillable origin that cannot be
  written as a manifest match pattern. Such pages keep the pop-up path.
- **TOTP codes are not shown.** Entries that carry a TOTP secret are marked
  `TOTP` in the list, and that is all the interface does with them today; the
  code generator exists but nothing calls it yet.

- **Editing is for your own vault only.** An entry that belongs to an
  organization can be read and filled here, but changing or deleting it needs
  the web vault: that takes a different endpoint and a collection this add-on
  never asks you to choose.
- **Deleting means the trash.** The web vault can restore it; this add-on
  cannot delete permanently.

Not implemented at all, and not planned for this version: save-password
prompts, Sends, attachments, card and identity item types, passkeys, more than
one account, and push sync.

## Security

The short version; [`SECURITY.md`](SECURITY.md) has the threat model and the
reporting route.

- Decryption happens only in the background page. The pop-up receives an item's
  id, name, username and whether it has a TOTP secret — there is no password
  field on the type that crosses that boundary.
- A password reaches a page only through the fill script, addressed to a single
  tab, in response to a tap.
- `browser.storage.local` holds the account record. Everything secret in it is
  ciphertext the server itself produced, plus the PIN-wrapped user key — which
  an account set to unlock without a PIN does not have at all. Nothing is
  stored in plaintext that the server did not already send in plaintext.
- Five wrong PINs exhaust the PIN: the next attempt is refused rather than
  tried, the PIN-wrapped key is discarded, and the master password becomes the
  only way back in.
- Four `fetch` call sites exist in the whole source, all to the server URL you
  entered. No analytics, no telemetry, no third-party requests, no remote code.
  The manifest declares `data_collection_permissions: { "required": ["none"] }`.

No third-party security audit has been done. See `SECURITY.md`.

## How this was built

The implementation is agent-assisted, written spec-first and plan-first with
tests before code. That is stated here rather than left to be discovered,
because for a password client being discovered is the worse version of this
sentence.

What is offered instead of trust: around thirty test files covering the
cryptography, the API layer, the session and the pop-up; an integration suite
that runs against a pinned Vaultwarden container rather than mocks; and
[`docs/VERIFICATION-2026-08-25.md`](docs/VERIFICATION-2026-08-25.md), a manual
run on a real device that records what passed, what failed, and the three
defects it found.

## Build

```bash
npm ci
npm test          # typecheck and unit tests; no network, no Docker
npm run build     # writes dist/
npm run lint:ext  # addons-linter against dist/
```

Node 22.23.4 is what this is developed and built on.

`npm run test:integration` starts a pinned Vaultwarden container, runs the live
suite against it and tears it down. It needs Docker. It talks only to the
container it starts, never to a real vault.

To get your own signed build onto a phone, see [`docs/PRIVATE-INSTALL.md`](docs/PRIVATE-INSTALL.md).
Development notes, the manual verification checklist and the known gaps in full
are in [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Security reports go through
[`SECURITY.md`](SECURITY.md), not the issue tracker.

## Licence

GPL-3.0-only. See [`LICENSE`](LICENSE). Bundled third-party components and their
notices are listed in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
