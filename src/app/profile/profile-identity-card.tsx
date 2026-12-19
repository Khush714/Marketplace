"use client";

import {
  BadgeCheck,
  Check,
  LoaderCircle,
  LogIn,
  LogOut,
  PenLine,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { CUSTOMER_AVATAR_OPTIONS } from "@/lib/customer-avatar";
import { cn } from "@/lib/domain";

interface ProfileIdentityCardProps {
  signedIn: boolean;
  loading: boolean;
  displayName: string;
  displayPhone: string;
  avatarEmoji: string | null;
  guestInitial: string;
  selectedAvatar: unknown;
  verified: boolean;
  justSignedIn: boolean;
  editing: boolean;
  draftName: string;
  draftPhone: string;
  savingName: boolean;
  savingAvatar: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onNameChange: (value: string) => void;
  onPhoneChange: (value: string) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onAvatarSelect: (avatar: "male" | "female") => void;
  onDismissWelcome: () => void;
}

export function ProfileIdentityCard({
  signedIn,
  loading,
  displayName,
  displayPhone,
  avatarEmoji,
  guestInitial,
  selectedAvatar,
  verified,
  justSignedIn,
  editing,
  draftName,
  draftPhone,
  savingName,
  savingAvatar,
  onStartEdit,
  onCancelEdit,
  onSave,
  onNameChange,
  onPhoneChange,
  onSignIn,
  onSignOut,
  onAvatarSelect,
  onDismissWelcome,
}: ProfileIdentityCardProps) {
  return (
    <section className="relative overflow-hidden rounded-[26px] bg-white shadow-[0_1px_2px_rgba(24,24,27,0.04),0_12px_40px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 sm:rounded-[30px]">
      <div className="h-1.5 bg-gradient-to-r from-[#ef4f5f] via-[#ff8a5c] to-[#f7b733]" />
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 size-48 rounded-full bg-[#ef4f5f]/[0.04] blur-2xl" />

      {loading ? (
        <div className="flex items-center gap-3 p-6 text-sm text-zinc-500 sm:p-8">
          <LoaderCircle className="size-5 animate-spin-slow text-[#ef4f5f]" />
          Checking your session…
        </div>
      ) : (
        <div className="relative p-4 sm:p-7">
          {justSignedIn && signedIn && (
            <div className="mb-5 flex items-start gap-3 rounded-2xl border border-emerald-200/70 bg-gradient-to-r from-emerald-50 to-white px-3.5 py-3 sm:mb-6 sm:px-4 sm:py-3.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-emerald-100 text-emerald-700">
                <Sparkles className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-emerald-950">Welcome!</p>
                <p className="mt-0.5 text-xs leading-relaxed text-emerald-800/80">
                  You&apos;re all set. Your favorites, addresses and orders now sync across devices.
                </p>
              </div>
              <button
                type="button"
                onClick={onDismissWelcome}
                className="press grid min-h-[38px] shrink-0 place-items-center rounded-full px-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
              >
                Got it
              </button>
            </div>
          )}

          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between sm:gap-6 lg:pt-1">
            <div className="flex min-w-0 items-start gap-3.5 sm:gap-5">
              <div className="relative shrink-0">
                <span className="grid size-16 place-items-center rounded-[20px] bg-gradient-to-br from-[#fff1f2] to-[#ffe4e6] font-display text-2xl font-bold text-[#ef4f5f] shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] ring-1 ring-[#ef4f5f]/10 sm:size-[72px] sm:rounded-[22px] sm:text-3xl">
                  {signedIn ? (
                    <span
                      aria-hidden
                      className="text-[30px] font-normal leading-none sm:text-[34px]"
                      style={{ fontFamily: '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif' }}
                    >
                      {avatarEmoji}
                    </span>
                  ) : (
                    guestInitial
                  )}
                </span>
                {signedIn && verified && (
                  <span className="absolute -bottom-1 -right-1 grid size-6 place-items-center rounded-full bg-white text-emerald-600 shadow-sm ring-1 ring-zinc-200/80">
                    <BadgeCheck className="size-4 fill-emerald-50" />
                  </span>
                )}
              </div>

              <div className="min-w-0 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#ef4f5f] sm:tracking-[0.18em]">
                    {signedIn ? "Customer account" : "Guest profile"}
                  </p>
                  {signedIn && verified && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/60">
                      Verified
                    </span>
                  )}
                </div>
                <h2 className="mt-1 truncate font-display text-xl font-bold tracking-tight text-zinc-950 sm:mt-1.5 sm:text-[1.7rem]">
                  {displayName}
                </h2>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-zinc-500 sm:text-sm">
                  <span className="truncate">{displayPhone}</span>
                </p>
                <p className="mt-2.5 max-w-lg text-xs leading-relaxed text-zinc-500 sm:mt-3 sm:text-[13px]">
                  {signedIn
                    ? "Your personal space for orders, saved places and rewards."
                    : "Sign in to keep your favourites, addresses and orders in sync across devices."}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0 sm:flex-wrap sm:gap-2">
              {editing ? (
                <>
                  <button
                    type="button"
                    onClick={onSave}
                    disabled={savingName}
                    className="press col-span-2 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#ef4f5f] px-4 py-2.5 text-[13px] font-bold text-white shadow-[0_8px_20px_rgba(239,79,95,0.25)] transition-all hover:bg-[#d94150] disabled:opacity-60 sm:col-auto sm:text-sm"
                  >
                    {savingName ? <LoaderCircle className="size-4 animate-spin-slow" /> : <Check className="size-4" />}
                    Save changes
                  </button>
                  <button
                    type="button"
                    onClick={onCancelEdit}
                    className="press col-span-2 min-h-[44px] rounded-xl bg-zinc-100 px-4 py-2.5 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-200 sm:col-auto sm:text-sm"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onStartEdit}
                    className="press inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 py-2.5 text-[13px] font-semibold text-zinc-800 transition-colors hover:bg-zinc-200 sm:text-sm"
                  >
                    <PenLine className="size-4" /> Edit details
                  </button>
                  {signedIn ? (
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="press inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-[13px] font-semibold text-zinc-600 ring-1 ring-zinc-200 transition-colors hover:bg-[#fff8f8] hover:text-[#ef4f5f] hover:ring-[#ef4f5f]/20 sm:text-sm"
                    >
                      <LogOut className="size-4" /> Sign out
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onSignIn}
                      className="press col-span-2 inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#ef4f5f] px-5 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(239,79,95,0.25)] transition-all hover:bg-[#d94150] sm:col-auto"
                    >
                      <LogIn className="size-4" /> Continue with phone
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {editing && (
            <div className="mt-5 grid gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/80 p-3.5 sm:mt-6 sm:grid-cols-2 sm:gap-4 sm:p-5">
              <label className="block">
                <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-zinc-500">Name</span>
                <input
                  value={draftName}
                  onChange={(e) => onNameChange(e.target.value)}
                  placeholder="Your name"
                  className="mt-2 h-[46px] w-full rounded-xl border border-zinc-200 bg-white px-3.5 text-sm text-zinc-900 shadow-sm placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:outline-none focus:ring-4 focus:ring-[#ef4f5f]/5"
                />
              </label>
              {signedIn ? (
                <div className="flex items-start gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-600 shadow-sm">
                  <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                  <span>
                    <span className="block font-medium text-zinc-800">Phone verified</span>
                    <span className="mt-0.5 block text-xs text-zinc-500">Your number can&apos;t be changed here.</span>
                  </span>
                </div>
              ) : (
                <label className="block">
                  <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-zinc-500">Mobile number</span>
                  <input
                    value={draftPhone}
                    onChange={(e) => onPhoneChange(e.target.value.replace(/[^\d ]/g, ""))}
                    placeholder="10-digit mobile"
                    inputMode="tel"
                    className="mt-2 h-[46px] w-full rounded-xl border border-zinc-200 bg-white px-3.5 text-sm text-zinc-900 shadow-sm placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:outline-none focus:ring-4 focus:ring-[#ef4f5f]/5"
                  />
                </label>
              )}
            </div>
          )}

          {signedIn && (
            <div className="mt-5 border-t border-zinc-100 pt-4 sm:mt-6 sm:pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500 sm:text-[11px]">
                  Choose your avatar
                </p>
                {savingAvatar && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500">
                    <LoaderCircle className="size-3.5 animate-spin-slow" /> Saving…
                  </span>
                )}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-2.5">
                {CUSTOMER_AVATAR_OPTIONS.map((opt) => {
                  const selected = selectedAvatar === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => onAvatarSelect(opt.key)}
                      disabled={savingAvatar}
                      aria-pressed={selected}
                      className={cn(
                        "press inline-flex min-h-[46px] items-center justify-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-[13px] font-semibold transition-all disabled:opacity-60 sm:text-sm",
                        selected
                          ? "border-[#ef4f5f]/30 bg-[#fff1f2] text-[#d94150] shadow-sm"
                          : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
                      )}
                    >
                      <span
                        aria-hidden
                        className="text-xl leading-none"
                        style={{ fontFamily: '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif' }}
                      >
                        {opt.emoji}
                      </span>
                      {opt.label}
                      {selected && <Check className="size-3.5" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-5 flex items-start gap-2.5 rounded-2xl bg-zinc-50 px-3.5 py-3 text-xs leading-relaxed text-zinc-500 ring-1 ring-zinc-100 sm:mt-6 sm:px-4">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
            <p>
              {signedIn
                ? "Your account keeps orders and saved details across devices. Guest order links still work when you need them."
                : "Sign in for a smoother checkout, saved addresses, favourites and order history across devices."}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
