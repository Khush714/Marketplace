"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronDown, MapPin, ReceiptText, ShoppingBag, CircleUserRound } from "lucide-react";
import { NotificationBell } from "@/components/customer-notifications";
import { Logo } from "@/components/logo";
import { useSearch } from "@/components/search-overlay";
import { useCart } from "@/lib/cart";
import { useCustomerAccountOptional } from "@/lib/customer-account";
import { useLocation } from "@/lib/location";
import { useDeliveryAddress } from "@/lib/delivery-address-context";
import { addressSummary, type Address } from "@/lib/delivery-address";
import { useProfileIdentity } from "@/lib/profile";
import { avatarEmojiFor } from "@/lib/customer-avatar";
import { cn } from "@/lib/domain";
import { ReferralHeaderButton } from "@/components/referral-ui";

function SearchTrigger({ className }: { className?: string }) {
  const { open } = useSearch();
  return (
    <button
      type="button"
      onClick={open}
      className={cn(
        "group flex items-center gap-2.5 rounded-full glass px-4 py-2.5 text-left transition-all duration-300",
        "hover:bg-white/10 hover:shadow-hairline-bright press",
        className,
      )}
    >
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 text-cream-400 transition-colors group-hover:text-ember-400" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <circle cx="11" cy="11" r="7" />
        <path d="m21 21-4.3-4.3" />
      </svg>
      <span className="flex-1 truncate text-sm text-cream-400 transition-colors group-hover:text-cream-200">
        Search restaurants, dishes, cravings…
      </span>
      <kbd className="hidden rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-cream-500 md:block">
        /
      </kbd>
    </button>
  );
}

/** Short address for header: just label + city/pincode, max ~35 chars. */
function shortAddress(address: Address): string {
  const city = address.city ? address.city.trim() : "";
  const pincode = address.pincode ? address.pincode.trim() : "";
  const locality = [city, pincode].filter(Boolean).join(" ");
  const label = address.label || "Home";
  return `${label}${locality ? ` · ${locality}` : ""}`.slice(0, 35);
}

