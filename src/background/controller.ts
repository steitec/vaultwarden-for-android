import { Session, MAX_PIN_ATTEMPTS } from "../session/session";
import {
  DEFAULT_LOCK_TIMEOUT_MINUTES,
  DEFAULT_REQUIRE_MASTER_PASSWORD_ON_RESTART,
  DEFAULT_UNLOCK_MODE,
  type StoredState,
  type UnlockMode,
} from "../session/store";
import { decryptVault, searchItems, matchItems, type VaultItem } from "../vault/index";
import { uriMatches } from "../vault/uri-match";
import { generateTotp } from "../totp";
import { isSyncResponse } from "../api/types";
import { performLogin } from "./login";
import { wrapKeyWithPin } from "../session/pin";
import { sync, UnauthorizedError } from "../api/sync";
import { refreshToken, TwoFactorRequiredError } from "../api/identity";
import { encryptToString, decryptToString, parseEncString } from "../crypto/encstring";
import { unwrapCipherKey, unwrapOrgKeyMap } from "../crypto/keys";
import { encryptNewCipher, encryptUpdatedCipher, type ItemDraft } from "../vault/encrypt";
import { createCipher, updateCipher, deleteCipher } from "../api/ciphers";
import { utf8, zero } from "../crypto/bytes";
import type { SymKey } from "../crypto/encstring";
import { isRedeemable, type PendingFill } from "./pending";
import type {
  ItemDraftView,
  ItemSummary,
  PageMatches,
  SetupResult,
  Status,
  TotpCode,
} from "./messages";

export class LockedError extends Error {
  constructor() {
    super("Vault is locked");
    this.name = "LockedError";
  }
}

/**
 * The configured server address was not a usable https URL.
 *
 * https is mandatory, not preferred: setup posts the derived master password
 * hash to this address, and every later sync carries a bearer token to it.
 * Over plain http both are readable by anyone on the path. There is no
 * loopback exemption here (unlike `isFillableOrigin`, which governs pages
 * the user happens to visit) — the server address is typed once, by the
 * user, and a self-hosted Vaultwarden reachable only over http is a
 * misconfiguration this client will not paper over.
 */
export class InsecureServerUrlError extends Error {
  constructor() {
    super("Enter your server address as a full https:// URL.");
    this.name = "InsecureServerUrlError";
  }
}

/** An automatic sync is skipped while the last one is younger than this. */
export const AUTO_SYNC_MIN_AGE_MS = 60_000;

/** Zeroes a login result's key material after a failed adoption. */
function zeroKeys(userKey: SymKey, orgKeys: Map<string, SymKey>): void {
  zero(userKey.encKey);
  zero(userKey.macKey);
  for (const k of orgKeys.values()) {
    zero(k.encKey);
    zero(k.macKey);
  }
}

function summarize(i: VaultItem): ItemSummary {
  // Passwords never cross the message boundary to the popup. This is a
  // whitelist, not a delete: spreading the VaultItem and removing fields
  // would silently start leaking any secret a future field adds.
  return {
    id: i.id,
    name: i.name,
    username: i.username,
    hasTotp: i.totp !== null,
    undecryptable: i.undecryptable,
    editable: i.organizationId === null && !i.undecryptable,
  };
}

/**
 * Whether credentials may be typed into this page at all.
 *
 * Plain http means the password is readable by anyone on the path, so the
 * only http origins allowed are the loopback ones, where there is no path.
 * Hostnames are matched exactly: `evil.localhost` and `127.0.0.1.evil.test`
 * are ordinary attacker-controlled names, not loopback.
 *
 * A tab URL is not guaranteed to be parseable as a URL — `about:blank`
 * parses but has no origin, and any exotic scheme could appear here — so a
 * parse failure is a refusal, not a stack trace out of fill().
 */
function isFillableOrigin(pageUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return false;
  }
  if (u.protocol === "https:") return true;
  if (u.protocol !== "http:") return false;
  return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
}

export class Controller {
  /**
   * The decrypted vault: cleartext passwords and TOTP secrets for every
   * entry. Nothing else in this process holds them, and they must not
   * outlive the session's keys — see the `onLock` wiring below.
   */
  private items: VaultItem[] = [];

