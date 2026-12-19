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
    <section className="overflow-hidden rounded-[26px] bg-white shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/80">
      <div className="h-1.5 bg-gradient-to-r from-[#ef4f5f] via-[#ff8a5c] to-[#f7b733]" />

      {loading ? (
        <div className="flex items-center gap-3 p-6 text-sm text-zinc-500">
          <LoaderCircle className="size-5 animate-spin-slow text-[#ef4f5f]" />
          Checking your session…
        </div>
      ) : (
        <div className="p-5 sm:p-6">
          {justSignedIn && signedIn && (
            <div className="mb-5 flex items-start gap-3 rounded-2xl bg-emerald-50 px-4 py-3 ring-1 ring-emerald-200/70">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-emerald-600" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-emerald-900">Welcome!</p>
                <p className="mt-0.5 text-xs leading-relaxed text-emerald-800/80">
                  Your favorites, addresses and orders now sync across devices.
                </p>
              </div>
              <button
                type="button"
                onClick={onDismissWelcome}
                className="press rounded-full px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
              >
                Got it
              </button>
            </div>
          )}

          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-4">
              <span className="grid size-16 shrink-0 place-items-center rounded-2xl bg-[#fff1f2] font-display text-2xl font-bold text-[#ef4f5f] ring-1 ring-[#ef4f5f]/15">
                {signedIn ? (
                  <span
                    aria-hidden
                    className="text-3xl font-normal leading-none"
                    style={{ fontFamily: '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif' }}
                  >
                    {avatarEmoji}
                  </span>
                ) : (
                  guestInitial
                )}
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">
                  {signedIn ? "Customer account" : "Guest profile"}
                </p>
                <h2 className="mt-1 truncate font-display text-2xl font-bold tracking-tight text-zinc-900">
                  {displayName}
                </h2>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-500">
                  <span className="truncate">{displayPhone}</span>
                  {signedIn && verified && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                      <BadgeCheck className="size-3" /> Verified
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {editing ? (
                <>
                  <button
                    type="button"
                    onClick={onSave}
                    disabled={savingName}
                    className="press inline-flex items-center gap-2 rounded-xl bg-[#ef4f5f] px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[#d94150] disabled:opacity-60"
                  >
                    {savingName ? <LoaderCircle className="size-4 animate-spin-slow" /> : <Check className="size-4" />}
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={onCancelEdit}
                    className="press rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-700 hover:bg-zinc-200"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onStartEdit}
                    className="press inline-flex items-center gap-2 rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-700 transition-colors hover:bg-zinc-200"
                  >
                    <PenLine className="size-4" /> Edit details
                  </button>
                  {signedIn ? (
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="press inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-zinc-700 ring-1 ring-zinc-200 transition-colors hover:bg-zinc-50 hover:text-[#ef4f5f]"
                    >
                      <LogOut className="size-4" /> Sign out
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onSignIn}
                      className="press inline-flex items-center gap-2 rounded-xl bg-[#ef4f5f] px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[#d94150]"
                    >
                      <LogIn className="size-4" /> Continue with phone
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {editing && (
            <div className="mt-5 grid gap-3 rounded-2xl bg-zinc-50 p-4 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-zinc-500">Name</span>
                <input
                  value={draftName}
                  onChange={(e) => onNameChange(e.target.value)}
                  placeholder="Your name"
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:outline-none"
                />
              </label>
              {signedIn ? (
                <div className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-600">
                  <ShieldCheck className="size-4 text-emerald-600" />
                  Phone is verified and cannot be changed here.
                </div>
              ) : (
                <label className="block">
                  <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-zinc-500">Mobile number</span>
                  <input
                    value={draftPhone}
                    onChange={(e) => onPhoneChange(e.target.value.replace(/[^\d ]/g, ""))}
                    placeholder="10-digit mobile"
                    inputMode="tel"
                    className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:outline-none"
                  />
                </label>
              )}
            </div>
          )}

          {signedIn && (
            <div className="mt-5 border-t border-zinc-100 pt-4">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-500">Choose your avatar</p>
              <div className="mt-2 flex flex-wrap gap-2">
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
                        "press inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors disabled:opacity-60",
                        selected
                          ? "border-[#ef4f5f]/40 bg-[#fff1f2] text-[#d94150]"
                          : "border-zinc-200 bg-white text-zinc-600 hover:border-[#ef4f5f]/30 hover:text-zinc-900",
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
                {savingAvatar && <LoaderCircle className="size-4 animate-spin-slow self-center text-zinc-400" />}
              </div>
            </div>
          )}

          <p className="mt-5 flex items-center gap-1.5 text-xs text-zinc-500">
            <ShieldCheck className="size-3.5 shrink-0 text-emerald-600" />
            {signedIn
              ? "Your account keeps orders and saved details across devices. Guest links still work."
              : "Sign in to save addresses, favorites and orders across devices."}
          </p>
        </div>
      )}
    </section>
  );
}
