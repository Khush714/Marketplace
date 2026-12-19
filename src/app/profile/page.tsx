"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ArrowRight,
  Clock3,
  Heart,
  Leaf,
  MapPin,
  ReceiptText,
  Wallet,
} from "lucide-react";
import { CustomerAuthDialog } from "@/components/customer-auth-dialog";
import { ReferralProfileBanner } from "@/components/referral-ui";
import { avatarEmojiFor } from "@/lib/customer-avatar";
import { useCustomerAccount } from "@/lib/customer-account";
import { cn, formatINR, withLoc } from "@/lib/domain";
import { useLocation } from "@/lib/location";
import type { PublicOrder } from "@/lib/order-public";
import { useProfile } from "@/lib/profile";
import { useToast } from "@/lib/toast";
import type { RestaurantDto } from "@/lib/types";
import { ProfileAddresses } from "./profile-addresses";
import { ProfileFavorites } from "./profile-favorites";
import { ProfileIdentityCard } from "./profile-identity-card";
import { ProfileMore } from "./profile-more";
import { ProfileQuickActions } from "./profile-quick-actions";

interface AccountAddress {
  id: string;
  label: string;
  text: string;
  isDefault: boolean;
}

interface AccountFavorite {
  restaurantId: number;
  slug: string;
  name: string;
}

function formatPhone(phoneE164: string): string {
  const p = phoneE164.trim();
  if (p.startsWith("+91") && p.length === 13) {
    const d = p.slice(3);
    return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
  }
  return p || "—";
}