  /**
   * Called after every lock, once the plaintext is gone.
   *
   * Assigned by the background page's entry point, which owns the connections
   * to any open popup. Defaults to a no-op so a Controller is usable on its
   * own, exactly as `Session.onLock` is.
   */
  onLocked: () => void = () => {};

  /**
   * A badge tap that landed on a locked vault, waiting for the unlock.
   *
   * Deliberately in memory only. A background-page restart loses it, which is
   * the safe direction: the alternative is a fill intent that outlives the
   * process that knew why it existed.
   */
  private pending: PendingFill | null = null;

  /**
   * Orders syncs against each other and against writes. Every sync takes the
   * next number when it starts; a result whose number is not above
   * `supersededThrough` describes an older vault than the one already here
   * and is dropped. Without this a slow automatic sync that started before a
   * save would land after it and take the new entry off the list again.
   */
  private syncSeq = 0;
  private supersededThrough = 0;

  /** The same ordering for decrypting the cache into `items`. */
  private loadSeq = 0;
  private loadedThrough = 0;

  /** The automatic sync under way, so a second trigger joins it. */
  private autoSyncRun: { promise: Promise<void>; startedMs: number } | null = null;

  constructor(private session: Session) {
    // The session leaves the unlocked state on paths that never touch this
    // class: the idle timer fires on its own, and both `Session.signOut()`
    // and `Session.init()`'s re-entrancy guard call `Session.lock()`
    // directly. All of them zero the keys; none of them know about `items`.
    //
    // Wiring the hook in the constructor is what makes that impossible to
    // get wrong: there is no Controller anywhere — in this codebase or in a
    // test — that exists without it, so there is no "forgot to subscribe"
    // state to review for.
    session.onLock = () => {
      this.items = [];
      // Anything watching a locked vault has to hear about it from here: this
      // hook is the one place every lock path converges on -- the idle timer,
      // the Lock button, signOut, and Session.init's re-entrancy guard. See
      // F-5; the popup subscribes so an open panel stops showing the vault.
      this.onLocked();
      // The same hook, for the same reason. A pending fill is an intent to
      // hand out a credential; a lock must discard it along with the
      // plaintext, on every path that reaches here -- the idle timer,
      // signOut, and Session.init's re-entrancy guard alike.
      this.pending = null;
      // A run from before the lock may fail for want of a key. The opening
      // that follows the next unlock has to start its own.
      this.autoSyncRun = null;
    };
  }

  async init(): Promise<void> {
    await this.session.init();
  }

  status(): Status {
    // First, before anything reads the session. A panel that opens onto an
    // unlocked-looking vault whose every action then fails is F-5 wearing
    // different clothes.
    this.session.lockIfExpired();
    // Read `settings` once: it returns a fresh defensive clone on every
    // access, so two reads are two allocations and are not identical.
    const s = this.session.settings;
    return {
      state: this.session.state,
      lastSyncMs: s?.lastSyncMs ?? null,
      email: s?.email ?? null,
      serverUrl: s?.serverUrl ?? null,
      pinUnlockAvailable: this.session.pinUnlockAvailable,
      // MAX_PIN_ATTEMPTS minus what has already been spent. Session charges
      // the attempt BEFORE trying it and gives up once the count EXCEEDS
      // the maximum, so a stored `n` leaves exactly `MAX - n` tries. Clamped
      // because an over-counted record (a crash between charge and unwrap
      // costs an attempt, deliberately) must not render as a negative
      // countdown.
      pinAttemptsRemaining: Math.max(0, MAX_PIN_ATTEMPTS - (s?.failedPinAttempts ?? 0)),
      unlockMode: this.session.unlockMode,
    };
  }

  async unlock(pin: string): Promise<void> {
    await this.session.unlockWithPin(pin);
    await this.loadFromCache();
    await this.redeemPending();
  }

  /**
   * Changes how this account unlocks.
   *
   * `require("user")` first, for its guard rather than its result: an
   * unlocked vault is what both switches need, and routing through it settles
   * the idle deadline the same way every other user-driven call does. A
   * locked vault gets a LockedError rather than a silent refusal.
   */
  async setUnlockMode(mode: UnlockMode, pin?: string): Promise<void> {
    this.require("user");
    if (mode === "session") {
      await this.session.useSessionUnlock();
      return;
    }
    if (pin === undefined) throw new Error("A PIN is needed to turn the PIN back on");
    await this.session.usePinUnlock(pin);
  }

