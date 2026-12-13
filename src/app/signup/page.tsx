"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, Check, Gift, ShieldCheck, Sparkles } from "lucide-react";
import { CustomerAuthDialog } from "@/components/customer-auth-dialog";
import { ReferralLandingBanner } from "@/components/referral-ui";
import { useCustomerAccount } from "@/lib/customer-account";
import { rewardTerms } from "@/lib/referral-core";

const BENEFITS = [
  "Keep orders, addresses and favourites across devices.",
  "Track a delivery with a private link, no account hunting.",
  "A friend's invite is remembered for your first completed order.",
];

export default function SignupPage() {
  const account = useCustomerAccount();
  const signedIn = account.status === "signedIn" && !!account.account;
  const [authOpen, setAuthOpen] = useState(false);

  // Open straight into sign-up once the session check has settled. The invite
  // claim is captured by ReferralLandingBanner before the form can be submitted.
  useEffect(() => {
    if (account.status === "loading" || signedIn) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the page's purpose is the open form
    setAuthOpen(true);
  }, [account.status, signedIn]);

  return (
    <main className="mx-auto max-w-3xl px-4 pb-16 pt-8 md:mx-0 md:max-w-none md:px-6 md:pt-12">
      <ReferralLandingBanner />

      <p className="inline-flex items-center gap-1.5 rounded-full bg-mint-500/12 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-mint-300">
        <Sparkles className="size-3.5" /> You were invited
      </p>
      <h1 className="mt-4 font-display text-3xl font-bold leading-tight tracking-tight text-cream-50 md:text-4xl">
        Create your crave. account
      </h1>
      <p className="mt-3 max-w-2xl text-sm leading-relaxed text-cream-400 md:text-base">
        Your friend&apos;s invite is saved on this device. Finish signing up, then place your first
        order — once it is completed, they get the thank-you reward. {rewardTerms}
      </p>

      <div className="mt-7 rounded-3xl border border-white/8 bg-white/[0.03] p-5 md:p-6">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-mint-500/12 text-mint-300">
            <Gift className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="font-display text-lg font-bold text-cream-50">Why sign up?</p>
            <ul className="mt-3 space-y-2.5">
              {BENEFITS.map((benefit) => (
                <li key={benefit} className="flex items-start gap-2.5 text-sm leading-relaxed text-cream-300">
                  <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-mint-300" />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 border-t border-white/8 pt-5 sm:flex-row sm:items-center sm:justify-between">
          {signedIn ? (
            <p className="flex items-center gap-2 text-sm font-semibold text-mint-300">
              <ShieldCheck className="size-4" /> You&apos;re already signed in
            </p>
          ) : (
            <button
              type="button"
              onClick={() => setAuthOpen(true)}
              className="press inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-b from-mint-400 to-mint-500 px-5 py-2.5 text-sm font-bold text-void shadow-glow"
            >
              <ShieldCheck className="size-4" /> Create account
            </button>
          )}
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-cream-300 transition-colors hover:text-cream-50"
          >
            Browse restaurants first <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>

      <CustomerAuthDialog
        open={authOpen && !signedIn}
        onClose={() => setAuthOpen(false)}
        onSignedIn={() => setAuthOpen(false)}
        initialIntent="signup"
        title="Create your account"
        message="A friend invited you. Sign up to get started."
      />
    </main>
  );
}
