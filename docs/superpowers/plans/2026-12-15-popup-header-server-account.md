# Popup header: server, account, status — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The panel header shows the server host, the account email below it, and the status line below that.

**Architecture:** `renderStatus` in `src/popup/popup.ts` builds the whole header from `Status`; it renders up to three rows instead of one dot-joined line. Background page and message format are untouched.

**Tech Stack:** TypeScript, plain DOM, vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-15-popup-header-server-account-design.md`

## Global Constraints

- Server is shown as `new URL(serverUrl).host` (a non-default port stays).
- Order top to bottom: server, account, status row.
- Server and account are shown whenever known, in every state; missing or unparseable → that row is absent.
- Status row keeps today's content and order: lock state · sync age or "Syncing…" · "Sync failed".
- `textContent` only. Same font size and dimmed colour; lock state stays bold; long values cut with an ellipsis on one line.

## Review Focus

- A `serverUrl` that does not parse as a URL must not throw out of `renderStatus` (the header would vanish) — row omitted.
- Empty-string email or server: row omitted, not an empty line.
- A very long host or email must not wrap or widen the panel (CSS ellipsis; checked on the phone).
- The status row must not lose the " · " separators between its own parts.
- Locked state still shows server and account.

---

### Task 1: Three-row header

**Files:**
- Modify: `src/popup/popup.ts` (`renderStatus`, ~line 293)
- Modify: `src/popup/popup.css` (`.status`, `.status-email`, ~line 23-40)
- Test: `tests/popup/render.test.ts` (`describe("renderStatus")`)

**Interfaces:**
- Consumes: `Status` from `src/background/messages.ts` (`serverUrl: string | null`, `email: string | null`).
- Produces: header DOM with rows `.status-server`, `.status-email`, `.status-line` (the line holds `.status-state`, `.status-sync`, `.status-sync-failed` as today).

- [ ] **Step 1: Write the failing tests** in `describe("renderStatus")`:

```ts
it("shows the server host, then the account, then the status line", () => {
  renderStatus(status({ serverUrl: "https://vault.example.net", email: "a@b.com" }), root);
  const rows = [...root.children].map((c) => c.className);
  expect(rows).toEqual(["status-server", "status-email", "status-line"]);
  expect(one(root, ".status-server").textContent).toBe("vault.example.net");
  expect(one(root, ".status-line").textContent).toMatch(/^Unlocked · Never synced$/);
});

it("keeps a non-default port in the server row", () => {
  renderStatus(status({ serverUrl: "https://vault.example.net:8443/" }), root);
  expect(one(root, ".status-server").textContent).toBe("vault.example.net:8443");
});

it("shows server and account while locked", () => {
  renderStatus(status({ state: "locked" }), root);
  expect(one(root, ".status-server").textContent).toBe("vault.example.net");
  expect(one(root, ".status-email").textContent).toBe("a@b.com");
});

it("omits the server row when there is none or it does not parse", () => {
  for (const serverUrl of [null, "", "not a url"]) {
    renderStatus(status({ serverUrl }), root);
    expect(root.querySelector(".status-server")).toBeNull();
    expect(root.querySelector(".status-line")).not.toBeNull();
  }
});

it("escapes the server rather than injecting markup", () => {
  renderStatus(status({ serverUrl: "https://<img>.example.net" }), root);
  expect(root.querySelector("img")).toBeNull();
});
```

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run tests/popup/render.test.ts`
Expected: the new tests FAIL (no `.status-server` / `.status-line`); the old ones pass.

- [ ] **Step 3: Implement** in `renderStatus`: append, in order, a `div.status-server` (host via `new URL(...)` in a try/catch; skip on null, empty or throw), a `div.status-email` (skip on null/empty), and a `div.status-line` holding today's parts joined by `" · "`. CSS: `.status` becomes `flex-direction: column` (gap 2px); `.status-server` and `.status-email` get the one-line ellipsis rule `.status-email` has today; `.status-line` keeps `display:flex; flex-wrap:wrap; gap:4px`.

- [ ] **Step 4: Run the suite**

Run: `npm test`
Expected: typecheck clean, all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/popup/popup.ts src/popup/popup.css tests/popup/render.test.ts docs/superpowers
git commit -m "Popup header: server, then account, then the status line"
```

### Task 2: Phone check and changelog

- [ ] **Step 1:** `npm run build`, then `npm run start:android -- --android-device=RFCN80EJ05Y`; the user checks locked and unlocked header on the phone, including a long email.
- [ ] **Step 2:** Under `## [Unreleased]` → `### Changed` in `CHANGELOG.md`: "The panel header shows the server, then the account, then the lock and sync status, each on its own line." Commit.