  /** Records a badge tap made against a locked vault. */
  recordPending(p: PendingFill): void {
    this.pending = p;
  }

  /**
   * Turns a tap recorded against a locked vault into a fill.
   *
   * Every failure is silent and total. The pending fill is consumed first, so
   * no path can fill twice, and nothing that happened to the tab in the
   * meantime may fail the unlock the user actually asked for -- they typed
   * the right PIN, so their vault opens either way.
   *
   * `fill` (or `fillUsername`, for a tap from the identifier screen) is called
   * unchanged rather than reimplemented, so every guard it already runs
   * applies again here: isFillableOrigin, the uriMatches recheck against the
   * tab's current URL, and the refusal for an entry with nothing to fill.
   * This is an intent to call it, never a way around it.
   */
  private async redeemPending(): Promise<void> {
    const p = this.pending;
    this.pending = null;
    if (p === null) return;

    try {
      const tab = await browser.tabs.get(p.tabId);
      if (!isRedeemable(p, tab.url, Date.now())) return;

      // Non-null by isRedeemable, which refuses an undefined url.
      const url = tab.url ?? "";
      const matches = matchItems(this.require("user"), url);
      // Exactly one, or nothing. Several entries for one origin is a choice
      // only the user can make, and the popup is already open on them.
      const only = matches.length === 1 ? matches[0] : undefined;
      if (only === undefined) return;

      // A tap from the identifier screen stays username-only, whatever the
      // page shows by now.
      if (p.scope === "username") await this.fillUsername(p.tabId, only.id);
      else await this.fill(p.tabId, only.id);
    } catch {
      // A closed tab, a navigated tab, an entry fill() refuses. None of them
      // are the unlock's problem.
    }
  }

