"use client";

import Image from "next/image";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, BadgePercent, ReceiptText, ShoppingBag, Trash2, TriangleAlert, Truck } from "lucide-react";
import { AddButton } from "@/components/add-button";
import { BLUR_DATA, EmptyState, VegDot } from "@/components/atoms";
import { AnimatedPrice } from "@/components/motion-primitives";
import { estimateBill, formatINR, withLoc } from "@/lib/domain";
import { useCart, cartModifierTotalCents, type CartItem } from "@/lib/cart";
import { useLocation } from "@/lib/location";
import { useMenuAvailability } from "@/lib/menu-availability";
import { availableCartSubtotalCents, cartItemIsSoldOut } from "@/lib/menu-availability-core";

/** Authoritative bill fields the cart mirrors from `/api/orders/bill`. */
type CartBill = {
  totalCents: number;
  deliveryFeeCents: number;
  platformFeeCents: number;
  totalGstCents?: number;
  gstRateBps?: number;
  cgstCents?: number;
  igstCents?: number;
};

export default function CartPage() {
  const cart = useCart();
  const { locality } = useLocation();
  const availability = useMenuAvailability(cart.restaurantSlug);
  const [billPreview, setBillPreview] = useState<{ key: string; bill: CartBill } | null>(null);

  const soldOutLines = cart.hydrated ? cart.items.filter((i) => cartItemIsSoldOut(availability, i.menuItemId)) : [];
  const activeSubtotalCents = cart.hydrated ? availableCartSubtotalCents(cart.items, availability) : 0;
  const activeItemCount = cart.hydrated
    ? cart.items.filter((i) => !cartItemIsSoldOut(availability, i.menuItemId)).reduce((count, i) => count + i.quantity, 0)
    : 0;

  // Identity of the cart the preview was requested for. A preview from an older
  // cart never drives the total; it waits until the current request lands.
  const billKey =
    cart.hydrated && cart.restaurantSlug && activeSubtotalCents > 0
      ? `${cart.restaurantSlug}:${JSON.stringify(
          cart.items.map((i) => [
            i.menuItemId,
            i.quantity,
            i.priceCents,
            (i.modifiers ?? []).map((m) => [m.optionId, m.quantity]),
          ]),
        )}`
      : "";

  // The cart is a preview, never a price authority: ask the same bill endpoint
  // checkout uses so GST/fees/total here cannot disagree with what is charged.
  useEffect(() => {
    if (!billKey || !cart.restaurantSlug) return;
    const items = cart.items
      .filter((i) => !cartItemIsSoldOut(availability, i.menuItemId))
      .map((i: CartItem) => ({
        menuItemId: i.menuItemId,
        quantity: i.quantity,
        priceCents: i.priceCents,
        modifiers: (i.modifiers ?? []).map((m) => ({ optionId: m.optionId, quantity: m.quantity })),
      }));
    if (items.length === 0) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/orders/bill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ restaurantSlug: cart.restaurantSlug, items, applyOffer: false, promoCode: "" }),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; bill?: CartBill } | null;
        if (controller.signal.aborted) return;
        setBillPreview(data?.ok && data.bill ? { key: billKey, bill: data.bill } : null);
      } catch {
        /* keep the local estimate */
      }
    })();
    return () => controller.abort();
  }, [billKey, cart.restaurantSlug, cart.items, availability]);

  if (!cart.hydrated) {
    return (
      <div className="mx-auto max-w-6xl px-4 pb-10 pt-8 md:mx-0 md:max-w-none md:px-6">
        <div className="skeleton h-8 w-48" />
        <div className="mt-8 space-y-4">
          {[0, 1].map((i) => (
            <div key={i} className="skeleton h-24 rounded-3xl" />
          ))}
        </div>
      </div>
    );
  }

  if (cart.items.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 pb-10 pt-14 md:mx-0 md:max-w-none md:px-6">
        <EmptyState
          icon={<ShoppingBag className="size-6" />}
          title="Your cart is craving food"
          sub="It's beautifully empty. That won't last — explore kitchens around you."
          action={
            <Link
              href="/restaurants"
              className="press mt-2 flex items-center gap-2 rounded-full bg-gradient-to-b from-ember-400 to-chili-600 px-6 py-3 text-sm font-bold text-white shadow-glow"
            >
              Discover restaurants <ArrowRight className="size-4" />
            </Link>
          }
        />
      </div>
    );
  }

  const estimate = estimateBill(activeSubtotalCents);
  const serverBill = billPreview?.key === billKey ? billPreview.bill : null;
  const deliveryFeeCents = serverBill?.deliveryFeeCents ?? estimate.deliveryFee;
  const platformFeeCents = serverBill?.platformFeeCents ?? estimate.platformFee;
  const totalCents = serverBill?.totalCents ?? estimate.total;
  const gstCents = serverBill?.totalGstCents ?? 0;
  const gstRateBps = serverBill?.gstRateBps ?? 0;
  const cgstCents = serverBill?.cgstCents ?? 0;
  const igstCents = serverBill?.igstCents ?? 0;

  return (
    <div className="mx-auto max-w-6xl px-4 pb-40 pt-6 md:mx-0 md:max-w-none md:px-6 md:pb-12 md:pt-9">
      <Link href="/restaurants" className="press inline-flex items-center gap-1.5 text-sm font-medium text-cream-400 transition-colors hover:text-cream-50">
        <ArrowLeft className="size-4" /> Add more dishes
      </Link>

      <header className="mt-4">
        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-ember-400">Your order</p>
        <h1 className="mt-1 font-display text-3xl font-bold tracking-tight text-cream-50 md:text-4xl">
          The {cart.restaurantName} <span className="text-gradient">haul</span>
        </h1>
      </header>

      {soldOutLines.length > 0 && (
        <div role="status" className="mt-5 flex items-start gap-2.5 rounded-2xl border border-chili-500/25 bg-chili-500/8 px-4 py-3 text-sm leading-relaxed text-chili-300">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            {soldOutLines.map((i) => i.name).join(", ")} {soldOutLines.length === 1 ? "is" : "are"} sold out. They stay in your cart so you can remove them, but checkout will not charge for them. Add an available dish to continue.
          </span>
        </div>
      )}

      <div className="mt-7 grid gap-8 lg:grid-cols-[1fr_360px]">
        {/* items */}
        <section className="min-w-0">
          <ul className="space-y-3">
            {cart.items.map((i, idx) => (
              <li
                key={i.lineKey}
                style={{ animationDelay: `${idx * 50}ms` }}
                className="animate-rise glass lift flex items-center gap-4 rounded-3xl p-3.5 hover:shadow-lift"
              >
                <span className="relative size-20 shrink-0 overflow-hidden rounded-2xl md:size-24">
                  <Image
                    src={i.imageUrl}
                    alt={i.name}
                    fill
                    sizes="96px"
                    placeholder="blur"
                    blurDataURL={BLUR_DATA}
                    className="object-cover"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <VegDot veg={i.isVeg} />
                    <h3 className="truncate font-display text-[15px] font-bold text-cream-50">{i.name}</h3>
                    {cartItemIsSoldOut(availability, i.menuItemId) && (
                      <span className="shrink-0 rounded-full bg-chili-500/18 px-1.5 py-0.5 text-[9px] font-bold text-chili-300">
                        SOLD OUT
                      </span>
                    )}
                  </div>
                  {i.modifiers?.length ? (
                    <ul className="mt-1 space-y-0.5">
                      {i.modifiers.map((m) => (
                        <li key={m.optionId} className="truncate text-xs text-cream-500">
                          {m.quantity > 1 && <span className="tabular-nums">{m.quantity}× </span>}
                          {m.name}
                          {m.priceCents > 0 && (
                            <span className="tabular-nums"> (+{formatINR(m.priceCents * m.quantity)})</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-0.5 text-xs text-cream-500 tabular-nums">
                      {formatINR(i.priceCents)} each
                    </p>
                  )}
                  <p className="mt-1 text-sm font-bold text-cream-50 tabular-nums">
                    {formatINR(i.priceCents * i.quantity + cartModifierTotalCents(i))}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <AddButton
                    item={{
                      menuItemId: i.menuItemId,
                      name: i.name,
                      priceCents: i.priceCents,
                      imageUrl: i.imageUrl,
                      isVeg: i.isVeg,
                      modifiers: i.modifiers,
                      lineKey: i.lineKey,
                    }}
                    restaurantSlug={cart.restaurantSlug}
                    restaurantName={cart.restaurantName}
                    compact
                    soldOut={cartItemIsSoldOut(availability, i.menuItemId)}
                  />
                </div>
              </li>
            ))}
          </ul>

          <button
            type="button"
            onClick={cart.clear}
            className="press mt-5 flex items-center gap-1.5 text-sm font-medium text-cream-500 transition-colors hover:text-chili-400"
          >
            <Trash2 className="size-4" /> Clear cart
          </button>
        </section>

        {/* bill */}
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="glass rounded-3xl p-5 md:p-6">
            <h2 className="font-display text-base font-bold text-cream-50">Bill details</h2>
            <dl className="mt-4 space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-cream-400">Item total</dt>
                <dd className="font-semibold text-cream-50 tabular-nums">{formatINR(activeSubtotalCents)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5 text-cream-400">
                  <Truck className="size-3.5" /> Delivery fee
                </dt>
                <dd className="font-semibold tabular-nums">
                  {deliveryFeeCents === 0 ? (
                    <span className="text-mint-400">FREE</span>
                  ) : (
                    <span className="text-cream-50">{formatINR(deliveryFeeCents)}</span>
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-cream-400">Platform fee</dt>
                <dd className="font-semibold text-cream-50 tabular-nums">{formatINR(platformFeeCents)}</dd>
              </div>
              {deliveryFeeCents > 0 && (
                <p className="rounded-xl bg-mint-500/8 px-3 py-2 text-xs text-mint-400">
                  Add {formatINR(49900 - activeSubtotalCents)} more for free delivery
                </p>
              )}
              {gstCents > 0 && (
                <div className="flex items-center justify-between rounded-xl bg-ember-500/10 px-3 py-2 ring-1 ring-ember-400/20">
                  <dt className="flex items-center gap-1.5 font-medium text-ember-200">
                    <ReceiptText className="size-3.5" />
                    GST{gstRateBps ? ` (${(gstRateBps / 100).toFixed(gstRateBps % 100 === 0 ? 0 : 2)}%)` : ""}{cgstCents > 0 ? " (CGST+SGST)" : igstCents > 0 ? " (IGST)" : ""}
                  </dt>
                  <dd className="font-semibold text-ember-100 tabular-nums">{formatINR(gstCents)}</dd>
                </div>
              )}
              <div className="flex items-center gap-1.5 rounded-xl bg-chili-500/8 px-3 py-2 text-xs text-chili-300">
                <BadgePercent className="size-3.5 shrink-0" />
                Restaurant offers are optional — select one at checkout
              </div>
            </dl>
            <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-4">
              <span className="font-display text-base font-bold text-cream-50">To pay</span>
              <div className="text-right">
                <AnimatedPrice cents={totalCents} className="font-display text-xl font-bold text-cream-50" />
                {gstCents > 0 && <p className="mt-0.5 text-[11px] font-medium text-ember-300">Includes GST {formatINR(gstCents)}</p>}
              </div>
            </div>
          </div>

          {/* desktop CTA */}
          {activeItemCount > 0 && (
            <Link
              href={withLoc("/checkout", locality.key)}
              className="press mt-4 hidden items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-ember-400 to-chili-600 py-4 text-[15px] font-bold text-white shadow-glow transition-shadow hover:shadow-[0_16px_52px_-8px_rgba(255,90,60,0.65)] lg:flex"
            >
              Proceed to checkout <ArrowRight className="size-4.5" />
            </Link>
          )}
        </aside>
      </div>

      {/* mobile sticky CTA — portalled out of the animated route wrapper */}
      {activeItemCount > 0 &&
        createPortal(
          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-void/85 p-4 backdrop-blur-xl lg:hidden" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
            <Link
              href={withLoc("/checkout", locality.key)}
              className="press flex items-center justify-between rounded-2xl bg-gradient-to-r from-ember-500 to-chili-600 px-5 py-3.5 font-bold text-white shadow-glow"
            >
              <span className="text-left leading-tight">
                <span className="block text-[11px] font-medium text-white/75">{activeItemCount} items</span>
                <AnimatedPrice cents={totalCents} className="block text-base font-bold" />
                {gstCents > 0 && <span className="block text-[10px] font-medium text-white/75">incl. GST {formatINR(gstCents)}</span>}
              </span>
              <span className="flex items-center gap-1.5 text-sm">
                Checkout <ArrowRight className="size-4.5" />
              </span>
            </Link>
          </div>,
          document.body,
        )}
    </div>
  );
}
