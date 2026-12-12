"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { Check, Copy, Gift, RefreshCw, Sparkles, Ticket, Users, X } from "lucide-react";
import { CustomerAuthDialog } from "@/components/customer-auth-dialog";
import { useCustomerAccount } from "@/lib/customer-account";
import { ensureInboxToken } from "@/lib/customer-notification-copy";
import { formatINR } from "@/lib/domain";
import {
  GLOBAL_KEY,
  GLOBAL_SCOPE,
  clearGlobalSavedInviteCode,
  clearSavedInviteCode,
  clearSelectedRewardCode,
  isReferralCode,
  isReferralRewardCode,
  readGlobalSavedInviteCode,
  readGlobalSelectedRewardCode,
  readSavedInviteCode,
  readSelectedRewardCode,
  rewardTerms,
  saveGlobalInviteCode,
  saveGlobalReferralCode,
  saveInviteCode,
  saveReferralCode,
  saveSelectedRewardCode,
  type ReferralRewardDto,
  type ReferralScope,
  type ReferralSummary,
} from "@/lib/referral-core";

const PAIRED_MESSAGE = "Invites aren’t available for paired kitchens. This outlet is managed by its marketplace partner.";
const STATUS_LABEL: Record<ReferralRewardDto["status"], string> = {
  active: "Ready to use",
  redeemed: "Used",
  expired: "Expired",
  void: "Unavailable",
};

type ReferralTarget = { slug: string; name?: string | null };
type ReferralResponse = { status: number; data?: ReferralSummary; error?: string };
type AccountFetch = (path: string, init?: RequestInit & { mutating?: boolean }) => Promise<Response>;

interface ReferralContextValue {
  token: string | null;
  isOpen: boolean;
  target: ReferralTarget | null;
  openReferral: (slug?: string, name?: string | null) => void;
  closeReferral: () => void;
  selectedReward: (slug: string) => string;
  selectReward: (slug: string, code: string, scope: ReferralScope) => void;
  clearReward: (slug: string) => void;
}

const ReferralContext = createContext<ReferralContextValue | null>(null);

/**
 * Global invite surface. The device inbox token is minted once here (the same
 * anonymous identity notifications use); the API only ever receives it in a POST
 * body. Creating or rotating an invite requires a signed-in account, while the
 * friend's claim and reward codes remain browser-only capabilities.
 */