  /**
   * First-run master-password login: verifies the credentials, unwraps the
   * vault keys, wraps them under the PIN, and writes the account to disk.
   *
   * Host access is not checked here, and cannot usefully be: the broad https
   * wildcard is a REQUIRED permission (manifest.json), so every https server
   * a user could enter is granted at install time. The popup used to ask for the
   * one configured origin and this method used to verify it with
   * `permissions.contains()`; against a wildcard already held, both could
   * only ever answer yes. Decided 2026-08-27 — see § F-3 of
   * `docs/VERIFICATION-2026-08-25.md` for the posture and its price.
   *
   * Failure atomicity: nothing touches the session until the store has
   * accepted the new state (see Session.adoptLogin). If the PIN wrap or the
   * save fails, the freshly derived keys are zeroed and the session is left
   * exactly as it was — locked or empty — rather than unlocked over an
   * account that was never persisted.
   *
   * A 2FA challenge comes back as a resolved `SetupResult` and not as a
   * rejection; see `SetupResult` in messages.ts for why the exception cannot
   * carry the provider list across the message boundary. Every other login
   * failure — wrong credentials, an unreachable server — still throws.
   */
  async setup(params: {
    serverUrl: string;
    email: string;
    password: string;
    pin: string;
    twoFactor?: { token: string; provider: number };
  }): Promise<SetupResult> {
    const serverUrl = params.serverUrl.trim().replace(/\/+$/, "");

    let parsed: URL;
    try {
      parsed = new URL(serverUrl);
    } catch {
      throw new InsecureServerUrlError();
    }
    if (parsed.protocol !== "https:") throw new InsecureServerUrlError();

    // Read BEFORE the login, so the decision is made against the account that
    // was on the device rather than against anything the server said.
    //
    // setup() is not only first-time setup: it is the master-password way
    // back in, and for an account that unlocks per session that path runs
    // after every Firefox restart. Rebuilding the record from defaults there
    // would demand a new PIN and silently turn the option off again, daily.
    //
    // Scoped to the SAME account: a different server or a different address
    // is a different vault, and it starts at the default like any other new
    // one.
    const previous = this.session.settings;
    const sameAccount =
      previous !== null && previous.serverUrl === serverUrl && previous.email === params.email;
    const keepSessionMode = sameAccount && previous.unlockMode === "session";

    const deviceId = crypto.randomUUID();
    // InvalidCredentialsError and everything else propagate untouched from
    // here; see login.ts for why they may not be reshaped. Only the 2FA
    // challenge is converted, and only into a value that carries the
    // server's own provider list — the one piece of it that cannot survive
    // as an exception.
    let r;
    try {
      r = await performLogin({
        serverUrl,
        email: params.email,
        password: params.password,
        deviceId,
        twoFactor: params.twoFactor,
      });
    } catch (e) {
      if (e instanceof TwoFactorRequiredError) {
        return { ok: false, reason: "twoFactor", providers: e.providers };
      }
      throw e;
    }

    try {
      const state: StoredState = {
        serverUrl,
        email: params.email,
        deviceId,
        kdf: r.kdf,
        protectedUserKey: r.tokens.Key,
        protectedPrivateKey: r.tokens.PrivateKey,
        // `params.pin` is ignored when the mode is kept: whoever got here
        // proved the master password, which is strictly stronger than the
        // PIN they are not being asked for.
        pinWrapped: keepSessionMode ? null : await wrapKeyWithPin(r.userKey, params.pin),
        failedPinAttempts: 0,
        // Wrapped under the user key, so a locked vault cannot reach the
        // server on its own.
        wrappedRefreshToken: await encryptToString(utf8(r.tokens.refresh_token), r.userKey),
        cipherCache: JSON.stringify(r.payload),
        lastSyncMs: Date.now(),
        lockTimeoutMinutes: DEFAULT_LOCK_TIMEOUT_MINUTES,
        requireMasterPasswordOnRestart: DEFAULT_REQUIRE_MASTER_PASSWORD_ON_RESTART,
        unlockMode: keepSessionMode ? "session" : DEFAULT_UNLOCK_MODE,
      };
      this.supersedeSyncs();
      await this.session.adoptLogin(state, {
        userKey: r.userKey,
        orgKeys: r.orgKeys,
        accessToken: r.tokens.access_token,
      });
    } catch (e) {
      // Ownership never transferred to the session, so these buffers are
      // ours to wipe. Re-throw unchanged: the message is already
      // user-facing and carries no secret.
      zeroKeys(r.userKey, r.orgKeys);
      throw e;
    }

    await this.loadFromCache();
    // The master password is an unlock too, and for an account without a PIN
    // it is the ordinary one after every Firefox restart. A badge tap made
    // against the locked vault is redeemed here exactly as after a PIN:
    // through fill(), with every guard redeemPending already applies.
    await this.redeemPending();
    return { ok: true };
  }

  /**
   * Fetches the vault and replaces the offline cache.
   *
   * Takes no arguments deliberately: this is reachable over the message
   * boundary, and the retry bookkeeping is not something a caller gets to
   * set.
   */
  async syncNow(): Promise<void> {
    await this.syncAttempt();
  }

  /**
   * A sync nobody asked for: the panel was opened, or a badge filled a form.
   *
   * Resolves without sending anything while locked or when the last sync is
   * recent, and rejects when a sync that was due failed. A last sync in the
   * future means the clock moved back, and says nothing about the age.
   *
   * Never touches the idle deadline. Syncing is this extension's doing, not
   * a sign that somebody is there.
   */
  async autoSync(): Promise<void> {
    this.session.lockIfExpired();
    if (this.session.state !== "unlocked") return;

    const now = Date.now();
    const recent = (ms: number): boolean => ms <= now && now - ms < AUTO_SYNC_MIN_AGE_MS;

    const last = this.session.settings?.lastSyncMs ?? null;
    if (last !== null && recent(last)) return;

    // Joined only for a limited time. A request that never settles would
    // otherwise be the last automatic sync until Firefox restarts.
    if (this.autoSyncRun !== null && recent(this.autoSyncRun.startedMs)) {
      return this.autoSyncRun.promise;
    }

    const run = { promise: this.syncAttempt(), startedMs: now };
    this.autoSyncRun = run;
    try {
      await run.promise;
    } finally {
      if (this.autoSyncRun === run) this.autoSyncRun = null;
    }
  }

  /** Drops the result of every sync that has started so far. */
  private supersedeSyncs(): void {
    this.supersededThrough = this.syncSeq;
  }