export default function ProfilePage() {
  const profile = useProfile();
  const account = useCustomerAccount();
  const { locality } = useLocation();
  const { toast } = useToast();

  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftPhone, setDraftPhone] = useState("");
  const [favorites, setFavorites] = useState<RestaurantDto[] | null>(null);
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [addrLabel, setAddrLabel] = useState("");
  const [addrText, setAddrText] = useState("");
  const [spent, setSpent] = useState<number | null>(null);
  const [accountOrderCount, setAccountOrderCount] = useState<number | null>(null);

  const [authOpen, setAuthOpen] = useState(false);
  const [justSignedIn, setJustSignedIn] = useState(false);

  const [accountAddresses, setAccountAddresses] = useState<AccountAddress[]>([]);
  const [accountAddressesLoaded, setAccountAddressesLoaded] = useState(false);
  const [accountFavs, setAccountFavs] = useState<AccountFavorite[]>([]);
  const [accountFavsLoaded, setAccountFavsLoaded] = useState(false);
  const [savingAccountName, setSavingAccountName] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);

  const signedIn = account.status === "signedIn" && !!account.account;

  const loadAccountAddresses = useCallback(async () => {
    if (!signedIn) return;
    try {
      const res = await account.accountFetch("/api/customer/addresses", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; addresses?: AccountAddress[] } | null;
      setAccountAddresses(data?.ok && Array.isArray(data.addresses) ? data.addresses : []);
    } catch {
      setAccountAddresses([]);
    } finally {
      setAccountAddressesLoaded(true);
    }
  }, [account, signedIn]);

  const loadAccountFavorites = useCallback(async () => {
    if (!signedIn) return;
    try {
      const res = await account.accountFetch("/api/customer/favorites", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; favorites?: AccountFavorite[] } | null;
      setAccountFavs(data?.ok && Array.isArray(data.favorites) ? data.favorites : []);
    } catch {
      setAccountFavs([]);
    } finally {
      setAccountFavsLoaded(true);
    }
  }, [account, signedIn]);

  useEffect(() => {
    if (!signedIn) {
      setAccountAddresses([]);
      setAccountAddressesLoaded(false);
      setAccountFavs([]);
      setAccountFavsLoaded(false);
      return;
    }
    void loadAccountAddresses();
    void loadAccountFavorites();
  }, [signedIn, loadAccountAddresses, loadAccountFavorites]);

  useEffect(() => {
    if (!profile.hydrated) return;
    if (signedIn) {
      if (!accountFavsLoaded) return;
      if (!accountFavs.length) {
        setFavorites([]);
        return;
      }
      const slugs = accountFavs.map((f) => f.slug).join(",");
      fetch(`/api/restaurants?slugs=${encodeURIComponent(slugs)}`)
        .then((r) => r.json())
        .then((d) => setFavorites(d.restaurants ?? []))
        .catch(() => setFavorites([]));
      return;
    }
    if (!profile.favorites.length) {
      setFavorites([]);
    } else {
      fetch(`/api/restaurants?slugs=${encodeURIComponent(profile.favorites.join(","))}`)
        .then((r) => r.json())
        .then((d) => setFavorites(d.restaurants ?? []))
        .catch(() => setFavorites([]));
    }
  }, [profile.hydrated, profile.favorites, signedIn, accountFavs, accountFavsLoaded]);

  /**
   * Account-scoped order stats for signed-in users. Uses the same account-only
   * source as the Orders page to avoid cross-customer device-local leakage.
   */
  useEffect(() => {
    if (!signedIn) {
      setSpent(null);
      setAccountOrderCount(null);
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const r = await fetch("/api/orders", { cache: "no-store", credentials: "same-origin" });
        const d = (r.ok ? await r.json().catch(() => null) : null) as { orders?: PublicOrder[] } | null;
        if (cancelled) return;
        const list = Array.isArray(d?.orders) ? d!.orders : [];
        setAccountOrderCount(list.length);
        setSpent(
          list
            .filter((o) => {
              const paid = o.paymentStatus.toUpperCase();
              const closed = o.status.stageKey === "cancelled" || o.status.stageKey === "rejected";
              if (closed) return false;
              if (paid === "PAID" || paid === "CAPTURED") return true;
              // COD: count non-cancelled/rejected COD orders as spent (cash on fulfilment).
              const isCod = o.paymentMethod.toUpperCase() === "COD";
              if (isCod) return true;
              return false;
            })
            .reduce((n, o) => n + o.totalCents, 0),
        );
      } catch {
        if (!cancelled) {
          setSpent(null);
          setAccountOrderCount(null);
        }
      } finally {
        inFlight = false;
      }
    };
    void load();
    const onFocus = () => { void load(); };
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [signedIn]);

  // Keep local profile identity in sync with signed-in account for checkout prefill compatibility.
  useEffect(() => {
    if (!signedIn || !account.account) return;
    const phoneDigits = account.account.phoneE164.replace(/\D/g, "").slice(-10);
    const name = account.account.name?.trim() || profile.name;
    if ((name && name !== profile.name) || (phoneDigits && phoneDigits !== profile.phone)) {
      profile.setIdentity(name || profile.name, phoneDigits || profile.phone);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, account.account?.id, account.account?.name, account.account?.phoneE164]);

  const displayName = signedIn ? account.account?.name || "Signed-in customer" : profile.name || "Guest gourmand";
  const displayPhone = signedIn
    ? formatPhone(account.account?.phoneE164 ?? "")
    : profile.phone
      ? `+91 ${profile.phone.replace(/(\d{5})(\d{5})/, "$1 $2")}`
      : "Add your details for faster checkout";
  const avatarEmoji = signedIn ? avatarEmojiFor(account.account?.avatar) : null;
  const guestInitial = (profile.name || "?").slice(0, 1).toUpperCase();
  const favoritesCount = signedIn ? accountFavs.length : profile.favorites.length;
  const addressesCount = signedIn ? accountAddresses.length : profile.addresses.length;
  const addresses = signedIn ? accountAddresses : profile.addresses;

  const startEdit = () => {
    setDraftName(signedIn ? (account.account?.name ?? "") : profile.name);
    setDraftPhone(signedIn ? "" : profile.phone);
    setEditing(true);
  };

  const saveIdentity = async () => {
    if (signedIn) {
      if (savingAccountName) return;
      const name = draftName.trim();
      setSavingAccountName(true);
      try {
        const res = await account.accountFetch("/api/customer/profile", {
          method: "PATCH",
          mutating: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; account?: { name?: string; phoneE164?: string } } | null;
        if (!res.ok || !data?.ok) {
          toast("Could not update profile", { kind: "error" });
          return;
        }
        await account.refresh();
        const phoneDigits = (data.account?.phoneE164 ?? account.account?.phoneE164 ?? "").replace(/\D/g, "").slice(-10);
        profile.setIdentity(data.account?.name ?? name, phoneDigits || profile.phone);
        toast("Profile updated");
        setEditing(false);
      } finally {
        setSavingAccountName(false);
      }
      return;
    }
    profile.setIdentity(draftName.trim() || profile.name, draftPhone.replace(/\D/g, "").slice(-10) || profile.phone);
    toast("Profile updated");
    setEditing(false);
  };

  const signOut = async () => {
    const ok = await account.logout();
    // Always clear device-local data on shared browsers.
    setJustSignedIn(false);
    setEditing(false);
    profile.clearOrders();
    profile.resetIdentity();
    if (ok) toast("Signed out", { kind: "info" });
    else toast("Signed out on this device", { kind: "info" });
  };

  const saveAvatar = async (avatar: "male" | "female") => {
    if (!signedIn || savingAvatar) return;
    setSavingAvatar(true);
    try {
      const res = await account.accountFetch("/api/customer/profile", {
        method: "PATCH",
        mutating: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatar }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (!res.ok || !data?.ok) {
        toast("Could not update avatar", { kind: "error" });
        return;
      }
      await account.refresh();
      toast("Avatar updated");
    } finally {
      setSavingAvatar(false);
    }
  };

  const addAddress = async () => {
    if (addrText.trim().length <= 10) return;
    if (signedIn) {
      const res = await account.accountFetch("/api/customer/addresses", {
        method: "POST",
        mutating: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: addrLabel || "Other", text: addrText.trim() }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; address?: AccountAddress } | null;
      if (!res.ok || !data?.ok || !data.address) {
        toast("Could not save address", { kind: "error" });
        return;
      }
      setAccountAddresses((prev) => [data.address!, ...prev]);
      setAddrLabel("");
      setAddrText("");
      setShowAddressForm(false);
      toast("Address saved");
      return;
    }
    profile.addAddress(addrLabel || "Other", addrText.trim());
    setAddrLabel("");
    setAddrText("");
    setShowAddressForm(false);
    toast("Address saved");
  };

  const removeAddress = async (id: string) => {
    if (signedIn) {
      const res = await account.accountFetch(`/api/customer/addresses/${encodeURIComponent(id)}`, {
        method: "DELETE",
        mutating: true,
      });
      if (!res.ok) {
        toast("Could not remove address", { kind: "error" });
        return;
      }
      setAccountAddresses((prev) => prev.filter((a) => a.id !== id));
      toast("Address removed", { kind: "info" });
      return;
    }
    profile.removeAddress(id);
    toast("Address removed", { kind: "info" });
  };

  const removeFavorite = async (slug: string) => {
    if (signedIn) {
      const res = await account.accountFetch(`/api/customer/favorites?slug=${encodeURIComponent(slug)}`, {
        method: "DELETE",
        mutating: true,
      });
      if (!res.ok) {
        toast("Could not remove favorite", { kind: "error" });
        return;
      }
      setAccountFavs((prev) => prev.filter((f) => f.slug !== slug));
      toast("Removed from favorites", { kind: "info" });
      return;
    }
    profile.toggleFavorite(slug);
  };

  return (
    <div className="mx-auto max-w-6xl px-3 pb-12 pt-5 sm:px-6 sm:pb-16 sm:pt-7 [color-scheme:light]">
      <div className="relative overflow-hidden rounded-[28px] bg-[#f7f7f8] p-2 shadow-[0_18px_60px_rgba(0,0,0,0.3)] ring-1 ring-white/10 sm:rounded-[36px] sm:p-6">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-[radial-gradient(ellipse_70%_80%_at_15%_0%,rgba(239,79,95,0.1),transparent_65%),radial-gradient(ellipse_50%_60%_at_85%_10%,rgba(255,179,71,0.12),transparent_60%)] sm:h-56" />

        <header className="relative mb-4 px-2 sm:mb-5 sm:flex sm:flex-wrap sm:items-end sm:justify-between sm:gap-4 sm:px-1">
          <div>
            <p className="inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[#ef4f5f] sm:text-[11px] sm:tracking-[0.24em]">
              <span className="inline-block size-1.5 rounded-full bg-[#ef4f5f]" />
              Your account
            </p>
            <h1 className="mt-1.5 font-display text-[1.75rem] font-bold tracking-tight text-zinc-950 sm:mt-2 sm:text-3xl md:text-[2.5rem]">Profile</h1>
            <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-zinc-500 sm:mt-2 sm:text-sm">
              <span className="sm:hidden">Your orders, saved places and rewards — all in one spot.</span>
              <span className="hidden sm:inline">Everything you love about Crave, neatly in one place. Manage your details, favourites and orders with ease.</span>
            </p>
          </div>
          <div className="hidden items-center gap-2 rounded-full bg-white/80 px-4 py-2 text-xs font-medium text-zinc-600 shadow-sm ring-1 ring-zinc-200/70 backdrop-blur sm:inline-flex">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            Personal, secure &amp; synced
          </div>
        </header>

        <ProfileIdentityCard
          signedIn={signedIn}
          loading={account.status === "loading"}
          displayName={displayName}
          displayPhone={displayPhone}
          avatarEmoji={avatarEmoji}
          guestInitial={guestInitial}
          selectedAvatar={account.account?.avatar}
          verified={!!account.account?.phoneE164}
          justSignedIn={justSignedIn}
          editing={editing}
          draftName={draftName}
          draftPhone={draftPhone}
          savingName={savingAccountName}
          savingAvatar={savingAvatar}
          onStartEdit={startEdit}
          onCancelEdit={() => setEditing(false)}
          onSave={() => void saveIdentity()}
          onNameChange={setDraftName}
          onPhoneChange={setDraftPhone}
          onSignIn={() => setAuthOpen(true)}
          onSignOut={() => void signOut()}
          onAvatarSelect={(avatar) => void saveAvatar(avatar)}
          onDismissWelcome={() => setJustSignedIn(false)}
        />

        <div className="relative mt-4 sm:mt-5">
          <div className="mb-2 flex items-center justify-between px-2 sm:mb-2.5 sm:px-1">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-400 sm:text-[11px]">At a glance</p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
            <StatCard
              Icon={ReceiptText}
              label="Orders"
              value={signedIn ? (accountOrderCount === null ? "-" : `${accountOrderCount}`) : `${profile.orderCodes.length}`}
              href="/orders"
              tone="rose"
            />
            <StatCard Icon={Heart} label="Favorites" value={`${favoritesCount}`} href="#favorites" tone="amber" />
            <StatCard Icon={MapPin} label="Addresses" value={`${addressesCount}`} href="#addresses" tone="emerald" />
            <StatCard Icon={Wallet} label="Spent" value={spent === null ? "—" : formatINR(spent)} tone="slate" />
          </div>
        </div>

        <ProfileQuickActions />

        {(profile.recentSearches.length > 0 ||
          profile.recentDishes.length > 0 ||
          profile.recentRestaurants.length > 0) && (
          <section className="relative mt-6 rounded-[24px] bg-white p-4 shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 sm:mt-7 sm:rounded-[28px] sm:p-6" aria-label="Recent activity">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3 sm:mb-5">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#ef4f5f] sm:tracking-[0.18em]">Pick up where you left off</p>
                <h2 className="mt-1 flex items-center gap-2 font-display text-lg font-bold tracking-tight text-zinc-950 sm:text-xl">
                  <Clock3 className="size-4.5 text-[#ef4f5f]" /> Recent activity
                </h2>
              </div>
              <button
                type="button"
                onClick={profile.clearRecents}
                aria-label="Clear all recents"
                className="press grid min-h-[38px] place-items-center rounded-full bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-600 transition-colors hover:bg-[#fff1f2] hover:text-[#ef4f5f] sm:min-h-0 sm:py-1.5"
              >
                Clear all
              </button>
            </div>

            <div className="space-y-4 sm:space-y-5">
              {profile.recentSearches.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500 sm:text-[11px]">
                    Searches
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {profile.recentSearches.map((s) => (
                      <Link
                        key={s}
                        href={withLoc(`/restaurants?q=${encodeURIComponent(s)}`, locality.key)}
                        className="press inline-flex min-h-[38px] items-center rounded-full bg-zinc-100 px-3 py-2 text-[13px] text-zinc-700 transition-colors hover:bg-[#fff1f2] hover:text-[#ef4f5f] sm:py-1.5 sm:text-sm"
                      >
                        {s}
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {profile.recentDishes.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500 sm:text-[11px]">
                    Dishes
                  </h3>
                  <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                    {profile.recentDishes.map((d) => (
                      <Link
                        key={`${d.id}:${d.restaurantSlug}`}
                        href={`/restaurants/${d.restaurantSlug}?dish=${d.id}`}
                        onClick={() => profile.rememberDish(d)}
                        className="press group flex min-w-0 items-center gap-2.5 rounded-2xl bg-zinc-50 p-2.5 ring-1 ring-zinc-200/70 transition-colors hover:bg-[#fff8f8] sm:gap-3.5"
                      >
                        <span className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-zinc-100 sm:size-14">
                          <Image src={d.imageUrl} alt="" fill sizes="(max-width: 639px) 48px, 56px" className="object-cover" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            {d.isVeg && <Leaf className="size-3 shrink-0 text-emerald-600" />}
                            <span className="truncate text-[13px] font-semibold text-zinc-900 sm:text-sm">{d.name}</span>
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-zinc-500">
                            {d.restaurantName} · {formatINR(d.priceCents)}
                          </span>
                        </span>
                        <ArrowRight className="size-4 shrink-0 text-zinc-400 transition-transform duration-300 group-hover:translate-x-0.5 group-hover:text-[#ef4f5f]" />
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {profile.recentRestaurants.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500 sm:text-[11px]">
                    Restaurants
                  </h3>
                  <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                    {profile.recentRestaurants.map((r) => (
                      <Link
                        key={r.slug}
                        href={`/restaurants/${r.slug}`}
                        className="press group flex min-w-0 items-center gap-2.5 rounded-2xl bg-zinc-50 p-2.5 ring-1 ring-zinc-200/70 transition-colors hover:bg-[#fff8f8] sm:gap-3.5"
                      >
                        <span className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-zinc-100 sm:size-14">
                          <Image src={r.imageUrl} alt="" fill sizes="(max-width: 639px) 48px, 56px" className="object-cover" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-zinc-900 sm:text-sm">{r.name}</span>
                          <span className="mt-0.5 block truncate text-xs text-zinc-500">
                            {r.cuisines.slice(0, 2).join(" · ") || "Restaurant"} · {r.deliveryMinutes} min
                          </span>
                        </span>
                        <ArrowRight className="size-4 shrink-0 text-zinc-400 transition-transform duration-300 group-hover:translate-x-0.5 group-hover:text-[#ef4f5f]" />
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <ProfileFavorites
          favorites={favorites}
          signedIn={signedIn}
          onRemove={removeFavorite}
        />

        <ProfileAddresses
          addresses={addresses}
          signedIn={signedIn}
          loaded={accountAddressesLoaded}
          allowDelete={signedIn || profile.addresses.length > 1}
          showForm={showAddressForm}
          label={addrLabel}
          text={addrText}
          onLabelChange={setAddrLabel}
          onTextChange={setAddrText}
          onAdd={addAddress}
          onRemove={removeAddress}
          onShowForm={() => setShowAddressForm(true)}
          onHideForm={() => setShowAddressForm(false)}
        />

        {signedIn && (<>
        <ProfileMore />
        </>)}

        <ReferralProfileBanner />
      </div>

      <CustomerAuthDialog
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSignedIn={() => {
          setJustSignedIn(true);
          toast("Welcome! You’re signed in.");
        }}
        title="Sign in or create account"
        message="One quick phone verification to sign in or create your account. Save favorites, addresses, and access linked orders across devices."
      />
    </div>
  );
}

function StatCard({
  Icon,
  label,
  value,
  href,
  tone = "rose",
}: {
  Icon: typeof ReceiptText;
  label: string;
  value: ReactNode;
  href?: string;
  tone?: "rose" | "amber" | "emerald" | "slate";
}) {
  const tones = {
    rose: "bg-[#fff1f2] text-[#ef4f5f] ring-[#ef4f5f]/10",
    amber: "bg-amber-50 text-amber-600 ring-amber-200/60",
    emerald: "bg-emerald-50 text-emerald-600 ring-emerald-200/60",
    slate: "bg-zinc-100 text-zinc-700 ring-zinc-200/70",
  } as const;
  const className = cn(
    "group min-h-[102px] rounded-2xl bg-white px-3 py-3 text-left shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 transition-all duration-200 sm:min-h-0 sm:px-4 sm:py-4",
    href && "press hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgba(24,24,27,0.08)] hover:ring-[#ef4f5f]/20",
  );
  const body = (
    <>
      <span className={cn("grid size-8 place-items-center rounded-xl ring-1 sm:size-9", tones[tone])}>
        <Icon className="size-4" />
      </span>
      <p className="mt-2.5 font-display text-xl font-bold leading-none tracking-tight text-zinc-950 tabular-nums sm:mt-3 sm:text-2xl">{value}</p>
      <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500 sm:text-[11px]">{label}</p>
    </>
  );
  return href ? (
    <Link href={href} className={className} aria-label={`${label}: ${value}. Open section`}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}