export function SiteHeader() {
  const [scrolled, setScrolled] = useState(false);
  const { itemCount, bump } = useCart();
  const { name } = useProfileIdentity();
  const account = useCustomerAccountOptional();
  const signedIn = account?.status === "signedIn";
  const avatarEmoji = signedIn ? avatarEmojiFor(account?.account?.avatar) : null;
  const { locality, detecting, notServed } = useLocation();
  const { selectedAddress, openAddressPicker } = useDeliveryAddress();
  const place = detecting ? "Detecting…" : notServed ? "Select an area" : locality.name;

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Header display: short address or locality
  const headerPlace = selectedAddress ? shortAddress(selectedAddress) : place;
  const headerSub = notServed ? "Pick a delivery area" : `${locality.city} ${locality.pincode}`;

  return (
    <header
      className={cn(
        "sticky top-0 z-50 transition-all duration-300",
        scrolled
          ? "border-b border-white/8 bg-void/75 shadow-lift backdrop-blur-2xl"
          : "border-b border-transparent bg-transparent",
      )}
    >
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 pt-2.5 md:mx-0 md:max-w-none md:h-16 md:gap-3 md:pt-0 lg:px-6">
        {/* Mobile row-1: location + profile */}
        <div className="flex flex-1 items-center justify-between md:hidden">
          <button type="button" onClick={() => openAddressPicker()} className="flex items-center gap-1.5 press" aria-label="Change delivery address">
            <MapPin className="size-4 text-chili-400" />
            <span className="text-left">
              <span className="block text-[13px] font-semibold leading-tight text-cream-50 truncate max-w-[160px]">
                {headerPlace} <ChevronDown className="inline size-3 -translate-y-px text-cream-400" />
              </span>
              <span className="block text-[11px] leading-tight text-cream-500">
                {headerSub}
              </span>
            </span>
          </button>
          <div className="flex items-center gap-1.5">
            <ReferralHeaderButton />
            <Link
              href="/orders"
              aria-label="Your orders"
              className="grid size-10 place-items-center rounded-full glass text-cream-300 press"
            >
              <ReceiptText className="size-5" />
            </Link>
            <NotificationBell />
            {itemCount > 0 && <HeaderCart itemCount={itemCount} bump={bump} />}
            <Link
              href="/profile"
              aria-label="Profile"
              className="grid size-10 place-items-center rounded-full glass text-sm font-bold text-ember-300 press"
            >
              {signedIn ? (
                <span className="text-xl leading-none" style={{ fontFamily: '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif' }} aria-hidden>{avatarEmoji}</span>
              ) : name ? (
                name.slice(0, 1).toUpperCase()
              ) : (
                <CircleUserRound className="size-5 text-cream-300" />
              )}
            </Link>
          </div>
        </div>

        {/* Desktop layout */}
        <div className="hidden md:flex md:items-center md:gap-3">
          <Logo />
        </div>
        <button
          type="button"
          onClick={() => openAddressPicker()}
          className="hidden items-center gap-1.5 rounded-full px-2 py-1.5 press md:flex"
          aria-label="Change delivery address"
        >
          <MapPin className="size-4 text-chili-400" />
          <span className="text-left leading-tight">
            <span className="flex items-center gap-1 text-[13px] font-semibold text-cream-50 truncate max-w-[200px]">
              {headerPlace} <ChevronDown className="size-3 text-cream-500" />
            </span>
            <span className="block text-[11px] text-cream-500">
              {headerSub}
            </span>
          </span>
        </button>

        <SearchTrigger className="hidden md:flex md:min-w-0 md:flex-1 md:max-w-md md:mx-auto" />

        <div className="hidden items-center gap-2.5 md:flex md:gap-2">
          <Link
            href="/orders"
            className="press flex items-center gap-1.5 rounded-full glass px-4 py-2 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/10"
          >
            <ReceiptText className="size-[18px] text-ember-300" />
            Orders
          </Link>
          <ReferralHeaderButton labelled />
          <NotificationBell />
          {itemCount > 0 && <HeaderCart itemCount={itemCount} bump={bump} labelled />}
          <Link
            href="/profile"
            className="press grid size-10 place-items-center rounded-full glass text-sm font-bold text-ember-300 transition-colors hover:bg-white/10"
            aria-label="Profile"
          >
            {signedIn ? (
              <span className="text-xl leading-none" style={{ fontFamily: '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif' }} aria-hidden>{avatarEmoji}</span>
            ) : name ? (
              name.slice(0, 1).toUpperCase()
            ) : (
              <CircleUserRound className="size-5 text-cream-300" />
            )}
          </Link>
        </div>
      </div>

      {/* Mobile search row */}
      <div className="px-4 pb-2.5 pt-2 md:hidden">
        <SearchTrigger className="w-full" />
      </div>
    </header>
  );
}

function HeaderCart({ itemCount, bump, labelled = false }: { itemCount: number; bump: number; labelled?: boolean }) {
  return (
    <Link
      href="/cart"
      data-cart-anchor
      aria-label={`Cart, ${itemCount} items`}
      className={cn(
        "press relative grid place-items-center rounded-full glass transition-colors hover:bg-white/10",
        labelled ? "h-10 gap-1.5 px-4" : "size-10",
      )}
    >
      <span className="flex items-center gap-1.5">
        <ShoppingBag className="size-[18px] text-cream-200" />
        {labelled && <span className="text-sm font-semibold text-cream-50">Cart</span>}
      </span>
      {itemCount > 0 && (
        <span
          key={bump}
          className="animate-scale-bump absolute -right-1 -top-1 grid min-w-[19px] place-items-center rounded-full bg-gradient-to-br from-ember-400 to-chili-600 px-1 py-0.5 text-[10px] font-bold text-white shadow-glow"
        >
          {itemCount}
        </span>
      )}
    </Link>
  );
}