  /**
   * Runs one authenticated call against the configured server.
   *
   * The single place that knows how this client gets an access token: from the
   * session if it has one, otherwise by unwrapping the refresh token under the
   * user key. It also owns the one retry this client performs — on a 401, and
   * on nothing else.
   *
   * That restriction is load-bearing now that writes come through here. A POST
   * that reached the server and whose response was lost creates a DUPLICATE
   * item when retried; a 401 is the one status that proves the request was
   * never applied. The retry is a single re-invocation rather than recursion,
   * so a server that rejects even a fresh token cannot loop.
   *
   * `lockIfExpired` first, like `require()` and `matchesFor`: this reads
   * session state directly, and without it a session that expired while
   * nothing else touched it would read as unlocked here and mint a fresh
   * refresh token on an expired vault (F-4).
   */
  private async withAccessToken<T>(
    fn: (accessToken: string, settings: StoredState) => Promise<T>,
  ): Promise<T> {
    this.session.lockIfExpired();

    // One read: `settings` returns a fresh clone per access, so two reads are
    // two allocations and are not identical. Writes go through
    // session.update() — assigning to this clone would persist nothing.
    const settings = this.session.settings;
    const userKey = this.session.userKey;
    if (this.session.state !== "unlocked" || settings === null || userKey === null) {
      throw new LockedError();
    }

    // Held in a local across the awaits below rather than re-read from the
    // session: the idle lock can fire between any two awaits and null it out
    // mid-flight, which would hand `null` straight into the Authorization
    // header.
    const token = this.session.accessToken ?? (await this.mintAccessToken(settings, userKey));
    try {
      return await fn(token, settings);
    } catch (e) {
      if (!(e instanceof UnauthorizedError)) throw e;
      // The access token expired mid-session. Refresh once and repeat, rather
      // than surfacing a spurious sign-in prompt.
      this.session.accessToken = null;
      return await fn(await this.mintAccessToken(settings, userKey), settings);
    }
  }

  /**
   * Trades the wrapped refresh token for an access token, and persists
   * whatever came back before the caller's request can fail.
   *
   * The original rationale for that write — "Vaultwarden invalidates the old
   * one" — was WRONG, and the integration suite disproved it: 1.37.1 returns
   * the byte-identical refresh token and the old one keeps working (see
   * `does NOT rotate the refresh token` in tests/integration/live.test.ts). So
   * on 1.37.1 this write is a no-op. It stays because a server that DOES
   * rotate is the case that costs the user their session: dropping a rotated
   * token here signs them out at the next unlock, and upstream Bitwarden
   * rotates.
   *
   * Unwrapping requires the user key, which only exists while unlocked.
   */
  private async mintAccessToken(settings: StoredState, userKey: SymKey): Promise<string> {
    if (settings.wrappedRefreshToken == null) {
      throw new Error("Sign in with your master password to sync.");
    }
    const rt = await decryptToString(parseEncString(settings.wrappedRefreshToken), userKey);
    const t = await refreshToken(settings.serverUrl, rt);
    const wrappedRefreshToken = await encryptToString(utf8(t.refresh_token), userKey);
    // A lock while this was waiting zeroed `userKey` in place, so what was
    // just encrypted may be under an all-zero key: unreadable after the next
    // unlock, and readable to anyone with the storage. Checked after the
    // encryption, because the lock can land in the middle of it. Nothing is
    // stored; the previous token is still there and still works.
    if (this.session.userKey !== userKey) throw new LockedError();
    this.session.accessToken = t.access_token;
    await this.session.update({ wrappedRefreshToken });
    return t.access_token;
  }

  private async syncAttempt(): Promise<void> {
    const seq = ++this.syncSeq;
    const payload = await this.withAccessToken((token, settings) => sync(settings.serverUrl, token));
    if (seq <= this.supersededThrough) return;
    this.supersededThrough = seq;

    await this.session.update({
      cipherCache: JSON.stringify(payload),
      lastSyncMs: Date.now(),
    });
    await this.loadFromCache();
  }

  /**
   * `items` is not cleared here, and that is deliberate: `Session.lock()`
   * runs the `onLock` hook installed in the constructor, which clears it.
   * Clearing it here as well would be a second mechanism doing the same job
   * — and a second mechanism that keeps THIS path green would hide a broken
   * hook on the paths that have no second mechanism, above all the idle
   * timer.
   */
  lock(): void {
    this.session.lock();
  }