export function ReferralProvider({ children }: { children: ReactNode }) {
  const { status, accountFetch } = useCustomerAccount();
  const signedIn = status === "signedIn";
  const [token] = useState<string | null>(() =>
    typeof window === "undefined" ? null : ensureInboxToken(),
  );
  const [target, setTarget] = useState<ReferralTarget | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [reopenAfterSignIn, setReopenAfterSignIn] = useState(false);
  const [selected, setSelected] = useState<Record<string, string>>({});

  const openReferral = useCallback((slug?: string, name?: string | null) => {
    console.log('[Invite] openReferral called with slug:', slug);
    setTarget({ slug: slug?.trim() ?? "", name: name?.trim() || null });
    setReopenAfterSignIn(false);
    setIsOpen(true);
    console.log('[Invite] isOpen set to true');
  }, []);
  const closeReferral = useCallback(() => setIsOpen(false), []);
  const requestSignIn = useCallback(() => {
    setReopenAfterSignIn(true);
    setIsOpen(false);
    setAuthOpen(true);
  }, []);
  const closeSignIn = useCallback(() => {
    setAuthOpen(false);
    setReopenAfterSignIn(false);
  }, []);
  const handleSignedIn = useCallback(() => {
    setAuthOpen(false);
    if (reopenAfterSignIn) {
      setReopenAfterSignIn(false);
      setIsOpen(true);
    }
  }, [reopenAfterSignIn]);

  const selectedReward = useCallback(
    (slug: string) =>
      selected[slug]
      || readSelectedRewardCode(slug)
      || selected[GLOBAL_KEY]
      || readGlobalSelectedRewardCode(),
    [selected],
  );

  const selectReward = useCallback((slug: string, code: string, scope: ReferralScope) => {
    if (!isReferralRewardCode(code)) return;
    const normalized = code.trim().toUpperCase();
    const key = scope === GLOBAL_SCOPE ? GLOBAL_KEY : slug;
    if (!key) return;
    saveSelectedRewardCode(key, normalized);
    // Only one discount can be applied, so a new selection replaces the other.
    if (key === GLOBAL_KEY && slug) clearSelectedRewardCode(slug);
    if (key !== GLOBAL_KEY) clearSelectedRewardCode(GLOBAL_KEY);
    setSelected((current) => {
      const next = { ...current };
      for (const existing of Object.keys(next)) {
        if (existing !== key && (existing === GLOBAL_KEY || existing === slug)) delete next[existing];
      }
      next[key] = normalized;
      return next;
    });
  }, []);

  const clearReward = useCallback((slug: string) => {
    clearSelectedRewardCode(slug);
    clearSelectedRewardCode(GLOBAL_KEY);
    setSelected((current) => {
      const next = { ...current };
      delete next[slug];
      delete next[GLOBAL_KEY];
      return next;
    });
  }, []);

  const value = useMemo<ReferralContextValue>(
    () => ({
      token,
      isOpen,
      target,
      openReferral,
      closeReferral,
      selectedReward,
      selectReward,
      clearReward,
    }),
    [token, isOpen, target, openReferral, closeReferral, selectedReward, selectReward, clearReward],
  );

  return (
    <ReferralContext.Provider value={value}>
      {children}
      <ReferralPanel
        open={isOpen}
        target={target}
        token={token}
        signedIn={signedIn}
        accountFetch={accountFetch}
        onClose={closeReferral}
        onSignIn={requestSignIn}
        onSelectReward={(reward) => selectReward(target?.slug ?? "", reward.code, reward.scope)}
      />
      <CustomerAuthDialog
        open={authOpen}
        onClose={closeSignIn}
        onSignedIn={handleSignedIn}
        initialIntent="signin"
        title="Sign in to invite"
        message="Sign in to create and share your invite link."
      />
    </ReferralContext.Provider>
  );
}

export function useReferrals(): ReferralContextValue {
  const ctx = useContext(ReferralContext);
  if (!ctx) throw new Error("useReferrals must be used within ReferralProvider");
  return ctx;
}

/** Header trigger: a listing adds legacy rewards to the same global invite panel. */
export function ReferralHeaderButton({ labelled = false }: { labelled?: boolean }) {
  const { openReferral } = useReferrals();
  const pathname = usePathname();
  const match = pathname.match(/^\/restaurants\/([^/]+)/);
  const slug = match ? decodeURIComponent(match[1]) : "";
  return (
    <button
      type="button"
      onClick={(e) => {
        console.log('[Invite] Header button clicked, slug:', slug);
        e.preventDefault();
        try {
          openReferral(slug);
          console.log('[Invite] openReferral called successfully');
        } catch (err) {
          console.error('[Invite] Error calling openReferral:', err);
        }
      }}
      aria-label="Invite friends"
      className="press flex items-center gap-1.5 rounded-full border border-mint-400/25 bg-mint-500/8 px-3 py-2 text-sm font-semibold text-mint-300 transition-colors hover:bg-mint-500/15"
    >
      <Gift className="size-[17px] shrink-0" />
      {labelled && <span>Invite</span>}
    </button>
  );
}

