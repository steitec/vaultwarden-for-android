# Popup header: server, account, then status — design

Date: 2026-12-15. Size: a small change. Approved in conversation the same day.

## Intent

The panel never says which server it is connected to. The header becomes
three lines, top to bottom, directly under the add-on name Firefox draws above
the panel:

```
vault.example.net                         ← server (new)
ralf@example.net                          ← account
Unlocked · Last synced just now · Sync failed
```

## Goals

- Show the connected server's host.
- Account email on its own line below it.
- The status messages (lock state, sync age, "Syncing…", "Sync failed") on
  the line below the account.

## Non-goals

- No change to the background page or to the message format: `Status`
  already carries `serverUrl` and `email`.
- No new styling beyond the stacking: same size, same dimmed colour, the lock
  state stays bold.

## Approaches

Only one sensible way: `renderStatus` builds the header already; it renders
three rows instead of one dot-joined line. Changing the HTML skeleton or
adding a second header element would split one piece of state across two
renderers for no gain.

## Decisions

- Server is shown as the URL's **host** (`URL.host`, so a non-default port
  stays: `vault.example.net:8443`), not the full URL. The scheme is always
  https and only costs width.
- Server and account are shown whenever they are known, locked or unlocked.
  Before setup both are null and the header is just the status row, as today.
- An unparseable `serverUrl` is not shown rather than shown raw.
- Long values are cut with an ellipsis on one line, as the email is today.
- `textContent` only: both values came from storage/server.

## Left to the builder

Class names, and whether the rows are block elements or a flex column.