  /**
   * Wipes the device: decrypted items, the in-memory keys, and every
   * persisted secret. See Session.signOut for why locking alone is not
   * enough; it locks first, so the hook clears `items` here too.
   */
  async signOut(): Promise<void> {
    this.supersedeSyncs();
    await this.session.signOut();
  }

  /**
   * The unlocked-vault guard, and the one place that decides whether a read
   * counts as interaction.
   *
   * `intent` is not a convenience: it is the difference between a person and
   * a page. `matchesFor` is driven by the content script's MutationObserver,
   * so a login page that mutates on its own -- a carousel, a clock, a React
   * re-render -- reaches this with nobody present. Extending the idle timeout
   * for it lets an open tab hold the vault unlocked indefinitely, which is
   * F-4 in docs/VERIFICATION-2026-08-25.md. Passing it at every call site
   * rather than inferring it means a new caller has to state which it is.
   */
  private require(intent: "user" | "page"): VaultItem[] {
    // Settle expiry BEFORE the state test, so an expired session is
    // indistinguishable from a locked one to every caller. The idle lock is a
    // deadline rather than a timer precisely because nothing can be relied on
    // to fire on a sleeping device; this is where the deadline is read.
    this.session.lockIfExpired();
    if (this.session.state !== "unlocked") throw new LockedError();
    if (intent === "user") this.session.touch();
    return this.items;
  }

  /**
   * Never throws. An unparseable or structurally invalid cache means the
   * vault is unusable until the next sync — it does not mean the unlock
   * failed. Throwing here would leave the session unlocked while unlock()
   * rejected, which is the worst of both: the caller believes it is locked
   * and the keys say otherwise.
   */
  private async loadFromCache(): Promise<void> {
    const seq = ++this.loadSeq;
    // One read of `settings`: it returns a fresh defensive clone per access.
    const settings = this.session.settings;
    const userKey = this.session.userKey;
    if (settings === null || settings.cipherCache === null || userKey === null) {
      this.items = [];
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(settings.cipherCache);
    } catch {
      this.items = [];
      return;
    }
    if (!isSyncResponse(parsed)) {
      this.items = [];
      return;
    }

    // Rebuild the organization keys from the cache before decrypting it.
    //
    // `Session.lock()` zeroes and clears them, and `unlockWithPin` restores
    // only the user key — nothing else ever repopulates the map. Without
    // this, every organization cipher decrypts to the "cannot be decrypted"
    // placeholder from the first idle lock onwards, until the user signs in
    // with the master password again. Everything needed is in hand at this
    // exact moment: the RSA private key (wrapped under the user key, in
    // stored state) and each organization's key (wrapped under the RSA
    // public key, in the cached sync payload).
    //
    // Unconditional, even when the map is already populated: this also runs
    // on the sync path, and a sync that added the user to a NEW organization
    // brings that organization's key with it. A rebuild that skipped a
    // non-empty map would never pick it up.
    try {
      this.session.adoptOrgKeys(
        await unwrapOrgKeyMap(
          settings.protectedPrivateKey,
          parsed.profile.organizations ?? [],
          userKey,
        ),
      );
    } catch {
      // Never throws — see the doc comment above. A private key that will
      // not unwrap makes the organization items undecryptable, which is
      // exactly what the user sees today; it is not a reason to reject an
      // unlock that has already handed out the user key. An empty map, not
      // the stale one, so what the session holds always reflects the last
      // rebuild rather than some earlier payload.
      this.session.adoptOrgKeys(new Map());
    }

    const items = await decryptVault(parsed, userKey, this.session.orgKeys);
    // Two loads can overlap, and the one that started later read the newer
    // cache whichever finishes last.
    if (seq < this.loadedThrough) return;
    this.loadedThrough = seq;
    // The idle timer can fire during the decryption above. `onLock` has
    // already emptied `items` by then, and assigning the freshly decrypted
    // vault over the top would silently repopulate a locked controller with
    // the plaintext the lock just discarded.
    this.items = this.session.state === "unlocked" ? items : [];
  }

  async list(query: string): Promise<ItemSummary[]> {
    return searchItems(this.require("user"), query).map(summarize);
  }

