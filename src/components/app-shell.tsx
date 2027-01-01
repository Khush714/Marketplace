"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, ShoppingBag, TriangleAlert } from "lucide-react";
import { BottomNav } from "@/components/bottom-nav";
import { TumptSplash } from "@/components/tumpt-splash";
import { EmberField } from "@/components/ember-field";
import { ScrollProgress } from "@/components/scroll-progress";
import { SiteHeader } from "@/components/site-header";
import { AnimatedPrice, RevealObserver } from "@/components/motion-primitives";
import { useCart } from "@/lib/cart";
import { useConsent } from "@/lib/consent";
import { LEGAL_ROUTES } from "@/lib/site-legal";
import { ThemeProvider } from "@/components/storefront-theme";
import { CustomerAuthDialog } from "@/components/customer-auth-dialog";
import { useCustomerAccount } from "@/lib/customer-account";

const CART_BAR_HIDDEN = ["/cart", "/checkout"];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { status } = useCustomerAccount();
  const [showLaunchSplash, setShowLaunchSplash] = useState(true);
  const [authDismissed, setAuthDismissed] = useState(false);

  useEffect(() => {
    if (pathname === "/ops" || pathname.startsWith("/ops/")) return;
    const timer = window.setTimeout(() => setShowLaunchSplash(false), 1600);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  useEffect(() => {
    if (status === "signedOut") return;
    // Reset after sign-in so a later logout can show the prompt again.
    setAuthDismissed(false);
  }, [status]);

  // The privileged Ops console keeps its own full-screen shell.
  if (pathname === "/ops" || pathname.startsWith("/ops/")) return <>{children}</>;
  if (showLaunchSplash || status === "loading") return <TumptSplash />;

  const hideCartBar = CART_BAR_HIDDEN.includes(pathname) || pathname.startsWith("/order/");
  return (
    <ThemeProvider>
      <div className="relative z-10 flex min-h-dvh flex-col">
      <RevealObserver />
      <ScrollProgress />
      <SiteHeader />
      <EmberField />
      <main className="flex-1 pb-[calc(9rem+env(safe-area-inset-bottom))] md:pb-12">{children}</main>
      {!hideCartBar && <FloatingCartBar />}
      <BottomNav />
      <CartConflictDialog />
      <SiteFooter />
      <CustomerAuthDialog open={status === "signedOut" && !authDismissed} onClose={() => setAuthDismissed(true)} title="Welcome to TUMPT" message="Sign in once to enjoy your TUMPT experience. You will stay signed in on this device until you log out." />
      </div>
    </ThemeProvider>
  );
}

function FloatingCartBar() {
  const { itemCount, subtotalCents, restaurantName, bump, hydrated } = useCart();
  if (!hydrated || itemCount === 0) return null;

  return (
    <div className="fixed inset-x-0 bottom-[calc(84px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 md:bottom-6">
      <Link
        href="/cart"
        className="animate-pop-in group relative flex w-full max-w-md items-center gap-3 overflow-hidden rounded-2xl bg-gradient-to-r from-ember-500 via-chili-500 to-chili-600 py-3 pl-4 pr-3 shadow-glow transition-transform duration-300 hover:-translate-y-0.5 press"
      >
        {/* moving sheen */}
        <span
          aria-hidden
          className="sheen-band animate-sheen absolute inset-y-0 -left-1/3 w-1/3 opacity-0 group-hover:opacity-100"
        />
        <span className="relative grid size-9 place-items-center rounded-xl bg-white/18">
          <ShoppingBag className="size-4.5 text-white" strokeWidth={2.2} />
          <span
            key={bump}
            className="floating-cart-count animate-jelly absolute -right-1.5 -top-1.5 grid min-w-[18px] place-items-center rounded-full bg-white px-1 py-px text-[10px] font-bold text-chili-600"
          >
            {itemCount}
          </span>
        </span>
        <span className="relative min-w-0 flex-1 text-left">
          <span className="block text-[11px] font-medium leading-tight text-white/75">
            {itemCount} item{itemCount > 1 ? "s" : ""} · {restaurantName}
          </span>
          <AnimatedPrice cents={subtotalCents} className="block text-sm font-bold leading-tight text-white" />
        </span>
        <span className="relative flex items-center gap-1 text-sm font-bold text-white">
          View cart
          <ArrowRight className="size-4 transition-transform duration-300 group-hover:translate-x-0.5" />
        </span>
      </Link>
    </div>
  );
}

function CartConflictDialog() {
  const { conflict, resolveConflict, restaurantName } = useCart();
  if (!conflict) return null;

  return (
    <div role="alertdialog" aria-modal="true" aria-label="Replace cart" className="fixed inset-0 z-[85] grid place-items-center px-4">
      <button
        aria-label="Dismiss"
        onClick={() => resolveConflict(false)}
        className="animate-overlay-in absolute inset-0 cursor-default bg-black/65 backdrop-blur-sm"
      />
      <div className="glass-strong animate-pop-in relative w-full max-w-sm rounded-3xl p-6 text-center">
        <span className="animate-jelly mx-auto grid size-12 place-items-center rounded-2xl bg-chili-500/15 text-chili-400">
          <TriangleAlert className="size-6" />
        </span>
        <h3 className="mt-4 font-display text-lg font-bold text-cream-50">Start a fresh cart?</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-cream-400">
          Your cart has dishes from <span className="font-semibold text-cream-200">{restaurantName}</span>.
          Adding from <span className="font-semibold text-cream-200">{conflict.restaurantName}</span> will
          replace them.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => resolveConflict(false)}
            className="press rounded-xl bg-white/8 py-2.5 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
          >
            Keep current
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => resolveConflict(true)}
            className="press relative overflow-hidden rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 py-2.5 text-sm font-bold text-white shadow-glow"
          >
            Start fresh
          </button>
        </div>
      </div>
    </div>
  );
}

