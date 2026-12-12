"use client";

import { useCallback, useEffect, useState } from "react";
import { Gift, Sparkles } from "lucide-react";

import { ensureInboxToken } from "@/lib/customer-notification-copy";
import { cn, formatINR } from "@/lib/domain";
import { parseLoyaltyPoints, type LoyaltyCustomerView } from "@/lib/loyalty-core";

/**
 * Customer-facing rewards preview. This card never applies a discount itself:
 * it only chooses how many points to *ask* for. The bill route resolves the
 * balance/program caps and returns the points actually used, and createOrder
 * debits them again inside the order transaction.
 */
export function RewardsCard({
  restaurantSlug,
  signedIn,
  requestedPoints,
  onRequestedPoints,
  appliedPoints,
  appliedDiscountCents,
}: {
  restaurantSlug: string;
  signedIn: boolean;
  requestedPoints: number;
  onRequestedPoints: (points: number) => void;
  /** Points the server actually applied in the current authoritative preview. */
  appliedPoints: number;
  appliedDiscountCents: number;
}) {
  const key = `${restaurantSlug}|${signedIn ? "account" : "guest"}`;
  const [view, setView] = useState<LoyaltyCustomerView | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which request the last settled response belongs to; drives loading without effect-time state writes. */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn || !restaurantSlug) return;
    let cancelled = false;
    const params = new URLSearchParams({
      restaurant: restaurantSlug,
      token: ensureInboxToken(),
    });
    fetch(`/api/customer/loyalty?${params.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json()) as { ok?: boolean; loyalty?: LoyaltyCustomerView; error?: string };
        if (!res.ok || !body.ok || !body.loyalty) throw new Error(body.error ?? "Rewards unavailable");
        return body.loyalty;
      })
      .then((next) => {
        if (cancelled) return;
        setView(next);
        setError(null);
        setLoadedKey(key);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setView(null);
        setError(e instanceof Error ? e.message : "Rewards unavailable");
        setLoadedKey(key);
      });
    return () => {
      cancelled = true;
    };
  }, [key, restaurantSlug, signedIn]);

  const choose = useCallback(
    (raw: unknown) => {
      const points = parseLoyaltyPoints(raw);
      onRequestedPoints(points ?? 0);
    },
    [onRequestedPoints],
  );

  if (!signedIn) return null;

  // While a response for the current key is in flight, hide the previous
  // restaurant's balance rather than showing a stale wallet under this listing.
  const loading = loadedKey !== key;
  const currentView = loadedKey === key ? view : null;
  const currentError = loadedKey === key ? error : null;
  const balance = currentView?.balance ?? 0;
  const redeemable = Boolean(currentView?.redeemable) && balance > 0;
  const showResolved = requestedPoints > 0 && appliedPoints > 0;

  return (
    <section aria-labelledby="rewards-heading" className="glass rounded-3xl p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-gold-500/12 text-gold-300 ring-1 ring-inset ring-gold-400/20">
          <Gift className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="rewards-heading" className="font-display text-base font-bold text-cream-50">
            Rewards
          </h2>
          <p role="status" className="mt-0.5 text-xs text-cream-500">
            {loading
              ? "Checking your points…"
              : currentError
                ? "Rewards are unavailable for this kitchen right now."
                : currentView && !currentView.program.enabled
                  ? "Rewards are paused at this kitchen."
                  : balance > 0
                    ? `${balance} points with this kitchen · worth up to ${formatINR(currentView?.estimatedValueCents ?? 0)}`
                    : "Earn points when your order is completed."}
          </p>
        </div>
        <Sparkles className={cn("size-4 shrink-0 text-gold-300/70", !redeemable && "opacity-40")} />
      </div>

      {redeemable && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-gold-400/20 bg-gold-500/6 px-3 py-2.5">
          <label htmlFor="reward-points" className="min-w-0 flex-1 text-[13px] text-cream-200">
            Use points
            <span className="block text-[11px] text-cream-500">
              Up to {balance} available · final saving is recalculated on this bill
            </span>
          </label>
          <input
            id="reward-points"
            type="number"
            inputMode="numeric"
            min={0}
            max={balance}
            step={1}
            value={requestedPoints > 0 ? requestedPoints : ""}
            placeholder="0"
            onChange={(event) => choose(event.target.value)}
            className="w-20 rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-right text-sm text-cream-50 tabular-nums focus:border-gold-400/60 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => choose(balance)}
            className="press shrink-0 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-gold-300 hover:bg-gold-500/10"
          >
            Max
          </button>
        </div>
      )}

      {showResolved && (
        <p role="status" className="mt-2 text-[11px] text-mint-300">
          {appliedPoints} points applied · −{formatINR(appliedDiscountCents)} on this order
          {appliedPoints < requestedPoints ? ` (capped from ${requestedPoints} requested)` : ""}
        </p>
      )}
      {requestedPoints > 0 && !appliedPoints && !loading && (
        <p role="status" className="mt-2 text-[11px] text-cream-500">
          These points don&apos;t fit this bill yet — we&apos;ll use what qualifies.
        </p>
      )}
    </section>
  );
}
