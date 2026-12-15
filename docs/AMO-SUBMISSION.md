# AMO submission

Everything here is done by the repository owner. Nothing in this file should be
run by an automated agent — the build steps are safe, but the submission itself
is a publishing action.

## Build the package

```bash
npm ci
npm test
npm run build
npm run lint:ext
npx web-ext build -s dist --overwrite-dest
```

The artifact lands in `web-ext-artifacts/vaultwarden_for_android-<version>.zip`
(about 90 KB). `web-ext-artifacts/` is gitignored.

`npm run package` does the first four of those steps and writes `source.zip`
besides, refusing to run on a dirty working tree. It stops short of
`web-ext build`, because the listed route uploads through the dashboard rather
than from a zip on disk. There is deliberately no `sign:listed` script — see
`docs/DEVELOPMENT.md` → "Signing and submission".

Confirm the zip contains exactly these eight files and nothing else — no tests,
no fixtures, no source maps, no `node_modules`:

```
manifest.json
background.js
popup.js   popup.html   popup.css
autofill.js
icon-48.png   icon-96.png
```

### Expected lint output

`web-ext lint` reports **0 errors, 0 warnings and 0 notices**. Anything else is
a regression worth understanding before submitting.

The `data_collection_permissions` key is what keeps the notice count at zero.
The manifest declares:

```json
"data_collection_permissions": { "required": ["none"] }
```

`"none"` is exclusive — addons-linter raises `NONE_DATA_COLLECTION_IS_EXCLUSIVE`
if any other category is listed beside it. So if this add-on ever does start
collecting something, the manifest cannot quietly gain a category: `none` has to
be removed first, which is the point at which the AMO listing's data-collection
answers have to be revisited too. `tests/manifest.test.ts` asserts the exact
array for the same reason.

### A note on the icon, if a reviewer asks

The icon is an original drawing — a vault door with a dial and four handle
grips — rendered from `src/icons/icon.svg`, which is in the source archive.

It is **deliberately not a shield**. Bitwarden's mark is a shield and
Vaultwarden's is too, and this is an unofficial third-party client: it should
not be mistakable for an official one. The blue is also kept clear of
Bitwarden's `#175DDC`. Nothing in the package uses the Bitwarden or Vaultwarden
name or mark as branding; "Vaultwarden" appears only where it names the server
software this client talks to.

## Listing settings

The texts for the listing page itself (name, summary, description, category,
screenshots) are in `docs/AMO-LISTING.md`.

Submit at https://addons.mozilla.org/developers/ as a **listed** add-on, and
leave it visible. That is what this document is for, and it is a public act: a
listing page, a search entry, human review, and a version number that cannot be
taken back.

**Choose the channel on every upload.** The add-on already has unlisted
versions, and "Upload new version" asks how the new one is distributed. Pick
**"On this site"**. "On your own" signs the file and spends the number, but
the add-on stays off the site. The developer hub then shows "Approved" for the
version, the same as for every unlisted version before it, so the approval
email does not prove the listing is live. Check it from outside instead: the
public API `https://addons.mozilla.org/api/v5/addons/addon/vaultwarden-android@steitec.net/`
answers 401 while no listed version is public and 200 once one is. This
happened to 1.0.0 on 2026-12-08.

**Answer "Yes" to the source code question.** It comes right after the
upload, before "Describe version"; the describe page has no source field. If
it was skipped, change the end of the address from `/details` to `/source`
to get back to it and upload `source.zip`; check afterwards that the texts on
the describe page are still there. This happened on 2026-12-15 with 1.1.0,
which was public within minutes of the upload.

**If the goal is to run the add-on privately on your own phone, this is the
wrong document.** Sign it *unlisted* and install the signed XPI from a file —
`docs/PRIVATE-INSTALL.md` walks that route end to end. Nothing done there has to
be undone before submitting a listed version later; the add-on id is the same
either way.

There is no third option in between. AMO has no "we host it, but hidden" mode:
setting a listed add-on to **invisible** takes the download away along with the
listing page, so it leaves nothing installable behind.

An earlier revision of this file recommended invisible-listed as the private
route and claimed an unlisted add-on cannot be installed on release Firefox for
Android at all. Both halves were wrong, and in opposite directions — invisible
is *not* installable, and unlisted *is*, from a local file, on release Firefox
122 and newer.

The privacy policy is `docs/PRIVACY.md`. Paste it into the listing's
*Privacy Policy* field, and keep the two in step: like the reviewer note below,
it makes claims a reader can check against the source, and it changes when the
add-on starts sending or storing anything new.

