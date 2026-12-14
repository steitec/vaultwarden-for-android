# Automatic sync on open and on a badge fill — Design

Approved in conversation 2026-12-14. A small change, so a short document.

## Why

The vault is only synced at a master-password sign-in, after a write, and by
"Sync now". In daily use the offline copy ends up days old. The user should
not have to think about syncing.

## Behaviour

- **The panel** syncs once per opening, as soon as the vault is unlocked: at
  once, or right after the unlock. The cached list is painted first and never
  waits for the network.
- **A badge fill** (a login or a username, including a choice from the list on
  the page) syncs after the fill. The fill itself uses the cached copy, so a
  password changed elsewhere minutes ago is right from the next fill on.
- **Under one minute** since the last sync, nothing is sent. A last sync in
  the future (the clock moved back) counts as stale.
- **Header:** `Unlocked · Syncing…`, then `Last synced just now`, or
  `Last synced 3 days ago · Sync failed`. No banner. A failure after a badge
  fill is silent.
- **The list** is repainted only if its contents changed, so rows do not move
  under a thumb for nothing. Search text and an open editor are untouched.
- **The idle lock:** the sync does not extend it. Re-reading the list in an
  open panel counts as use, as opening the panel already does.

## Safeguards

More syncs in the background make existing races likely enough to matter.

1. A sync that started before a write was acknowledged, before a newer sync
   that has already been applied, or before a sign-out or sign-in, is
   discarded. The same order holds for the decrypted items.
2. `Session` runs its storage changes one after another, so a sync finishing
   while a PIN is set or an attempt is counted loses neither.
3. A lock during a token refresh zeroes the user key in place. The refreshed
   token must not be stored under that zeroed key; the refresh fails instead.

Writes do not queue behind a running sync: a save that waited for a slow one
could time out in the popup, go through anyway, and be repeated as a duplicate.

## Approaches

- **Cached copy first, sync behind it** — chosen. No waiting, works offline.
- **Sync first, then show** — every opening would wait for the network.
- **A timer** — unreliable on Android, and a locked vault has no key to
  unwrap the refresh token with.

## Non-goals

No sync when a page merely loads or asks for matches, none while locked, no
push sync, and no setting to turn this off.