/** Mobile profile banner; the header trigger still opens the panel everywhere. */
export function ReferralProfileBanner() {
  const { openReferral } = useReferrals();
  return (
    <section className="mt-5 md:hidden" aria-label="Invite friends">
      <button
        type="button"
        onClick={(e) => { e.preventDefault(); openReferral(); }}
        className="press flex w-full items-center gap-3 rounded-2xl border border-mint-400/20 bg-[radial-gradient(120%_140%_at_0%_0%,#12382d_0%,#111318_60%,#0b0b0f_100%)] p-4 text-left shadow-glow"
      >
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl bg-mint-500/12 text-mint-300">
          <Gift className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] font-bold uppercase tracking-[0.18em] text-mint-300">
            Share the good stuff
          </span>
          <span className="mt-1 block font-display text-base font-bold leading-tight text-cream-50">
            Invite a friend. Get ₹100 off.
          </span>
          <span className="mt-1 block text-[11px] leading-snug text-cream-400">
            {rewardTerms} Your reward appears after their first completed order.
          </span>
        </span>
        <Sparkles aria-hidden className="size-4 shrink-0 text-mint-300" />
      </button>
    </section>
  );
}

/** Captures `?ref=` without ever placing the raw token in a URL. */
export function ReferralLandingBanner({ slug }: { slug?: string }) {
  const [visible, setVisible] = useState(false);
  const kitchen = String(slug ?? "").trim();
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      const code = url.searchParams.get("ref");
      if (!isReferralCode(code)) return;
      // Opening your own invite link (common on mobile) must not record it as an
      // incoming referral. Strip it from the URL and leave storage untouched.
      const ownCodes = [readSavedInviteCode(kitchen), readGlobalSavedInviteCode()].filter(Boolean);
      if (ownCodes.includes(code.toLowerCase())) {
        url.searchParams.delete("ref");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
        return;
      }
      if (kitchen) saveReferralCode(kitchen, code);
      else saveGlobalReferralCode(code);
      url.searchParams.delete("ref");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      return;
    }
    /* eslint-disable react-hooks/set-state-in-effect */
    setVisible(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [kitchen]);
  if (!visible) return null;
  return (
    <div className="referral-landing-banner" role="status">
      <span className="referral-landing-spark" aria-hidden="true"><Sparkles size={20} /></span>
      <div>
        <strong>{kitchen ? "A friend invited you to this kitchen" : "A friend invited you"}</strong>
        <span>{kitchen ? "We’ll remember their invite when you order here." : "We’ll remember their invite for your first order."}</span>
      </div>
      <button className="referral-landing-dismiss" aria-label="Dismiss invite note" onClick={() => setVisible(false)}>
        <X size={16} />
      </button>
    </div>
  );
}