Confirm the finished listing shows Android compatibility. If it does not, the
`browser_specific_settings.gecko_android` key in `src/manifest.json` is missing
or malformed. That exact defect is what makes the official Bitwarden extension
uninstallable on Android, so it is worth checking on the live listing rather
than assuming.

## Source code submission

Required, because the reviewed files are bundler output. Produce the archive
from a clean checkout of the exact commit being submitted:

```bash
git archive --format=zip -o source.zip HEAD
```

`git archive` exports **tracked files only**, so `node_modules/`, `dist/`,
`web-ext-artifacts/` and the planning directory are all excluded automatically.
What it does contain: `src/`, `tests/` (including `tests/fixtures/`), `scripts/`,
`docs/` (the design specs under `docs/superpowers/` included), `package.json`,
`package-lock.json`, `tsconfig.json`, `.gitignore`, and the two vitest configs —
roughly 110 files, about 430 KB zipped and 1.3 MB unpacked.

`source.zip` is gitignored, so it cannot be committed by accident.

### Build instructions for the reviewer

AMO requires that the submitted source actually build. Include this text in the
"build instructions" box — everything from here to the next heading, as it
stands, so it can be copied straight in:

Requires Node.js 22.23.4 (or a later 22.x LTS) and npm.

```
npm ci
npm run build
```

`npm ci` installs the exact dependency tree pinned in `package-lock.json`.
`npm run build` runs `scripts/build.mjs`, which bundles each extension entry
point with Rollup (via the `vite` dependency) into a self-contained classic
script, then copies the manifest, the popup's HTML and CSS, and the two icons.

The output directory is `dist/`, and its contents are byte-for-byte the files
in the submitted package: `manifest.json`, `background.js`, `popup.js`,
`popup.html`, `popup.css`, `autofill.js`, `icon-48.png`, `icon-96.png`.

`npm test` runs the type checker and the unit suite (no network, no Docker) if
you wish to verify the source independently.

## Reviewer notes

Every claim below was checked against the source before being written here. If
the code changes, this block has to change with it — a note that a reviewer can
disprove by reading the manifest is worse than no note at all.

AMO's reviewer-notes box takes at most **3000 characters**, so the box gets
the short version below, and the full version after it travels in
`source.zip`, where the short one points to it. Both have to stay true when
the code changes.

### Short version, for the AMO box

Everything from here to the next heading, as it stands (plain text, under
3000 characters):

Client for self-hosted Vaultwarden servers (Bitwarden-compatible API). It unlocks an existing vault locally, fills login forms, and can create, edit and trash the user's own logins (organization entries are read-only). The full reviewer notes, with file references, are in docs/AMO-SUBMISSION.md in the uploaded source.

Permissions
- storage: the account record only (src/session/store.ts): server URL, email, the server's own encrypted keys, the refresh token encrypted under the user key, the PIN-wrapped key (absent in PIN-less mode), the last sync response still in the server's ciphertext, and a few non-secret settings. Nothing is stored in plaintext that the server did not send in plaintext.
- https://*/* plus http://localhost and http://127.0.0.1: one content script on exactly these origins, because the badge must appear in a password field before the user opens the extension. <all_urls> is not requested. Every other http page is refused a fill.

Content script holds no credentials. autofill.js only asks the background page for matching entries (id, name, username, flags; no password field on that type) and draws a badge in a closed shadow root. A credential reaches it only after a real tap (event.isTrusted), as a message to its own tab. Pages without a login form send nothing.

Every fill is checked in the background page: the URL is read from the tab, not from the message; non-https pages are refused (loopback excepted); the entry's own URIs must match the page. all_frames is off. A tap on a locked vault is kept in memory for two minutes and rechecked against the tab's origin after unlock.

Network: exactly one server, the https address the user typed at setup (plain http is refused there, even for localhost). Four fetch call sites, all to that URL; no hard-coded hosts, no analytics, no telemetry, no remote code. Automatic sync calls the same sync endpoint. data_collection_permissions: none.