  /**
   * What this page offers, if anything.
   *
   * Takes no URL: the background page reads it from the tab itself (see
   * `resolveTabFor`), because the caller is now a content script running on
   * pages this addon does not control.
   *
   * A locked vault answers "locked" rather than throwing. The content script
   * needs that state to tell "cannot be consulted" apart from "nothing
   * matches" — the first renders an unlock badge, the second renders nothing.
   */
  async matchesFor(pageUrl: string | undefined): Promise<PageMatches> {
    // Settle expiry first: this method reads session.state directly and
    // returns on two paths before require() is reached, so the deadline must
    // be settled here too. Without it the content script gets no badge on the
    // first call after expiry — the page either sees "unlocked" or sees an
    // exception that gets swallowed.
    this.session.lockIfExpired();
    if (this.session.state !== "unlocked") return { state: "locked" };
    if (pageUrl === undefined) return { state: "unlocked", items: [] };
    return { state: "unlocked", items: matchItems(this.require("page"), pageUrl).map(summarize) };
  }

  async totpFor(itemId: string): Promise<TotpCode> {
    const item = this.require("user").find((i) => i.id === itemId);
    if (item?.totp == null) throw new Error("Item has no TOTP secret");
    return generateTotp(item.totp, Date.now());
  }

  /**
   * What the editor is allowed to know about an entry.
   *
   * No password — only `hasPassword`, one bit, which is what the overwrite
   * confirmation is built from. A whitelist for the same reason `summarize`
   * is one: spreading a VaultItem and deleting fields would silently start
   * leaking whatever a future field adds.
   */
  detailFor(itemId: string): ItemDraftView {
    const item = this.require("user").find((i) => i.id === itemId);
    if (item === undefined) throw new Error("Item not found");
    return {
      id: item.id,
      name: item.name,
      username: item.username,
      uri: item.uris[0]?.uri ?? null,
      otherUriCount: Math.max(0, item.uris.length - 1),
      hasPassword: item.password !== null,
      editable: item.organizationId === null && !item.undecryptable,
    };
  }

  async createItem(draft: ItemDraft): Promise<void> {
    this.require("user");
    const userKey = this.session.userKey;
    if (userKey === null) throw new LockedError();

    const body = await encryptNewCipher(draft, userKey);
    await this.withAccessToken((token, settings) => createCipher(settings.serverUrl, token, body));
    this.supersedeSyncs();
    // A full sync rather than splicing the response into the cache: the cache
    // keeps one way of coming into existence, and one validator.
    await this.syncAttempt();
  }

  async updateItem(itemId: string, draft: ItemDraft): Promise<void> {
    const item = this.editableItem(itemId);
    const userKey = this.session.userKey;
    if (userKey === null) throw new LockedError();

    const raw = this.rawCipherFor(itemId);
    // The item's own key when it has one, the user key otherwise. Encrypting
    // an item that has its own key under the user key instead would leave it
    // permanently undecryptable.
    const cipherKey = await unwrapCipherKey(typeof raw.key === "string" ? raw.key : null, userKey);
    const body = await encryptUpdatedCipher(
      raw,
      draft,
      { uri: item.uris[0]?.uri ?? null },
      cipherKey,
      new Date().toISOString(),
    );

    await this.withAccessToken((token, settings) =>
      updateCipher(settings.serverUrl, token, itemId, body),
    );
    this.supersedeSyncs();
    await this.syncAttempt();
  }

  /** Moves an item to the trash. The web vault can restore it. */
  async deleteItem(itemId: string): Promise<void> {
    this.editableItem(itemId);
    await this.withAccessToken((token, settings) =>
      deleteCipher(settings.serverUrl, token, itemId),
    );
    this.supersedeSyncs();
    await this.syncAttempt();
  }

  /**
   * The item a write is about, or a refusal.
   *
   * An organization item is refused here and not only in the interface: the
   * popup is not a security boundary, and writing one needs an endpoint and a
   * collection this client never asks for.
   */
  private editableItem(itemId: string): VaultItem {
    const item = this.require("user").find((i) => i.id === itemId);
    if (item === undefined) throw new Error("Item not found");
    if (item.organizationId !== null) {
      throw new Error("This entry belongs to an organization. Change it in the web vault.");
    }
    if (item.undecryptable) {
      throw new Error("This entry could not be decrypted, so it cannot be changed.");
    }
    return item;
  }