function SiteFooter() {
  const { openPreferences } = useConsent();

  return (
    <footer className="border-t border-white/6 py-8 text-center">
      <p className="text-xs text-cream-600">
        crave<span className="text-chili-500">.</span> — a marketplace experience · Crafted with fire in
        Bharuch
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
        <Link href="/orders" className="press inline-flex items-center gap-1 text-xs font-semibold text-cream-400 transition-colors hover:text-cream-200">
          Your orders <ArrowRight className="size-3.5" />
        </Link>
        <Link href="/partner" className="press inline-flex items-center gap-1 text-xs font-semibold text-ember-400 transition-colors hover:text-ember-300">
          Partner with us <ArrowRight className="size-3.5" />
        </Link>
      </div>
      {/* Razorpay's Payment Aggregator guidelines require the terms of use,
          privacy policy, refund policy and entity contact details to be reachable
          from every page — so they live in the site footer, not behind a route
          only the checkout knows about. */}
      <nav aria-label="Legal" className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-cream-600">
        <Link href={LEGAL_ROUTES.terms} className="transition-colors hover:text-cream-400">
          Terms
        </Link>
        <span aria-hidden className="text-cream-600/50">·</span>
        <Link href={LEGAL_ROUTES.privacy} className="transition-colors hover:text-cream-400">
          Privacy
        </Link>
        <span aria-hidden className="text-cream-600/50">·</span>
        <Link href={LEGAL_ROUTES.refunds} className="transition-colors hover:text-cream-400">
          Refunds
        </Link>
        <span aria-hidden className="text-cream-600/50">·</span>
        <Link href={LEGAL_ROUTES.contact} className="transition-colors hover:text-cream-400">
          Contact
        </Link>
        {/* Reachable on every page because a consent choice that cannot be changed
            is not a choice. Scoped to the storage this site actually writes; the
            only cookie in the whole app is an essential partner sign-in session. */}
        <span aria-hidden className="text-cream-600/50">·</span>
        <button type="button" onClick={openPreferences} className="transition-colors hover:text-cream-400">
          Storage preferences
        </button>
      </nav>
    </footer>
  );
}