Crypto: WebCrypto throughout (PBKDF2, HKDF over HMAC-SHA256, AES-CBC+HMAC for vault strings, AES-GCM for the PIN-wrapped key, RSA-OAEP with SHA-1 because Bitwarden's key format requires it). The only runtime dependency is hash-wasm, used solely for Argon2id.

Locking zeroes key buffers; a locked vault cannot reach the server because the refresh token is encrypted under the user key. Idle lock after 15 minutes, checked on every access. Five wrong PINs, then the PIN-wrapped key is dropped. Sign-out removes every stored secret.

Writing: entries are encrypted in the background page before sending; edits start from the server's own ciphertext so unknown fields survive; organization entries are refused by the background page itself.

Build: Node.js 22, then npm ci && npm run build; output in dist/.

### Full version

Everything from here to the end of the file. Not for the AMO box; it is too
long. A reviewer finds it in the uploaded source.

This extension is a client for self-hosted Vaultwarden servers (a
Bitwarden-compatible API implementation). It reads an existing vault, unlocks
it locally, and fills login forms. It can also create, edit and move to the
trash the user's own login entries; entries that belong to an organization
are read-only (see **Writing** below).

**Permissions**

`storage` holds the account record in `browser.storage.local`, and this is the
whole of it (`StoredState` in `src/session/store.ts`): the server URL and
email, the server's own encrypted user key and private key, the refresh token
encrypted under the user key, the PIN-wrapped user key — absent entirely for
an account the user has set to unlock without a PIN — and the last sync
response cached as the server returned it, that is, still in the server's
ciphertext. Alongside those, seven non-secret fields: a device id generated
locally with `crypto.randomUUID()` and sent to the user's own server at login
as Bitwarden's protocol requires, the server's own KDF parameters, the failed
PIN counter, the time of the last sync, and three settings: the idle timeout,
whether a restart demands the master password, and whether the account
unlocks with a PIN or once per browser session. Only the last is offered in
the interface today; the other two are written at setup with their defaults
(15 minutes, no). Nothing is stored in
plaintext that the server did not already send in plaintext.

**Page access.** The manifest requests `https://*/*`, `http://localhost/*`
and `http://127.0.0.1/*`, and registers one content script on exactly those
origins. This is the ordinary shape for a password manager: the affordance
has to appear in the page's password field before the user has touched the
extension, and nothing can be drawn on a page the extension cannot reach.
`<all_urls>` is deliberately not requested — it would cover `ftp:`, `file:`
and every other scheme, none of which this extension fills into. The two
plain-http patterns are the loopback hosts only; every other http page is
refused a fill, so no badge is offered there either.

**The content script holds no credentials.** `autofill.js` runs at
`document_idle`, looks for a visible password field, and — only if it finds
one, or, on a page without one, a visible field marked
`autocomplete="username"` or `"webauthn"` (the first screen of an email-first
login) — asks the background page whether anything matches. The answer it
receives is the list of matching entries as `ItemSummary` values: id, name,
username, and three flags (has a TOTP secret, failed to decrypt, editable).
There is no password field on that type and there never has been. It then
draws a small badge in a closed shadow root. When several entries match, a
tap on the badge opens a list of their names and usernames, also in a closed
shadow root, so the page's own scripts cannot read them out; a tap on a row
fills that entry. It learns a credential only after such a tap, and only as a
message addressed to its own tab. A page with no login form produces no
message at all, so ordinary browsing is never reported to the background
page. On the email-first screen a tap fills the username only: the
background page answers it with `{ kind: "fill", username, password: null }`,
after the same origin and entry checks as a full fill, and a tap made while
locked stays username-only when it is redeemed after the unlock.

**Only a real tap counts.** The badge and the list act on an event only when
`event.isTrusted` is true (`src/content/gesture.ts`). Their host elements live
in the page's DOM, so a page script could otherwise call `host.click()` and
trigger a fill without the user; Firefox sets `isTrusted` only for events it
generated from real input, and a page cannot forge it.

**Every fill is validated in the background page, not on the page.** The
destination URL is read from the tab itself rather than taken from the
message — the content script does not get to name the origin it is filling
into. The extension then refuses any page that is not https (loopback http
excepted) and refuses to fill unless the chosen entry's own stored URIs match
that page. `all_frames` is left off, so the script does not run in
third-party iframes.

**Tapping the badge on a locked vault** records an intent — tab id, origin,
timestamp, in memory only, never persisted — and opens the unlock screen.
When the vault unlocks, the tab's URL is read *again* and its origin compared
with the recorded one before anything is filled; a tab that navigated in the
meantime, or a tap older than two minutes, is discarded rather than guessed
at. The fill then runs through the same validation described above.

**Server access.** The user's own Vaultwarden server is reached under the same
https grant described above, and the extension asks for nothing at runtime.
Manifest V2 cannot express a runtime-determined origin — the server address is
typed during setup and is not known when the manifest is written — so a pattern
has to be named statically; since the content script already requires
`https://*/*` at install time, a separate request for the single configured
host would prompt for access that is already held. The extension therefore
holds one https grant, taken at install, and no permission prompt appears
during sign-in.

It contacts exactly one server: the address the user typed, and no other. That
address must be https — a plain-http server is refused at setup, before
anything is sent, because sign-in posts the derived master password hash to it
and every sync carries a bearer token to it. The two loopback patterns are for
filling into locally served pages, and the server address gets no loopback
exemption in return: http is refused there even for `localhost`, where the
page-filling rule does allow it.

**Cryptography** uses WebCrypto throughout: PBKDF2-HMAC-SHA256 and SHA-256 for
the account key derivation, HKDF-Expand (implemented over WebCrypto HMAC-SHA256,
because Bitwarden's scheme omits the extract step) for key stretching,
AES-256-CBC with HMAC-SHA256 for the vault's encrypted strings, AES-256-GCM for
the locally PIN-wrapped key, and RSA-OAEP for unwrapping organization keys.
RSA-OAEP is used with SHA-1 because that is what the Bitwarden key format
specifies for `protectedPrivateKey`; it is interoperability with an existing
server format, not a chosen parameter. The background page also contains a
TOTP generator (RFC 6238, HMAC-SHA1/256/512 over WebCrypto, SHA-1 being the
RFC's default); the popup does not display codes yet, so it is not reachable
from the interface in this version.

The **only** third-party runtime dependency is `hash-wasm`, used solely for
Argon2id, which WebCrypto does not provide. It is needed in two places: for
accounts whose server-side KDF is Argon2id (PBKDF2 accounts are also
supported), and for deriving the local key that wraps the vault key under the
user's PIN. Everything else in `package.json` is a build or test dependency
and is not shipped.

**Locking.** Locking zeroes the key buffers rather than only dropping the
references, and a locked vault cannot reach the server at all: the refresh
token is itself encrypted under the user key. Signing out removes every
persisted secret from `browser.storage.local`. There are two unlock modes.

- *With a PIN* (the default): the vault locks after 15 minutes of
  inactivity. The deadline is checked on every vault access, not only by a
  timer, because Android suspends timers while the device sleeps. Unlocking
  again uses a PIN of six or more characters. Five wrong PINs are allowed;
  the sixth submission is refused without being tried and drops the
  PIN-wrapped key, after which only the master password can open the vault.
  Each attempt is recorded before it is tried, so killing the browser
  mid-guess costs an attempt rather than granting a free one.
- *Without a PIN* (opt-in, in the settings): no PIN-wrapped key exists on
  disk at all, and there is no idle lock. The master password unlocks the
  vault once per Firefox start, and it stays unlocked until the user taps
  Lock or Firefox restarts. The user key is held in memory only, as in the
  other mode, so an extracted storage image is still protected by the master
  password alone.

**Writing.** Creating, editing and trashing an entry happen in the background
page. The entry is encrypted there before anything is sent: a new entry under
the user key, an edited one under its own item key when it has one. An edit
is built from the encrypted cipher exactly as the server last sent it, so
fields this client does not model survive the full-replace PUT. The
controller itself refuses writes to organization entries and to entries that
failed to decrypt; the popup hiding the button is not the guard. A write is
retried only after a 401, the one answer that proves it was not applied, so
a lost response cannot create a duplicate. Every successful write is
followed by a full sync. The trash is the server's own: the web vault can
restore an entry from it.

**Data flow.** Decryption happens only in the background page. The popup
receives an item's id, name, username, whether it has a TOTP secret, whether
it failed to decrypt and whether it may be edited — there is no password
field on the type that crosses that boundary. The editor additionally
receives the entry's first URI, how many others it has, and a single bit
saying whether it has a password; still not the password itself. In the
other direction, the popup sends a password to the background page only when
the user saves an entry: one they typed, or one the popup's generator
produced with `crypto.getRandomValues`. Passwords reach a web page only
through the content script declared in the manifest, in a message addressed
to a single tab.

**No analytics, no telemetry, no third-party network requests, no remote
code.** There are exactly four `fetch` call sites in the source
(`src/api/identity.ts` × 2, `src/api/sync.ts` × 1, `src/api/ciphers.ts` × 1)
and all four target the server URL the user entered. No host is hard-coded
anywhere. This is declared in the manifest as
`data_collection_permissions: { "required": ["none"] }`, and it is checkable
from the source: the four call sites above are the whole of the extension's
network surface.
