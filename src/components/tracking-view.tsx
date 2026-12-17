"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  BadgeCheck,
  Ban,
  Bike,
  Check,
  ChefHat,
  Copy,
  House,
  MapPin,
  PartyPopper,
  Phone,
  ReceiptText,
  RefreshCcw,
  Star,
  Store,
  TriangleAlert,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { InvoiceLink } from "@/components/order-success";
import { RollingNumber } from "@/components/motion-primitives";
import { OrderSupport, OrderSupportFallback } from "@/components/order-support";
import { orderItemLineTotalCents } from "@/db/schema";
import { useCart } from "@/lib/cart";
import {
  CANCEL_REASONS,
  MAX_TIP_CENTS,
  parseScheduledFor,
  parseTipCents,
} from "@/lib/checkout-extras-core";
import { cn, formatDateTime, formatINR } from "@/lib/domain";
import {
  fetchOrderByTrackingToken,
  fetchPublicOrder,
  orderAuthHeaders,
  useDocumentVisible,
  useOrderPoll,
} from "@/lib/order-access";
import { MAX_REVIEW_CHARS } from "@/lib/order-feedback";
import { isOrderLive, type PublicOrder } from "@/lib/order-public";
import { MAX_MEDIA_BYTES, MAX_REVIEW_PHOTOS, parsePhotoIds } from "@/lib/media-core";
import { buildReorderLines, menuItemsFromPayload } from "@/lib/reorder-core";
import { useToast } from "@/lib/toast";

const REVIEW_PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";

/* Canonical Marketplace stage keys — always rendered from the server-provided
   `status.stages`, never re-derived in a component (Phase 5 mapping rule). */
const STAGE_ICONS: Record<string, LucideIcon> = {
  placed: ReceiptText,
  accepted: BadgeCheck,
  preparing: ChefHat,
  ready: Store,
  out_for_delivery: Bike,
  delivered: PartyPopper,
  cancelled: XCircle,
  rejected: Ban,
};

interface Pt {
  x: number;
  y: number;
}

type CancelState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "cancelled" }
  | { kind: "pending" }
  | { kind: "error"; message: string };

const CANCEL_LABELS: Record<(typeof CANCEL_REASONS)[number], string> = {
  changed_mind: "Changed my mind",
  ordered_by_mistake: "Ordered by mistake",
  delivery_too_late: "Delivery too late",
  other: "Other",
};

const REVIEW_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read that photo. Please try again."));
    reader.readAsDataURL(file);
  });
}