  /**
   * The raw, still-encrypted cipher as the server last sent it.
   *
   * The update body is built from this rather than from a VaultItem, so every
   * field this client does not model survives a full-replace PUT. Re-parsed
   * from `cipherCache` rather than held in memory: the cache is the only copy
   * guaranteed to be what the server actually said.
   */
  private rawCipherFor(itemId: string): Record<string, unknown> {
    const unavailable = new Error("This entry cannot be changed until the next sync.");
    const cache = this.session.settings?.cipherCache;
    if (cache == null) throw unavailable;

    let parsed: unknown;
    try {
      parsed = JSON.parse(cache);
    } catch {
      throw unavailable;
    }
    if (typeof parsed !== "object" || parsed === null) throw unavailable;
    const ciphers: unknown = (parsed as Record<string, unknown>).ciphers;
    if (!Array.isArray(ciphers)) throw unavailable;

    for (const c of ciphers) {
      if (typeof c === "object" && c !== null && (c as Record<string, unknown>).id === itemId) {
        return { ...(c as Record<string, unknown>) };
      }
    }
    throw new Error("This entry is no longer in the vault. Sync and try again.");
  }

  /**
   * The entry a fill may send, after the guards every fill shares: the entry
   * exists, the tab's own URL is a fillable origin, and the entry matches
   * that URL. Used by both `fill` and `fillUsername`, so neither can drift
   * from the other.
   */
  private async fillableTarget(tabId: number, itemId: string): Promise<VaultItem> {
    const item = this.require("user").find((i) => i.id === itemId);
    if (item === undefined) throw new Error("Item not found");

    // Read the destination from the tab itself rather than trusting a URL
    // passed in the message. The caller does not get to tell us where the
    // credentials are going.
    const tab = await browser.tabs.get(tabId);
    const pageUrl = tab.url;
    if (pageUrl === undefined) throw new Error("Cannot determine the page URL");

    if (!isFillableOrigin(pageUrl)) {
      throw new Error(
        "Refusing to fill on an insecure page. This site is not using https, so " +
          "the credentials could be read in transit.",
      );
    }

    // Re-check that this entry actually belongs to the page we are about to
    // fill. The tab may have navigated since the popup listed its matches, and
    // without this a password for one site can be injected into another.
    if (!item.uris.some((u) => uriMatches(pageUrl, u))) {
      throw new Error(
        "This entry does not match the page that is currently open. The tab may " +
          "have navigated — reopen the list and pick again.",
      );
    }

    return item;
  }

  async fill(tabId: number, itemId: string): Promise<void> {
    const item = await this.fillableTarget(tabId, itemId);

    // `undecryptable === false` does not imply fillable: a login cipher can
    // legitimately have URIs and no password at all, and matchItems returns
    // it. Sending for one of those would report success for a fill that left
    // the password box empty. Refuse before anything is sent.
    //
    // It matters more now than it did when the content script was injected on
    // demand: an entry with no password still counts as a match, so it would
    // put a badge on the page and then do nothing when tapped.
    //
    // A null *username* is fine — username-less entries are normal, and the
    // content script skips that field.
    if (item.password === null) {
      throw new Error("This entry has no password to fill.");
    }

    // The content script is declared in the manifest and is already present on
    // every fillable origin, so there is nothing to inject. Injecting anyway
    // would load a second copy into the same isolated world and register a
    // second onMessage listener, filling twice per tap.
    await browser.tabs.sendMessage(tabId, {
      kind: "fill",
      username: item.username,
      password: item.password,
    });
  }

  /**
   * The identifier screen of an email-first login (F-1): fills the username
   * only. The message carries `password: null` whatever the entry holds, so
   * a page that has no password field yet never receives one.
   */
  async fillUsername(tabId: number, itemId: string): Promise<void> {
    const item = await this.fillableTarget(tabId, itemId);
    if (item.username === null) {
      throw new Error("This entry has no username to fill.");
    }
    await browser.tabs.sendMessage(tabId, {
      kind: "fill",
      username: item.username,
      password: null,
    });
  }
}