async function requestSummary(
  accountFetch: AccountFetch,
  token: string,
  restaurant: string,
  options: {
    create?: boolean;
    rotate?: boolean;
    code?: string;
    withRestaurant?: boolean;
  } = {},
): Promise<ReferralResponse> {
  const savedCode = options.code && isReferralCode(options.code) ? options.code : "";
  try {
    const response = await accountFetch("/api/referrals", {
      method: "POST",
      mutating: Boolean(options.create),
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        // Not a secret — it only picks the read/write abuse budget before parsing.
        "X-Referral-Intent": options.create ? "create" : "summary",
      },
      body: JSON.stringify({
        token,
        ...(restaurant && options.withRestaurant !== false ? { restaurant } : {}),
        ...(savedCode ? { code: savedCode } : {}),
        ...(options.rotate ? { rotate: true } : {}),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        status: response.status,
        error: typeof data.error === "string" ? data.error : undefined,
      };
    }
    return { status: response.status, data: data as ReferralSummary };
  } catch {
    return { status: 0, error: "Could not reach the invite service." };
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "soon";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * The panel shows a compact, single-line form. The full capability stays behind
 * the Copy button; a 64-character code does not belong sprawled across a card.
 */
function inviteSummary(link: string): string {
  try {
    const url = new URL(link, typeof window === "undefined" ? "https://crave.local" : window.location.origin);
    return `${url.host}${url.pathname}${url.search ? "?ref=…" : ""}`;
  } catch {
    return "Invite link ready";
  }
}

function ReferralPanel({
  open,
  target,
  token,
  signedIn,
  accountFetch,
  onClose,
  onSignIn,
  onSelectReward,
}: {
  open: boolean;
  target: ReferralTarget | null;
  token: string | null;
  signedIn: boolean;
  accountFetch: AccountFetch;
  onClose: () => void;
  onSignIn: () => void;
  onSelectReward: (reward: ReferralRewardDto) => void;
}) {
  const slug = target?.slug ?? "";
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const applySummary = useCallback((result: ReferralResponse, fallback: string) => {
    if (result.status === 409) {
      setError(PAIRED_MESSAGE);
      return;
    }
    if (!result.data) {
      setError(result.error || fallback);
      return;
    }
    setSummary(result.data);
    // Only the browser keeps the raw code; the server stores its SHA-256. A
    // legacy listing invite stays under its slug so it survives this update.
    // A signed-out browser never re-adopts an old invite capability.
    if (signedIn && result.data.invite) {
      if (result.data.invite.scope === GLOBAL_SCOPE || !slug) {
        saveGlobalInviteCode(result.data.invite.code);
        // A newly created global link wins over an old listing-scoped invite;
        // leaving the stale code would make the next open show the old link.
        if (slug) clearSavedInviteCode(slug);
      } else {
        saveInviteCode(slug, result.data.invite.code);
        clearGlobalSavedInviteCode();
      }
    } else {
      clearGlobalSavedInviteCode();
      if (slug) clearSavedInviteCode(slug);
    }
  }, [slug, signedIn]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    /* eslint-disable react-hooks/set-state-in-effect */
    setSummary(null);
    setError("");
    setNotice("");
    setCopied(false);
    setConfirmRotate(false);
    /* eslint-enable react-hooks/set-state-in-effect */
    if (!signedIn) {
      clearGlobalSavedInviteCode();
      if (slug) clearSavedInviteCode(slug);
    }
    // Token should always exist (ensureInboxToken generates one), but handle missing gracefully
    if (!token) {
      setLoading(false);
      setError("Unable to load invites. Please refresh and try again.");
      return;
    }
    setLoading(true);
    const savedCode = signedIn
      ? (slug ? readSavedInviteCode(slug) : "") || readGlobalSavedInviteCode()
      : "";
    void requestSummary(accountFetch, token, slug, { code: savedCode }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      applySummary(result, "Could not load your invites.");
    });
    return () => { cancelled = true; };
  }, [open, slug, token, signedIn, accountFetch, applySummary]);

  useEffect(() => { if (open) closeRef.current?.focus({ preventScroll: true }); }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  // If token is missing, show error instead of empty panel
  if (!token) {
    return (
      <div className="referral-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
        <section className="referral-panel" role="dialog" aria-modal="true" aria-labelledby="referral-heading">
          <div className="referral-panel-head">
            <div>
              <span className="eyebrow">SHARE THE GOOD STUFF</span>
              <h2 id="referral-heading">Invite your friends</h2>
            </div>
            <button className="icon-button" aria-label="Close invites" onClick={onClose}><X size={18} /></button>
          </div>
          <div className="referral-scroll">
            <div className="referral-error" role="alert">
              <span>Unable to load your invite token. Please refresh the page and try again.</span>
              <button type="button" onClick={() => window.location.reload()}>Refresh</button>
            </div>
            <p className="referral-footnote">Invites stay private to this browser. Sign in required to create one.</p>
          </div>
        </section>
      </div>
    );
  }

  const invite = summary?.invite;
  const rewards = summary?.rewards ?? [];

  function retry() {
    if (!token) return;
    setError("");
    setLoading(true);
    const savedCode = signedIn
      ? (slug ? readSavedInviteCode(slug) : "") || readGlobalSavedInviteCode()
      : "";
    void requestSummary(accountFetch, token, slug, { code: savedCode }).then((result) => {
      setLoading(false);
      applySummary(result, "Could not load your invites.");
    });
  }

  async function copyLink() {
    if (!invite?.link) return;
    try {
      const absolute = new URL(invite.link, window.location.origin).toString();
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      setNotice("Invite link copied.");
    } catch {
      setCopied(false);
      setNotice("Automatic copy isn’t available. Select the link and copy it manually.");
    }
  }

  async function createLink(rotate: boolean) {
    if (!signedIn) {
      onSignIn();
      return;
    }
    if (!token || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setConfirmRotate(false);
    // Creation never sends a restaurant: every new invite is customer-scoped.
    const created = await requestSummary(accountFetch, token, "", {
      create: true,
      rotate,
      code: readGlobalSavedInviteCode(),
      withRestaurant: false,
    });
    if (!created.data?.invite) {
      setBusy(false);
      applySummary(created, rotate ? "Could not create a new link." : "Could not create your invite link.");
      return;
    }
    // A listing visit still widens the view with legacy per-kitchen rewards.
    const refreshed = slug
      ? await requestSummary(accountFetch, token, slug, { code: created.data.invite.code })
      : created;
    setBusy(false);
    applySummary(refreshed, rotate ? "Could not create a new link." : "Could not create your invite link.");
    if (!refreshed.data?.invite) return;
    setCopied(false);
    setNotice(rotate ? "New link ready. The old link no longer works." : "Your invite link is ready to share.");
  }

  function applyReward(reward: ReferralRewardDto) {
    if (reward.status !== "active") return;
    onSelectReward(reward);
    onClose();
  }

  return (
    <div className="referral-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="referral-panel" role="dialog" aria-modal="true" aria-labelledby="referral-heading">
        <div className="referral-panel-head">
          <div>
            <span className="eyebrow">SHARE THE GOOD STUFF</span>
            <h2 id="referral-heading">Invite your friends</h2>
          </div>
          <button ref={closeRef} className="icon-button" aria-label="Close invites" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="referral-scroll">
          <div className="referral-hero">
            <span className="eyebrow">A LITTLE THANK YOU</span>
            <h3>Invite a friend. Get ₹100 off.</h3>
            <p>{rewardTerms} Your reward appears only after their first order is completed.</p>
            <span className="referral-hero-note">Sign in to create your link. No contact details are shared with friends.</span>
            <span className="referral-orb" aria-hidden="true">
              <span className="referral-orb-ring" />
              <span className="referral-orb-core"><Gift size={32} /></span>
              <Sparkles className="referral-orb-spark referral-orb-spark--one" size={18} />
              <Sparkles className="referral-orb-spark referral-orb-spark--two" size={13} />
            </span>
          </div>
          <p className="referral-status" role="status" aria-live="polite">{notice}</p>
          {!token ? (
            <div className="referral-notice" role="status">Getting your browser’s invite ready…</div>
          ) : (
            <>
              <div className="referral-section">
                <div className="referral-section-title"><span>YOUR INVITE LINK</span><small>One link to share anywhere</small></div>
                {!signedIn ? (
                  <>
                    <div className="referral-notice" role="status">
                      Sign in to create your invite link. Your friends’ claims stay private to this browser.
                    </div>
                    <div className="referral-create-row">
                      <button type="button" className="referral-btn-primary referral-create" onClick={onSignIn}>
                        <Users size={16} /> Sign in to invite
                      </button>
                    </div>
                  </>
                ) : loading && !invite ? (
                  <div className="referral-empty">Preparing your link…</div>
                ) : invite ? (
                  <div className="referral-link-row">
                    <div className="referral-link-value">
                      <span>Share this link</span>
                      <strong dir="ltr">{inviteSummary(invite.link)}</strong>
                      <small>Expires {formatDate(invite.expiresAt)}</small>
                    </div>
                    <button type="button" className="referral-copy" aria-label="Copy invite link" onClick={() => void copyLink()}>
                      {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                ) : (
                  <div className="referral-empty">
                    <strong>Your invite link is ready to make.</strong>
                    <span>Create one link, then share it with a friend.</span>
                  </div>
                )}
                {error && (
                  <div className="referral-error" role="alert">
                    <span>{error}</span>
                    <button type="button" onClick={retry}>Retry</button>
                  </div>
                )}
                {!signedIn ? null : invite && confirmRotate ? (
                  <div className="referral-confirm" role="group" aria-label="Confirm new invite link">
                    <div><strong>Create a new link?</strong><span>The old link will stop working straight away.</span></div>
                    <div className="referral-confirm-actions">
                      <button type="button" className="referral-btn-quiet" disabled={busy} onClick={() => setConfirmRotate(false)}>Keep old link</button>
                      <button type="button" className="referral-btn-primary" disabled={busy} onClick={() => void createLink(true)}>{busy ? "Replacing…" : "Yes, replace link"}</button>
                    </div>
                  </div>
                ) : invite ? (
                  <div className="referral-rotate-row">
                    <span>Prefer a fresh link?</span>
                    <button type="button" className="referral-btn-quiet" disabled={busy} onClick={() => setConfirmRotate(true)}><RefreshCw size={15} /> New link</button>
                  </div>
                ) : (
                  <div className="referral-create-row">
                    <button type="button" className="referral-btn-primary referral-create" disabled={busy || !!error} onClick={() => void createLink(false)}>
                      <Gift size={16} /> {busy ? "Creating…" : "Create your invite link"}
                    </button>
                  </div>
                )}
              </div>
              <div className="referral-stats">
                <div className="referral-stat"><span>Pending</span><strong>{summary?.pending ?? 0}</strong><small>Waiting for an order to finish</small></div>
                <div className="referral-stat"><span>Rewards earned</span><strong>{summary?.earned ?? 0}</strong><small><Users size={12} /> Yours to use on any future order</small></div>
              </div>
              <div className="referral-section">
                <div className="referral-section-title"><span>YOUR REWARDS</span><small>Tap an active reward to use it</small></div>
                {loading && !summary ? (
                  <div className="referral-empty">Loading rewards…</div>
                ) : rewards.length ? (
                  <div className="referral-ticket-list">
                    {rewards.map((reward) => (
                      <button
                        type="button"
                        key={reward.code}
                        className={`referral-ticket referral-ticket--${reward.status}`}
                        disabled={reward.status !== "active"}
                        aria-label={`${reward.status === "active" ? "Use" : "Unavailable"} reward ${reward.code}, ${formatINR(reward.amountCents)} off orders of ${formatINR(reward.minOrderCents)} or more`}
                        onClick={() => applyReward(reward)}
                      >
                        <span className="referral-ticket-stub"><Ticket size={18} /><small>REWARD</small></span>
                        <span className="referral-ticket-body">
                          <span className="referral-ticket-top">
                            <strong>{formatINR(reward.amountCents)} off {formatINR(reward.minOrderCents)}+</strong>
                            <span className={`referral-chip referral-chip--${reward.status}`}>{STATUS_LABEL[reward.status]}</span>
                          </span>
                          <code>{reward.code}</code>
                          <small>Valid until {formatDate(reward.expiresAt)}</small>
                          {reward.status === "redeemed" && reward.redeemedOrderId && <small>Used on an earlier order</small>}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="referral-empty referral-empty--ticket">
                    <span className="referral-empty-icon"><Ticket size={22} /></span>
                    <strong>No rewards yet</strong>
                    <p>When a friend completes their first order, your reward will appear here.</p>
                  </div>
                )}
              </div>
            </>
          )}
          <p className="referral-footnote">Invites stay private to this browser. Sign in required to create one.</p>
        </div>
      </section>
    </div>
  );
}
