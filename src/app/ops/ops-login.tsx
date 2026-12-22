"use client";

import { useState, type FormEvent } from "react";
import { AlertCircle, ArrowRight, Check, Eye, EyeOff, Flame, KeyRound, Lock, ShieldCheck } from "lucide-react";
import { Button } from "./ui";

export default function OpsLogin({
  restaurantId,
  ownerKey,
  verifyBusy,
  onSaveRestaurant,
  onSaveKey,
  onVerify,
  open,
  onContinueOpen,
}: {
  restaurantId: string;
  ownerKey: string;
  verifyBusy: boolean;
  onSaveRestaurant: (value: string) => void;
  onSaveKey: (value: string) => void;
  onVerify: () => Promise<boolean>;
  open: boolean;
  onContinueOpen?: () => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const ok = await onVerify();
    if (!ok) setError("Owner key could not be verified for this restaurant.");
  }

  return (
    <div className="ops-root relative min-h-screen overflow-hidden">
      <div className="app-bg" />
      <div className="orb left-[-120px] top-[-80px] size-[380px] bg-brand-600/25" />
      <div className="orb bottom-[-140px] right-[-100px] size-[420px] bg-admin-gold-500/15" style={{ animationDelay: "-6s" }} />

      <div className="relative mx-auto flex min-h-screen w-full max-w-6xl items-center justify-center p-4 md:p-8">
        <div className="panel animate-scale-in grid w-full overflow-hidden rounded-[28px] lg:grid-cols-[1.05fr_1fr]">
          {/* Brand showcase */}
          <div className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-brand-600 via-brand-700 to-[#221008] p-10 lg:flex">
            <div className="pointer-events-none absolute -right-24 -top-24 size-80 rounded-full border-[28px] border-white/[0.06]" />
            <div className="pointer-events-none absolute -bottom-32 -left-20 size-96 rounded-full border-[36px] border-black/[0.12]" />
            <div className="pointer-events-none absolute inset-0 opacity-[0.14]" style={{ backgroundImage: "radial-gradient(rgba(255,255,255,.7) 1px, transparent 1px)", backgroundSize: "26px 26px" }} />

            <div className="relative flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-2xl bg-gradient-to-br from-brand-300 to-brand-600 shadow-[0_12px_32px_-8px_rgb(0,0,0,0.6)] ring-1 ring-white/25">
                <Flame className="size-6 text-white" strokeWidth={2.4} />
              </span>
              <div>
                <p className="font-display text-[26px] font-bold leading-none tracking-tight text-white">
                  crave<span className="text-brand-200">.</span>
                </p>
                <p className="mt-1 text-[10px] font-bold uppercase tracking-[0.32em] text-brand-100/80">Marketplace Admin</p>
              </div>
            </div>

            <div className="relative py-12">
              <h1 className="font-display text-[40px] font-bold leading-[1.08] tracking-tight text-white">
                The entire marketplace,
                <br />
                under one roof.
              </h1>
              <p className="mt-4 max-w-md text-[15px] leading-relaxed text-brand-50/85">
                One scoped operations console for codes, provisioning, payouts, fleet and the audit trail — every privileged action recorded.
              </p>
              <ul className="mt-8 space-y-3.5">
                {[
                  "Grouped navigation and instant command palette",
                  "Provisioning, payouts, transfers and rider ops",
                  "Every privileged action recorded in the audit log",
                ].map((line) => (
                  <li key={line} className="flex items-center gap-3 text-sm font-medium text-brand-50/90">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white/15 ring-1 ring-white/25">
                      <Check className="size-3.5 text-white" strokeWidth={3} />
                    </span>
                    {line}
                  </li>
                ))}
              </ul>
            </div>

            <div className="relative flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-brand-100/70">
              <ShieldCheck className="size-4" />
              Restaurant-scoped access · Owner key verified at rest
            </div>
          </div>

          {/* Owner key form */}
          <div className="bg-[#12100d]/90 p-7 sm:p-10">
            <div className="mb-8 flex items-center gap-3 lg:hidden">
              <span className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 ring-1 ring-brand-300/30">
                <Flame className="size-5 text-white" strokeWidth={2.4} />
              </span>
              <div>
                <p className="font-display text-xl font-bold leading-none text-stone-50">crave.</p>
                <p className="mt-0.5 text-[9px] font-bold uppercase tracking-[0.3em] text-brand-400">Marketplace Admin</p>
              </div>
            </div>

            <h2 className="font-display text-2xl font-bold tracking-tight text-stone-50">Welcome back, operator</h2>
            <p className="mt-1.5 text-sm text-stone-400">
              {open
                ? "Development surface is open. Enter a restaurant ID and owner key to scope actions to one listing."
                : "Sign in with the restaurant's owner key to open the console."}
            </p>

            <form onSubmit={submit} className="mt-7 space-y-4">
              <div>
                <label htmlFor="ops-restaurant-id" className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-stone-400">
                  Restaurant ID
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-stone-500" />
                  <input
                    id="ops-restaurant-id"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    spellCheck={false}
                    value={restaurantId}
                    onChange={(e) => onSaveRestaurant(e.target.value.replace(/\D/g, "").trim())}
                    placeholder="e.g. 12"
                    className="input-base pl-10 font-mono"
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="ops-owner-key" className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-stone-400">
                  Owner key
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-stone-500" />
                  <input
                    id="ops-owner-key"
                    type={showKey ? "text" : "password"}
                    autoComplete="off"
                    spellCheck={false}
                    value={ownerKey}
                    onChange={(e) => onSaveKey(e.target.value.trim())}
                    placeholder="Single-use recovery credential"
                    className="input-base pl-10 pr-10 font-mono"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? "Hide owner key" : "Show owner key"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-stone-500 transition hover:text-stone-200"
                  >
                    {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              {error ? (
                <div className="animate-fade-in flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-3 text-[13px] font-medium text-rose-300">
                  <AlertCircle className="mt-px size-4 shrink-0" />
                  {error}
                </div>
              ) : null}

              <Button type="submit" loading={verifyBusy} className="h-11 w-full text-[15px]">
                {verifyBusy ? "Verifying owner key…" : "Open admin console"}
                {!verifyBusy ? <ArrowRight className="size-4" /> : null}
              </Button>
            </form>

            {open ? (
              <button
                type="button"
                onClick={onContinueOpen}
                className="mt-4 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] py-2.5 text-xs font-bold text-stone-400 transition hover:border-brand-500/40 hover:text-brand-200"
              >
                Continue without a key (development open surface)
              </button>
            ) : null}

            <p className="mt-7 flex items-center justify-center gap-1.5 text-center text-[11px] leading-relaxed text-stone-600">
              <ShieldCheck className="size-3.5" />
              The key is verified against the restaurant&apos;s stored hash — never stored in the browser as a secret.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