export function TrackingView({
  initialOrder,
  token,
  trackingToken,
  supportAccess = Boolean(token),
}: {
  initialOrder: PublicOrder;
  /**
   * The browser-held HMAC access token, when this browser placed the order.
   * Absence is fine when `supportAccess` came from a live session instead —
   * the server accepts either credential on the per-order routes.
   */
  token?: string;
  /** The Phase 6 bearer tracking token, when this screen arrived via it. */
  trackingToken?: string;
  /**
   * Whether THIS browser may act on the order — a token, or a server-verified
   * session. A shared tracking link on another device has neither, so it stays
   * read-only and is offered the contact fallback rather than chat.
   */
  supportAccess?: boolean;
}) {
  const [order, setOrder] = useState(initialOrder);
  const router = useRouter();
  const { toast } = useToast();
  const cart = useCart();
  const [cancel, setCancel] = useState<CancelState>({ kind: "idle" });
  const [cancelReason, setCancelReason] = useState("");
  const [reviewPhotos, setReviewPhotos] = useState<File[]>([]);
  const [reviewUploadError, setReviewUploadError] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewText, setReviewText] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewNotice, setReviewNotice] = useState("");
  const [codeCopied, setCodeCopied] = useState(false);

  const copyOrderCode = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(order.code);
      setCodeCopied(true);
      window.setTimeout(() => setCodeCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable; the code remains visible for manual copy.
    }
  }, [order.code]);

  /* Live polling — the engine behind status updates.
     Stops on its own once the order reaches a terminal stage, and while the tab
     is hidden; the interval is the only thing that had to keep running before. */
  const pollLoad = useCallback(
    () => trackingToken ? fetchOrderByTrackingToken(trackingToken) : fetchPublicOrder(order.code, token),
    [order.code, token, trackingToken],
  );
  const pollApply = useCallback((found: PublicOrder) => setOrder(found), []);
  useOrderPoll({ load: pollLoad, onData: pollApply, intervalMs: 4000, live: isOrderLive(order) });

  async function handleCancel() {
    if (!supportAccess) return;
    setCancel({ kind: "sending" });
    try {
      const reason = cancelReason;
      const res = await fetch(`/api/orders/${order.code}/cancel`, {
        method: "POST",
        headers: {
          ...orderAuthHeaders(token),
          ...(reason ? { "Content-Type": "application/json" } : {}),
        },
        ...(reason ? { body: JSON.stringify({ reason }) } : {}),
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        cancelled?: boolean;
        pending?: boolean;
        reason?: string;
        code?: string;
      } | null;
      if (data?.cancelled) {
        setCancel({ kind: "cancelled" });
      } else if (data?.pending) {
        setCancel({ kind: "pending" });
      } else {
        setCancel({ kind: "error", message: data?.reason ?? "Cancellation is not possible right now" });
      }
    } catch {
      setCancel({ kind: "error", message: "Something went wrong — please try again" });
    }
  }

  function onReviewFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []);
    const accepted = picked
      .filter((file) => REVIEW_IMAGE_TYPES.has(file.type) && file.size <= MAX_MEDIA_BYTES)
      .slice(0, MAX_REVIEW_PHOTOS - reviewPhotos.length);
    if (accepted.length) setReviewPhotos((current) => [...current, ...accepted].slice(0, MAX_REVIEW_PHOTOS));
    if (accepted.length !== picked.length) {
      setReviewUploadError(`Use JPEG, PNG or WebP images under 2 MB (max ${MAX_REVIEW_PHOTOS} photos).`);
    } else {
      setReviewUploadError("");
    }
    event.target.value = "";
  }

  async function uploadReviewPhotos(): Promise<number[]> {
    const ids: number[] = [];
    for (const file of reviewPhotos.slice(0, MAX_REVIEW_PHOTOS)) {
      const dataBase64 = await readFileAsBase64(file);
      const res = await fetch("/api/media", {
        method: "POST",
        headers: { ...orderAuthHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "review", code: order.code, contentType: file.type, dataBase64 }),
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        id?: number;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || typeof data.id !== "number") {
        throw new Error(data?.error ?? "Could not upload your photo. Please try again.");
      }
      ids.push(data.id);
    }
    return parsePhotoIds(ids);
  }

  async function reorder() {
    const href = `/restaurants/${encodeURIComponent(order.restaurantSlug)}`;
    try {
      const res = await fetch(`/api/restaurants/${encodeURIComponent(order.restaurantSlug)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        router.push(href);
        return;
      }
      const items = menuItemsFromPayload(await res.json().catch(() => null));
      if (items.length === 0) {
        router.push(href);
        return;
      }
      const result = buildReorderLines(order, items);
      const requested = result.lines.reduce((sum, line) => sum + line.quantity, 0);
      if (result.lines.length === 0) {
        toast("Nothing from that order is available now", { sub: "Opening the menu instead", kind: "error" });
        router.push(href);
        return;
      }
      let added = 0;
      for (const line of result.lines) {
        for (let unit = 0; unit < line.quantity && added < 50; unit += 1) {
          if (!cart.add(line, order.restaurantSlug, order.restaurantName)) break;
          added += 1;
        }
      }
      if (added === 0) {
        toast("Your cart holds another kitchen", {
          sub: "Choose Replace in the cart prompt, then try again",
          kind: "error",
        });
        router.push(href);
        return;
      }
      toast(
        added < requested ? "Some items could not be added" : result.changed ? "Added using today's menu" : "Order added to cart",
        {
          sub: result.unavailableNames.length
            ? `${result.unavailableNames.slice(0, 2).join(", ")}${result.unavailableNames.length > 2 ? " and more" : ""} unavailable`
            : undefined,
          kind: added < requested ? "error" : "info",
        },
      );
      router.push(href);
    } catch {
      router.push(href);
    }
  }

  function openReview() {
    // Seed the form from the saved review so "View review" is truthful and a
    // duplicate submit can still report the original rating back to the user.
    setReviewRating(order.feedback?.rating ?? 0);
    setReviewText(order.feedback?.review ?? "");
    setReviewPhotos([]);
    setReviewUploadError("");
    setReviewError("");
    setReviewNotice("");
    setReviewOpen(true);
  }

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supportAccess) return;
    if (!reviewRating) {
      setReviewError("Choose a star rating first, then send your review.");
      return;
    }
    setReviewBusy(true);
    setReviewError("");
    setReviewNotice("");
    try {
      const photoIds = await uploadReviewPhotos();
      const res = await fetch(`/api/orders/${encodeURIComponent(order.code)}/review`, {
        method: "POST",
        headers: { ...orderAuthHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({ rating: reviewRating, review: reviewText, photoIds }),
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        alreadySubmitted?: boolean;
        feedback?: PublicOrder["feedback"];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.feedback) {
        throw new Error(data?.error ?? "Could not save your review. Please try again.");
      }
      const savedFeedback = data.feedback;
      setOrder((current) => ({
        ...current,
        feedback: savedFeedback,
        reviewPhotoIds: photoIds.length ? photoIds : current.reviewPhotoIds ?? [],
      }));
      setReviewPhotos([]);
      setReviewNotice(
        data.alreadySubmitted
          ? "You already rated this order — here is what you saved."
          : "Thanks! Your rating and review have been saved.",
      );
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : "Could not save your review. Please try again.");
    } finally {
      setReviewBusy(false);
    }
  }

  const s = order.status;
  const isPickup = order.fulfilment === "pickup";
  const etaMin = Math.max(1, Math.ceil(s.etaSeconds / 60));
  const settled = s.stageKey === "cancelled" || s.stageKey === "rejected";
  /**
   * The Marketplace could not hand this order to the kitchen — the POS
   * delivery journal gave up. Distinct from cancelled/rejected: the restaurant
   * never saw the order at all, so there is no kitchen-side cancellation to
   * report and, if the payment was captured, money is owed back.
   */
  const neverDelivered = order.posDeliveryStatus === "FAILED" && !s.delivered;
  const mainline = Array.isArray(s.stages) ? s.stages : [];
  const terminal = settled ? s : null;
  const steps = terminal ? [...mainline, terminal] : mainline;
  const currentIndex = terminal
    ? s.stageIndex
    : (steps.filter((st) => st.delivered).at(-1)?.stageIndex ?? -1);
  /** No live pulse, no ETA, no courier animation once the order is unreachable.
      Also the poller's own stop condition, so the two can never disagree. */
  const inFlight = isOrderLive(order);
  const refunded = order.paymentStatus === "REFUNDED" || order.paymentStatus === "REFUND_PENDING";

  return (
    <div className="mx-auto max-w-6xl px-4 pb-12 pt-6 md:px-6 md:pt-9">
      {/* header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.22em] text-ember-400">
            {inFlight && (
              <span className="relative flex size-2">
                <span className="animate-dot-ping absolute inline-flex h-full w-full rounded-full bg-ember-400" />
                <span className="relative inline-flex size-2 rounded-full bg-ember-400" />
              </span>
            )}
            {s.delivered ? "Completed" : settled || neverDelivered ? "Closed" : "Live tracking"}
          </p>
          <h1 className="mt-1.5 font-display text-3xl font-bold tracking-tight text-cream-50 md:text-4xl">
            {s.delivered ? (
              isPickup ? (
                <>
                  Collected<span className="text-gradient">.</span> Enjoy
                </>
              ) : (
                <>
                  Delivered<span className="text-gradient">.</span> Enjoy
                </>
              )
            ) : neverDelivered ? (
              <>
                We couldn&rsquo;t reach{" "}
                <span className="text-gradient">{order.restaurantName}</span>
              </>
            ) : s.stageKey === "cancelled" ? (
              <>
                Order cancelled<span className="text-gradient">.</span>
              </>
            ) : s.stageKey === "rejected" ? (
              <>
                Order rejected<span className="text-gradient">.</span>
              </>
            ) : isPickup ? (
              s.etaSeconds > 0 ? (
                <>
                  Ready in{" "}
                  <span className="text-gradient-flow">
                    <RollingNumber value={etaMin} className="font-display" /> min
                  </span>
                </>
              ) : (
                <>
                  Ready for pickup<span className="text-gradient">.</span>
                </>
              )
            ) : (
              <>
                Arriving in{" "}
                <span className="text-gradient-flow">
                  <RollingNumber value={etaMin} className="font-display" /> min
                </span>
              </>
            )}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-cream-500">
            <button
              type="button"
              onClick={() => void copyOrderCode()}
              className="inline-flex items-center gap-1.5 rounded-md font-mono font-semibold uppercase text-cream-300 transition-colors hover:text-cream-100"
              aria-label={codeCopied ? "Order code copied" : `Copy order code ${order.code}`}
              title={codeCopied ? "Copied" : "Copy order code"}
            >
              {order.code}
              {codeCopied ? <Check className="size-3.5 text-mint-400" /> : <Copy className="size-3.5 text-cream-500" />}
            </button>
            <span>· {order.restaurantName}</span>
          </p>
        </div>

        {(inFlight || s.statusUpdatedAt) && (
          <div className="glass rounded-2xl px-4 py-3">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cream-500">
              {inFlight ? "Current status" : "Last update"}
            </p>
            <p
              key={s.stageKey}
              className={cn(
                "mt-0.5 font-display text-base font-bold",
                inFlight ? "animate-jelly text-ember-300" : "text-cream-200",
              )}
            >
              {s.stageLabel}
            </p>
            {s.statusUpdatedAt && (
              <p className="mt-0.5 text-[11px] text-cream-500">
                Updated {formatDateTime(s.statusUpdatedAt)}
              </p>
            )}
          </div>
        )}
      </header>

      {neverDelivered && (
        <div className="mt-6 rounded-3xl border border-chili-500/30 bg-chili-500/8 p-5 md:p-6">
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <TriangleAlert className="size-4 text-chili-400" /> This order never reached the kitchen
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-cream-400">
            We were unable to hand this order to {order.restaurantName}, so it has not been
            prepared and no rider has been assigned. Nothing is being cooked.
          </p>
          <p className="mt-2 text-sm leading-relaxed text-cream-300">
            {order.paymentMethod === "cod" ? (
              <>No payment was taken, so there is nothing to return.</>
            ) : refunded ? (
              <>
                Your payment of{" "}
                <span className="font-semibold text-cream-50">
                  {formatINR(order.totalCents)}
                </span>{" "}
                is on its way back to your original payment method. Banks usually take a few
                working days to post it.
              </>
            ) : (
              <>
                We have started a refund of{" "}
                <span className="font-semibold text-cream-50">{formatINR(order.totalCents)}</span>{" "}
                to your original payment method. It usually reaches your account within a few
                working days.
              </>
            )}
          </p>
        </div>
      )}

      <div className="mt-7 grid gap-6 lg:grid-cols-[1.15fr_1fr]">
        {/* courier map — hidden when the order never reached the restaurant, since
            an animated rider would be a fiction; pickup orders show collection
            details instead of a rider-to-home route */}
        {!neverDelivered && (isPickup ? <PickupPanel order={order} /> : <CourierMap order={order} />)}

        {/* timeline + summary */}
        <div className="space-y-6">
          <div className="glass rounded-3xl p-5 md:p-6">
            <h2 className="mb-5 font-display text-base font-bold text-cream-50">Order journey</h2>
            <ol className="relative">
              {steps.map((step) => {
                const done = step.delivered || terminal?.stageKey === step.stageKey;
                const current = step.stageIndex === currentIndex;
                const Icon = STAGE_ICONS[step.stageKey] ?? ReceiptText;
                return (
                  <li key={step.stageKey} className="relative flex gap-4 pb-6 last:pb-0">
                    {steps.indexOf(step) < steps.length - 1 && (
                      <span
                        aria-hidden
                        className={cn(
                          "absolute left-[17px] top-9 h-[calc(100%-28px)] w-0.5 origin-top rounded-full transition-all duration-700",
                          done
                            ? "scale-y-100 bg-gradient-to-b from-mint-400 to-mint-500/60"
                            : "scale-y-0 bg-white/10",
                        )}
                      />
                    )}
                    <span
                      key={current ? s.stageKey : "static"}
                      className={cn(
                        "relative z-10 grid size-9 shrink-0 place-items-center rounded-full transition-all duration-500",
                        done
                          ? terminal?.stageKey === step.stageKey
                            ? "bg-gradient-to-b from-chili-400 to-red-700 text-white"
                            : "bg-mint-500 text-emerald-950"
                          : current
                            ? "animate-jelly bg-gradient-to-b from-ember-400 to-chili-600 text-white shadow-glow"
                            : "bg-white/6 text-cream-600",
                      )}
                    >
                      {current && inFlight && (
                        <span className="animate-ripple absolute inset-0 rounded-full border border-ember-400/60" />
                      )}
                      <Icon className="size-4" strokeWidth={done || current ? 2.4 : 2} />
                    </span>
                    <div className="min-w-0 pt-0.5">
                      <p
                        className={cn(
                          "text-sm font-bold transition-colors duration-500",
                          current ? "text-cream-50" : done ? "text-cream-200" : "text-cream-600",
                        )}
                      >
                        {step.stageLabel}
                      </p>
                      <p
                        className={cn(
                          "text-xs transition-colors duration-500",
                          current ? "text-cream-400" : "text-cream-600",
                        )}
                      >
                        {current ? step.stageSub : done ? "Done" : "Upcoming"}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* cancel order - not offered once the order never reached the kitchen,
              where there is nothing to cancel and a refund is already under way.
              Also not offered on a shared tracking link: cancelling needs this
              browser's token or session, not the widely-shared tracking URL. */}
          {inFlight && cancel.kind !== "cancelled" && supportAccess && (
            <CancelCard
              state={cancel}
              disabled={!s.cancellable}
              reason={s.cancelReason}
              selectedReason={cancelReason}
              onReasonChange={setCancelReason}
              onCancel={handleCancel}
            />
          )}
          {(cancel.kind === "cancelled" || s.stageKey === "cancelled") && (
            <div className="animate-pop-in rounded-3xl bg-gradient-to-br from-chili-400/15 to-transparent p-5 ring-1 ring-chili-400/25">
              <p className="flex items-center gap-2 font-display text-base font-bold text-chili-300">
                <XCircle className="size-5" /> Cancellation confirmed
              </p>
              <p className="mt-1 text-sm leading-relaxed text-cream-400">
                Your order has been cancelled. Any payment will be refunded back to your original method.
              </p>
            </div>
          )}

          {/* rider card */}
          {s.stageKey === "out_for_delivery" && (
            <div className="animate-pop-in glass rounded-3xl p-5">
              <div className="flex items-center gap-3.5">
                <span className="relative grid size-12 place-items-center rounded-2xl bg-gradient-to-b from-ember-400/30 to-chili-600/20 text-ember-300 ring-1 ring-ember-400/30">
                  <Bike className="size-6" />
                  <span className="absolute -right-1 -top-1 flex size-3.5">
                    <span className="animate-dot-ping absolute inline-flex h-full w-full rounded-full bg-mint-400" />
                    <span className="relative inline-flex size-3.5 rounded-full border-2 border-void bg-mint-400" />
                  </span>
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-cream-50">{order.riderName ?? "Your rider"}</p>
                  <p className="text-xs text-cream-500">Your delivery partner · en route</p>
                </div>
                <button
                  type="button"
                  aria-label={`Call ${order.riderName ?? "your rider"}`}
                  className="press glass-strong grid size-10 place-items-center rounded-full text-mint-400 transition-colors hover:bg-white/15"
                >
                  <Phone className="size-4" />
                </button>
              </div>
            </div>
          )}

          {/* delivered celebration */}
          {s.delivered && (
            <div className="animate-pop-in rounded-3xl bg-gradient-to-br from-mint-400/15 to-transparent p-5 ring-1 ring-mint-400/25">
              <p className="flex items-center gap-2 font-display text-base font-bold text-mint-400">
                <PartyPopper className="size-5" /> Bon appétit
              </p>
              <p className="mt-1 text-sm leading-relaxed text-cream-400">
                Hope it hits the spot. Rate your meal or fire up a reorder.
              </p>
              {order.loyaltyPointsEarned > 0 && (
                <p className="mt-1 text-sm text-mint-300">
                  You earned {order.loyaltyPointsEarned} reward points.
                </p>
              )}
              {order.feedback?.feedbackAt && (
                <div className="mt-3 rounded-2xl bg-white/[0.05] p-3 text-xs text-cream-400">
                  <div className="flex items-center gap-1 text-ember-300" aria-label={`${order.feedback.rating ?? 0} out of 5 stars`}>
                    {Array.from({ length: 5 }, (_, index) => (
                      <Star
                        key={index}
                        className="size-3.5"
                        fill={index < (order.feedback?.rating ?? 0) ? "currentColor" : "none"}
                      />
                    ))}
                    <span className="ml-1 font-semibold text-cream-200">Thanks for sharing.</span>
                  </div>
                  {order.feedback.review && <p className="mt-1.5 leading-relaxed">“{order.feedback.review}”</p>}
                  <ReviewPhotos photoIds={order.reviewPhotoIds ?? []} />
                  {order.feedback.merchantResponse && (
                    <p className="mt-1.5 leading-relaxed">
                      <span className="font-semibold text-mint-400">The kitchen replied:</span>{" "}
                      {order.feedback.merchantResponse}
                    </p>
                  )}
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2.5">
                <Link
                  href={`/restaurants/${order.restaurantSlug}`}
                  onClick={(event) => {
                    event.preventDefault();
                    void reorder();
                  }}
                  className="press flex items-center gap-1.5 rounded-xl bg-mint-500 px-4 py-2.5 text-sm font-bold text-emerald-950"
                >
                  <RefreshCcw className="size-4" /> Reorder
                </Link>
                {/* A shared tracking link is read-only: only this browser's
                    token or session authorises a review. */}
                {supportAccess && (
                  <button
                    type="button"
                    onClick={openReview}
                    className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-4 py-2.5 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
                  >
                    <Star className="size-4" /> {order.feedback?.feedbackAt ? "View review" : "Rate meal"}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* summary */}
          <div className="glass rounded-3xl p-5 md:p-6">
            <h2 className="font-display text-base font-bold text-cream-50">Order summary</h2>
            <ul className="mt-4 space-y-2.5 text-sm">
              {order.items.map((i) => (
                <li key={i.menuItemId} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-cream-300">
                      <span className="font-semibold text-cream-500">{i.quantity}×</span> {i.name}
                    </span>
                    {i.modifiers?.length ? (
                      <span className="mt-0.5 block truncate text-xs text-cream-500">
                        {i.modifiers
                          .map((m) => `${m.quantity > 1 ? `${m.quantity}× ` : ""}${m.name}`)
                          .join(", ")}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-cream-50 tabular-nums">
                    {formatINR(orderItemLineTotalCents(i))}
                  </span>
                </li>
              ))}
            </ul>
            <dl className="mt-4 space-y-2 border-t border-white/10 pt-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-cream-500">Item total</dt>
                <dd className="text-cream-50 tabular-nums">{formatINR(order.subtotalCents)}</dd>
              </div>
              {order.discountCents > 0 && (
                <div className="flex justify-between text-mint-400">
                  <dt>{order.offerCode ? `Offer ${order.offerCode}` : "Restaurant offer"}</dt>
                  <dd className="tabular-nums">−{formatINR(order.discountCents)}</dd>
                </div>
              )}
              {order.loyaltyDiscountCents > 0 && (
                <div className="flex justify-between text-mint-400">
                  <dt>Reward points</dt>
                  <dd className="tabular-nums">−{formatINR(order.loyaltyDiscountCents)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-cream-500">Delivery</dt>
                <dd className="tabular-nums">
                  {order.deliveryFeeCents === 0 ? <span className="text-mint-400">FREE</span> : formatINR(order.deliveryFeeCents)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-cream-500">Platform fee</dt>
                <dd className="text-cream-50 tabular-nums">{formatINR(order.platformFeeCents)}</dd>
              </div>
              {typeof order.tipCents === "number" &&
                order.tipCents > 0 &&
                order.tipCents <= MAX_TIP_CENTS &&
                parseTipCents(order.tipCents).ok && (
                  <div className="flex justify-between text-mint-400">
                    <dt>Tip for the team</dt>
                    <dd className="tabular-nums">{formatINR(order.tipCents)}</dd>
                  </div>
                )}
              <div className="flex justify-between border-t border-white/10 pt-3 font-display text-base font-bold">
                <dt className="text-cream-50">{paymentLine(order)}</dt>
                <dd className="text-cream-50 tabular-nums">{formatINR(order.totalCents)}</dd>
              </div>
            </dl>
            {order.scheduledFor && parseScheduledFor(order.scheduledFor, new Date(0)).ok && (
              <p className="mt-3 flex items-center gap-2 rounded-xl bg-white/[0.04] px-3.5 py-2.5 text-xs text-cream-400">
                <ReceiptText className="size-3.5 shrink-0 text-ember-400" />
                Scheduled for {formatDateTime(order.scheduledFor)}
              </p>
            )}
            <div className="mt-4 flex items-start gap-2 rounded-2xl bg-white/[0.04] px-3.5 py-3 text-xs text-cream-400">
              {isPickup ? (
                <>
                  <Store className="mt-0.5 size-3.5 shrink-0 text-ember-400" />
                  <span>
                    <span className="font-semibold text-cream-200">Collect from {order.restaurantName}</span>
                    {order.restaurantLocality ? ` — ${order.restaurantLocality}` : ""}
                  </span>
                </>
              ) : (
                <>
                  <House className="mt-0.5 size-3.5 shrink-0 text-ember-400" />
                  <span>
                    <span className="font-semibold text-cream-200">{order.addressLabel}</span> — {order.addressText}
                  </span>
                </>
              )}
            </div>
            {token && (
              <div className="mt-3 border-t border-white/8 pt-3">
                <InvoiceLink code={order.code} token={token} />
              </div>
            )}
          </div>

          {/* A shared tracking link has neither a token nor a bound session, so
              chat cannot be offered. Show the contact route with the code
              prefilled instead; a session-only browser gets the real chat. */}
          {supportAccess ? (
            <OrderSupport code={order.code} token={token} />
          ) : (
            <OrderSupportFallback code={order.code} />
          )}
        </div>
      </div>

      {reviewOpen && (
        <div role="dialog" aria-modal="true" aria-label="Rate your meal" className="fixed inset-0 z-[90]">
          <button
            type="button"
            aria-label="Close review"
            onClick={() => setReviewOpen(false)}
            className="animate-overlay-in absolute inset-0 cursor-default bg-black/65 backdrop-blur-sm"
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
            <div className="glass-strong animate-sheet-up pointer-events-auto w-full max-w-md rounded-3xl p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-cream-50">
                    {order.feedback?.feedbackAt ? "Your review" : "Rate your meal"}
                  </h2>
                  <p className="mt-1 text-xs text-cream-500">{order.restaurantName}</p>
                </div>
                <button
                  type="button"
                  aria-label="Close review"
                  onClick={() => setReviewOpen(false)}
                  className="press glass grid size-9 shrink-0 place-items-center rounded-full text-cream-400 transition-colors hover:text-cream-50"
                >
                  <X className="size-4" />
                </button>
              </div>

              {order.feedback?.feedbackAt ? (
                <div className="mt-5">
                  <div className="flex items-center gap-1 text-ember-300" aria-label={`${order.feedback.rating ?? 0} out of 5 stars`}>
                    {Array.from({ length: 5 }, (_, index) => (
                      <Star
                        key={index}
                        className="size-5"
                        fill={index < (order.feedback?.rating ?? 0) ? "currentColor" : "none"}
                      />
                    ))}
                  </div>
                  {order.feedback.review && (
                    <p className="mt-3 text-sm leading-relaxed text-cream-300">“{order.feedback.review}”</p>
                  )}
                  {order.reviewPhotoIds && order.reviewPhotoIds.length > 0 && (
                    <ReviewPhotos photoIds={order.reviewPhotoIds} />
                  )}
                  {order.feedback.merchantResponse && (
                    <p className="mt-3 rounded-2xl bg-white/[0.05] p-3 text-sm leading-relaxed text-cream-400">
                      <span className="font-semibold text-mint-400">The kitchen replied:</span>{" "}
                      {order.feedback.merchantResponse}
                    </p>
                  )}
                  {reviewNotice && <p role="status" className="mt-3 text-sm text-mint-400">{reviewNotice}</p>}
                  <button
                    type="button"
                    onClick={() => setReviewOpen(false)}
                    className="press mt-5 w-full rounded-xl bg-white/8 py-2.5 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
                  >
                    Done
                  </button>
                </div>
              ) : (
                <form onSubmit={submitReview} className="mt-5">
                  <div className="flex items-center gap-2" role="group" aria-label="Rating from 1 to 5 stars">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-label={`${value} star${value === 1 ? "" : "s"}`}
                        aria-pressed={value === reviewRating}
                        onClick={() => { setReviewRating(value); setReviewError(""); }}
                        className={cn(
                          "press grid size-10 place-items-center rounded-full transition-colors",
                          value <= reviewRating
                            ? "bg-ember-400/20 text-ember-300 ring-1 ring-ember-400/40"
                            : "bg-white/6 text-cream-600 hover:text-cream-300",
                        )}
                      >
                        <Star className="size-5" fill={value <= reviewRating ? "currentColor" : "none"} />
                      </button>
                    ))}
                  </div>
                  <p aria-live="polite" className="mt-2 text-xs text-cream-500">
                    {reviewRating
                      ? `${reviewRating} of 5 · ${["", "Poor", "Fair", "Good", "Great", "Excellent"][reviewRating]}`
                      : "Select a star rating"}
                  </p>
                  <label htmlFor="order-review-text" className="mt-4 block text-xs font-semibold text-cream-300">
                    Anything else you&apos;d like them to know? <span className="font-normal text-cream-600">(optional)</span>
                  </label>
                  <textarea
                    id="order-review-text"
                    rows={3}
                    maxLength={MAX_REVIEW_CHARS}
                    value={reviewText}
                    onChange={(event) => setReviewText(event.target.value)}
                    placeholder="Tell the kitchen what worked and what didn’t."
                    className="mt-2 w-full resize-none rounded-2xl border border-white/10 bg-white/[0.04] px-3.5 py-3 text-sm text-cream-100 placeholder:text-cream-600 focus:border-ember-400/50 focus:outline-none"
                  />
                  <div className="mt-4">
                    <label htmlFor="review-photos" className="block text-xs font-semibold text-cream-300">
                      Add a photo <span className="font-normal text-cream-600">(optional, up to {MAX_REVIEW_PHOTOS})</span>
                    </label>
                    <input
                      id="review-photos"
                      type="file"
                      accept={REVIEW_PHOTO_ACCEPT}
                      multiple
                      onChange={onReviewFiles}
                      disabled={reviewBusy || reviewPhotos.length >= MAX_REVIEW_PHOTOS}
                      className="mt-2 block w-full text-xs text-cream-400 file:mr-3 file:rounded-lg file:border-0 file:bg-white/8 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-cream-200 hover:file:bg-white/12 disabled:opacity-50"
                    />
                    {reviewPhotos.length > 0 && (
                      <ul className="mt-2 flex flex-wrap gap-2">
                        {reviewPhotos.map((file, index) => (
                          <li key={`${file.name}-${index}`} className="flex items-center gap-1.5 rounded-lg bg-white/6 px-2.5 py-1.5 text-[11px] text-cream-300">
                            <span className="max-w-32 truncate">{file.name}</span>
                            <button
                              type="button"
                              aria-label={`Remove ${file.name}`}
                              onClick={() => setReviewPhotos((current) => current.filter((_, i) => i !== index))}
                              className="text-cream-500 transition-colors hover:text-chili-300"
                            >
                              <X className="size-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {reviewUploadError && <p role="alert" className="mt-2 text-xs text-chili-300">{reviewUploadError}</p>}
                  </div>
                  {reviewError && <p role="alert" className="mt-2 text-sm text-chili-300">{reviewError}</p>}
                  {reviewNotice && <p role="status" className="mt-2 text-sm text-mint-400">{reviewNotice}</p>}
                  <button
                    type="submit"
                    disabled={reviewBusy || !reviewRating}
                    className="press mt-5 w-full rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 py-3 text-sm font-bold text-white transition-opacity disabled:opacity-50"
                  >
                    {reviewBusy ? "Saving your review…" : "Rate meal"}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ review photos ---------------------------- */

function ReviewPhotos({ photoIds }: { photoIds: number[] }) {
  const ids = parsePhotoIds(photoIds);
  if (ids.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2" aria-label="Review photos">
      {ids.map((id) => (
        <Image
          key={id}
          src={`/api/media/${id}`}
          alt="Photo from this review"
          width={72}
          height={72}
          unoptimized
          className="size-16 rounded-xl object-cover ring-1 ring-white/10"
        />
      ))}
    </div>
  );
}

/* ------------------------------ cancel card ------------------------------ */

/**
 * The total line must never claim money that was not taken. An order awaiting
 * payment says so, and says who collects it.
 */
function paymentLine(order: PublicOrder): string {
  const method = order.paymentMethod.toUpperCase();
  const status = order.paymentStatus.toUpperCase();
  if (status === "PAID" || status === "CAPTURED") return `Paid via ${method}`;
  if (status === "REFUNDED") return `Refunded · ${method}`;
  if (status === "FAILED") return `Payment failed · ${method}`;
  if (method === "COD") return "Cash due on delivery";
  return "Payment pending";
}

function CancelCard({
  state,
  disabled,
  reason,
  selectedReason,
  onReasonChange,
  onCancel,
}: {
  state: CancelState;
  disabled: boolean;
  reason: string | null;
  selectedReason: string;
  onReasonChange: (reason: string) => void;
  onCancel: () => void;
}) {
  if (state.kind === "pending") {
    return (
      <div className="animate-pop-in glass rounded-3xl p-5">
        <p className="flex items-center gap-2 font-display text-base font-bold text-ember-300">
          <Ban className="size-5" /> Cancellation requested
        </p>
        <p className="mt-1 text-sm leading-relaxed text-cream-400">
          We&apos;ve forwarded your request to the restaurant. It&apos;s normally confirmed within a minute —
          keep this page open and we&apos;ll update it automatically.
        </p>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="animate-pop-in glass rounded-3xl p-5 ring-1 ring-chili-400/30">
        <p className="flex items-center gap-2 font-display text-base font-bold text-chili-300">
          <XCircle className="size-5" /> Couldn&apos;t cancel
        </p>
        <p className="mt-1 text-sm leading-relaxed text-cream-400">{state.message}</p>
        <button
          type="button"
          onClick={onCancel}
          className="press mt-3 rounded-xl bg-white/8 px-4 py-2 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="glass rounded-3xl p-5">
      <p className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
        <Ban className="size-5 text-chili-400" /> Changed your mind?
      </p>
      <p className="mt-1 text-sm leading-relaxed text-cream-400">
        You can cancel while the restaurant is still preparing. The restaurant decides instantly, so no
        back-and-forth.
      </p>
      {!disabled && (
        <>
          <label className="mt-3 block text-[11px] font-bold uppercase tracking-[0.14em] text-cream-500" htmlFor="cancel-reason">
            Reason (optional)
            <select
              id="cancel-reason"
              value={selectedReason}
              onChange={(e) => onReasonChange(e.target.value)}
              disabled={state.kind === "sending"}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/6 px-3 py-2.5 text-sm font-medium text-cream-100 outline-none transition-colors focus:border-ember-400/60 disabled:opacity-60"
            >
              <option value="">No reason</option>
              {CANCEL_REASONS.map((value) => (
                <option key={value} value={value}>
                  {CANCEL_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={onCancel}
            disabled={state.kind === "sending"}
            className="press mt-3 flex items-center gap-2 rounded-xl bg-gradient-to-b from-chili-400 to-red-700 px-4 py-2.5 text-sm font-bold text-white transition-opacity disabled:opacity-60"
          >
            {state.kind === "sending" ? "Requesting…" : "Cancel order"}
          </button>
        </>
      )}
      {disabled && reason && <p className="mt-3 text-xs text-cream-600">{reason}</p>}
    </div>
  );
}

/* ------------------------------ pickup panel ------------------------------ */

function PickupPanel({ order }: { order: PublicOrder }) {
  const ready = order.status.stageKey === "ready";
  const collected = order.status.stageKey === "collected" || order.status.delivered;
  return (
    <div className="glass-strong relative overflow-hidden rounded-[28px] p-6 lg:min-h-[560px]">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(900px_360px_at_0%_0%,rgba(255,122,89,0.14),transparent_60%),radial-gradient(700px_320px_at_100%_100%,rgba(79,227,172,0.10),transparent_55%)]" />
      <div className="relative flex h-full flex-col">
        <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.22em] text-ember-400">
          <Store className="size-3.5" /> Pickup order
        </p>
        <h2 className="mt-3 font-display text-2xl font-bold tracking-tight text-cream-50 md:text-3xl">
          {collected ? "Order collected" : ready ? "Ready for pickup" : "Collect from the restaurant"}
        </h2>
        <p className="mt-2 max-w-md text-sm leading-relaxed text-cream-400">
          {collected
            ? "Thanks for picking up your order."
            : ready
              ? "Your order is ready. Show your order code at the counter to collect it."
              : "We’ll let you know here when it’s ready to collect."}
        </p>

        <div className="mt-6 space-y-3">
          <div className="glass rounded-2xl p-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cream-500">Collect from</p>
            <p className="mt-1 font-display text-base font-bold text-cream-50">{order.restaurantName}</p>
            {order.restaurantLocality && (
              <p className="mt-0.5 flex items-center gap-1.5 text-sm text-cream-400">
                <MapPin className="size-3.5 text-ember-400" /> {order.restaurantLocality}
              </p>
            )}
          </div>
          <div className="glass rounded-2xl p-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cream-500">Order code</p>
            <p className="mt-1 font-mono text-lg font-bold uppercase tracking-wide text-cream-50">{order.code}</p>
            <p className="mt-1 text-xs text-cream-500">Show this code at the counter when you collect.</p>
          </div>
        </div>

        {!collected && (
          <div className="mt-auto pt-6">
            <div className="flex items-center justify-between rounded-2xl bg-black/35 px-4 py-3 backdrop-blur-md">
              <div>
                <p className="text-sm font-bold text-cream-50">{order.status.stageLabel}</p>
                <p className="text-[11px] text-cream-500">{order.status.stageSub}</p>
              </div>
              {isOrderLive(order) && order.status.etaSeconds > 0 && (
                <div className="text-right">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500">ETA</p>
                  <p className="font-display text-lg font-bold leading-none text-ember-300">
                    {Math.max(1, Math.ceil(order.status.etaSeconds / 60))}m
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ courier map ------------------------------ */

/** Street-grid route: restaurant → rider → customer, Manhattan-style along real
   road segments rather than a synthetic Bezier curve. Coordinates sit inside
   the SVG viewBox (0 0 400 300) and trace a plausible Bharuch, Gujarat route
   from the restaurant (Old City area) to the delivery address. */
const ROUTE_POINTS = [
  { x: 52, y: 236 },  // restaurant
  { x: 52, y: 180 },
  { x: 180, y: 180 },
  { x: 180, y: 100 },
  { x: 352, y: 100 },
  { x: 352, y: 78 },  // customer
] as const;

/** Total route distance in SVG units (approximated as ~3.5 km for the service area). */
const ROUTE_DISTANCE_KM = 3.5;

/** Follower lerp factors — smaller = further behind the rider. */
const TRAIL_LERP = [0.34, 0.22, 0.13];
const TRAIL_RADIUS = [7, 5.5, 4];

/** Fraction of the remaining gap closed per frame. */
const RIDER_LERP = 0.035;
/** Remaining gap, as a fraction of route length, below which the rider has arrived. */
const ARRIVED_EPS = 0.00003;

/** Clamp a route-length lookup to the drawn path. */
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Build an SVG path string from the street-grid route points. */
function buildRouteD(): string {
  const [first, ...rest] = ROUTE_POINTS;
  let d = `M ${first.x} ${first.y}`;
  for (const p of rest) d += ` L ${p.x} ${p.y}`;
  return d;
}

const ROUTE_D = buildRouteD();

/** Sample the route at a given progress fraction (0–1) by walking the segment
   lengths, so the rider follows real street segments rather than a curve. */
function sampleRoute(t: number): { x: number; y: number } {
  const tt = clamp01(t);
  if (tt <= 0) return { x: ROUTE_POINTS[0].x, y: ROUTE_POINTS[0].y };
  if (tt >= 1) {
    const last = ROUTE_POINTS[ROUTE_POINTS.length - 1];
    return { x: last.x, y: last.y };
  }
  // Precompute segment lengths lazily.
  const segLen: number[] = [];
  let total = 0;
  for (let i = 1; i < ROUTE_POINTS.length; i++) {
    const a = ROUTE_POINTS[i - 1];
    const b = ROUTE_POINTS[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    segLen.push(seg);
    total += seg;
  }
  const target = tt * total;
  let acc = 0;
  for (let i = 0; i < segLen.length; i++) {
    if (acc + segLen[i] >= target) {
      const a = ROUTE_POINTS[i];
      const b = ROUTE_POINTS[i + 1];
      const segT = (target - acc) / segLen[i];
      return { x: a.x + (b.x - a.x) * segT, y: a.y + (b.y - a.y) * segT };
    }
    acc += segLen[i];
  }
  const last = ROUTE_POINTS[ROUTE_POINTS.length - 1];
  return { x: last.x, y: last.y };
}

/**
 * Document visibility as state, so the courier loop can be torn down outright
 * when the tab is backgrounded and rebuilt when it returns.
 *
 * Browsers already throttle rAF in hidden tabs, but the callback stays
 * scheduled and its state updates still land whenever the tab is restored —
 * so a dozen queued frames replay at once on return. Gating on this also gives
 * the effect a dependency it can restart against.
 *
 * Reuses `useDocumentVisible` from lib/order-access (which the poller above
 * already subscribes to), so a visibility change registers a single listener
 * for this screen instead of two equivalent ones.
 */
function CourierMap({ order }: { order: PublicOrder }) {
  const target = order.status.riderProgress;
  const initialProgress = clamp01(Math.min(1, target * 0.6));
  const initial = sampleRoute(initialProgress);
  const [rider, setRider] = useState<Pt | null>(initial);
  const [trail, setTrail] = useState<Pt[]>([initial, initial, initial]);
  const state = useRef({ t: initialProgress, rider: initial, trail: [initial, initial, initial] });

  const riding = !order.status.delivered;
  const visible = useDocumentVisible();

  /* Butter-smooth lerp toward the live target along street segments, with a
     lagging comet trail. Demand-driven: runs only while there is a gap to close
     and stops on arrival so a parked rider does not burn CPU on a screen the
     customer stares at. */
  useEffect(() => {
    let raf = 0;

    const tick = () => {
      const st = state.current;
      const delta = target - st.t;

      // Arrived — land exactly and stop with no reschedule.
      if (Math.abs(delta) <= ARRIVED_EPS) {
        st.t = target;
        const p = sampleRoute(clamp01(target));
        st.rider = p;
        st.trail = st.trail.map(() => p);
        setRider(p);
        setTrail([...st.trail]);
        return;
      }

      st.t = st.t + delta * RIDER_LERP;
      const p = sampleRoute(clamp01(st.t));
      st.rider = p;

      // Each follower chases the one ahead of it.
      let prev = st.rider;
      st.trail = st.trail.map((pt, i) => {
        const k = TRAIL_LERP[i];
        const moved = { x: pt.x + (prev.x - pt.x) * k, y: pt.y + (prev.y - pt.y) * k };
        prev = moved;
        return moved;
      });

      setRider({ x: st.rider.x, y: st.rider.y });
      setTrail([...st.trail]);

      raf = requestAnimationFrame(tick);
    };

    if (riding && visible) raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, riding, visible]);

  const progress = order.status.riderProgress;
  const riderDistKm = Math.round(((1 - progress) * ROUTE_DISTANCE_KM) * 10) / 10;
  const riderSpeedKmh = 18; // live speed the rider is making, km/h

  return (
    <div className="glass-strong relative h-[420px] overflow-hidden rounded-[28px] lg:h-auto lg:min-h-[560px]">
      {/* map base — deep city night */}
      <div className="absolute inset-0 bg-[radial-gradient(600px_500px_at_20%_20%,rgba(255,122,89,0.10),transparent_40%),radial-gradient(500px_400px_at_80%_80%,rgba(79,227,172,0.08),transparent_40%),linear-gradient(160deg,#0c0b10_0%,#09080c_100%)]" />

      <svg viewBox="0 0 400 300" className="absolute inset-0 h-full w-full" preserveAspectRatio="xMidYMid slice" aria-hidden>
        {/* street grid — main roads */}
        <g stroke="rgba(255,255,255,0.06)" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round">
          <path d="M -30 72 H 430" />
          <path d="M -30 168 H 430" />
          <path d="M 72 -20 V 320" />
          <path d="M 180 -20 V 320" />
          <path d="M 288 -20 V 320" />
        </g>
        {/* minor streets */}
        <g stroke="rgba(255,255,255,0.025)" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M -30 120 H 430" />
          <path d="M -30 216 H 430" />
          <path d="M 126 -20 V 320" />
          <path d="M 234 -20 V 320" />
        </g>
        {/* neighbourhood fills */}
        <g fill="rgba(255,255,255,0.02)">
          <circle cx="330" cy="216" r="44" />
          <circle cx="66" cy="122" r="32" />
        </g>

        {/* route dashed base */}
        <path d={ROUTE_D} fill="none" stroke="rgba(255,255,255,0.10)" strokeWidth="3" strokeLinecap="round" strokeDasharray="0.5 8" />
        {/* drawn route glow — rider progress along real streets */}
        <path
          d={ROUTE_D}
          fill="none"
          stroke="url(#routeGrad)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={`${Math.max(0, progress) * 1000} 1000`}
          style={{ filter: "drop-shadow(0 0 9px rgba(255,120,70,0.75))" }}
        />
        <defs>
          <linearGradient id="routeGrad" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--color-ember-400)" />
            <stop offset="100%" stopColor="var(--color-chili-500)" />
          </linearGradient>
        </defs>

        {/* comet trail behind the rider */}
        {trail.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={TRAIL_RADIUS[i]}
            fill="var(--color-ember-400)"
            opacity={0.42 - i * 0.11}
          />
        ))}

        {/* restaurant pin */}
        <g transform="translate(52 236)">
          <circle r="18" fill="rgba(255,122,89,0.16)" />
          <circle r="9" fill="var(--color-chili-500)" stroke="rgba(255,255,255,0.9)" strokeWidth="2" />
        </g>
        {/* customer pin */}
        <g transform="translate(352 78)">
          <circle r="18" fill="rgba(79,227,172,0.16)" />
          <circle r="9" fill="var(--color-mint-400)" stroke="rgba(6,40,28,0.95)" strokeWidth="2" />
        </g>

        {/* rider on the live street */}
        {rider && (
          <g transform={`translate(${rider.x} ${rider.y})`}>
            <circle className="animate-glow-breathe" r="20" fill="rgba(255,178,94,0.22)" />
            <circle r="11" fill="var(--color-ember-400)" stroke="#1a0e08" strokeWidth="2.5" />
            <circle r="3.6" fill="#fff8ee" opacity="0.95" />
          </g>
        )}
      </svg>

      {/* overlay chips */}
      <div className="absolute left-4 top-4 flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-2 backdrop-blur-md border border-white/10">
        <Store className="size-3.5 text-chili-400" />
        <span className="text-xs font-semibold text-cream-200">{order.restaurantName}</span>
      </div>
      <div className="absolute right-4 top-4 flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-2 backdrop-blur-md border border-white/10">
        <House className="size-3.5 text-mint-400" />
        <span className="text-xs font-semibold text-cream-200">{order.addressLabel}</span>
      </div>

      {/* ride telemetry strip */}
      <div className="absolute inset-x-4 bottom-[88px] flex gap-4">
        <div className="flex-1 rounded-xl bg-black/50 px-3.5 py-2.5 backdrop-blur-md border border-white/10">
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500 mb-1">
            <span>Distance left</span>
            <span className="tabular-nums text-cream-300">{riderDistKm} km</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full origin-left rounded-full bg-gradient-to-r from-ember-400 to-chili-500 transition-transform duration-[900ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
              style={{ transform: `scaleX(${progress})` }}
            />
          </div>
        </div>
        <div className="flex-1 rounded-xl bg-black/50 px-3.5 py-2.5 backdrop-blur-md border border-white/10 text-center">
          <div className="flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500 mb-1">
            <Bike className="size-3.5 text-ember-400 shrink-0" />
            <span>Rider speed</span>
          </div>
          <div className="tabular-nums text-xl font-bold text-cream-300">{riderSpeedKmh}</div>
          <div className="text-[10px] text-cream-500">km/h</div>
        </div>
        <div className="flex-1 rounded-xl bg-black/50 px-3.5 py-2.5 backdrop-blur-md border border-white/10 text-center">
          <div className="flex items-center justify-center text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500 mb-1">
            <span>Progress</span>
          </div>
          <div className="tabular-nums text-xl font-bold text-cream-300">{Math.round(progress * 100)}%</div>
        </div>
      </div>

      {/* bottom status bar */}
      <div className="absolute inset-x-4 bottom-4 flex items-center justify-between gap-3 rounded-2xl bg-black/60 px-4 py-3 backdrop-blur-md border border-white/10">
        <div className="flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 text-white shadow-glow">
            <Bike className="size-4.5" />
          </span>
          <div>
            <p key={order.status.stageKey} className="animate-jelly text-sm font-bold text-cream-50">
              {order.status.delivered ? "Delivered" : order.status.stageLabel}
            </p>
            <p className="text-[11px] text-cream-500">
              {order.status.delivered ? "Enjoy every bite" : order.status.stageSub}
            </p>
          </div>
        </div>
        {!order.status.delivered && riding && (
          <div className="text-right">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500">ETA</p>
            <RollingNumber
              value={Math.max(1, Math.ceil(order.status.etaSeconds / 60))}
              className="font-display text-lg font-bold leading-none text-ember-300"
              format={(n) => `${n}m`}
            />
          </div>
        )}
      </div>

      {/* address footer */}
      <div className="absolute bottom-[134px] left-4 flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1.5 backdrop-blur-md border border-white/10">
        <MapPin className="size-3 text-cream-400" />
        <span className="max-w-[260px] truncate text-[11px] text-cream-400">{order.addressText}</span>
      </div>
    </div>
  );
}
