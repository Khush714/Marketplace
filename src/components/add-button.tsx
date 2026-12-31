"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Ripple } from "@/components/motion-primitives";
import { cn } from "@/lib/domain";
import { flyToCart } from "@/lib/fly-to-cart";
import { useCart, type CartItem } from "@/lib/cart";
import { useToast } from "@/lib/toast";

/**
 * "Add" ⟷ quantity stepper morph. Fires a fly-to-cart arc and a click ripple
 * anchored at the pointer. All cart mutations stay in the cart engine.
 */
export function AddButton({
  item,
  restaurantSlug,
  restaurantName,
  className,
  compact = false,
  soldOut = false,
  onConfigure,
}: {
  item: Omit<CartItem, "quantity">;
  restaurantSlug: string;
  restaurantName: string;
  className?: string;
  compact?: boolean;
  /** Source-backed unavailable state. Customers can still remove an existing line. */
  soldOut?: boolean;
  /**
   * When set, the button opens the dish customization sheet instead of adding
   * straight away. Configurable dishes never show a stepper because one dish
   * can hold several modifier variants at once, so there is no single line to
   * increment.
   */
  onConfigure?: () => void;
}) {
  const cart = useCart();
  const { toast } = useToast();
  const [ripple, setRipple] = useState(0);
  const qty = cart.quantityOf(item.lineKey);

  if (soldOut || qty === 0 || onConfigure) {
    return (
      <button
        type="button"
        disabled={soldOut}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          e.currentTarget.style.setProperty("--rx-pt", `${e.clientX - rect.left}px`);
          e.currentTarget.style.setProperty("--ry-pt", `${e.clientY - rect.top}px`);

          if (onConfigure) {
            onConfigure();
            return;
          }

          const ok = cart.add(item, restaurantSlug, restaurantName);
          if (ok) {
            flyToCart({ x: e.clientX, y: e.clientY }, item.imageUrl);
            setRipple((r) => r + 1);
            toast(`Added ${item.name}`, { kind: "success" });
          }
        }}
        className={cn(
          soldOut
            ? "cursor-not-allowed bg-white/8 font-bold text-cream-500 shadow-none"
            : "press relative overflow-hidden rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 font-bold text-white shadow-glow transition-all duration-200 hover:shadow-[0_12px_42px_-6px_rgba(255,90,60,0.65)] hover:brightness-110",
          compact ? "px-4 py-1.5 text-xs" : "px-6 py-2 text-sm",
          className,
        )}
        aria-label={
          soldOut
            ? `${item.name} is sold out`
            : onConfigure
              ? `Customize ${item.name}`
              : `Add ${item.name} to cart`
        }
      >
        <span className="relative z-10">
          {soldOut ? "SOLD OUT" : onConfigure ? "CUSTOMISE" : "ADD"}
        </span>
        {!soldOut && <Ripple id={ripple} />}
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={`Quantity of ${item.name}`}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "animate-pop-in relative flex items-center overflow-hidden rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 font-bold text-white shadow-glow",
        compact ? "text-xs" : "text-sm",
        className,
      )}
    >
      <button
        type="button"
        aria-label="Decrease quantity"
        onClick={() => cart.setQuantity(item.lineKey, qty - 1)}
        className={cn(
          "press relative grid place-items-center rounded-l-xl transition-colors hover:bg-white/15",
          compact ? "px-2 py-1.5" : "px-2.5 py-2",
        )}
      >
        <Minus className={compact ? "size-3.5" : "size-4"} strokeWidth={3} />
      </button>
      <span
        key={qty}
        className={cn("quantity-value animate-count-pop grid min-w-7 place-items-center rounded-md bg-white px-1 py-0.5 text-center tabular-nums text-[#173d2d]", compact ? "text-xs" : "text-sm")}
      >
        {qty}
      </span>
      <button
        type="button"
        disabled={soldOut}
        aria-label={soldOut ? `${item.name} is sold out` : "Increase quantity"}
        onClick={() => {
          cart.setQuantity(item.lineKey, qty + 1);
          setRipple((r) => r + 1);
        }}
        className={cn(
          "press relative grid place-items-center rounded-r-xl transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40",
          compact ? "px-2 py-1.5" : "px-2.5 py-2",
        )}
      >
        <Plus className={compact ? "size-3.5" : "size-4"} strokeWidth={3} />
        <Ripple id={ripple} />
      </button>
    </div>
  );
}
