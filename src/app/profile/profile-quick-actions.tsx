"use client";

import Link from "next/link";
import { ChevronRight, Gift, Heart, LifeBuoy, MapPin, ReceiptText } from "lucide-react";
import { useReferrals } from "@/components/referral-ui";

export function ProfileQuickActions() {
  const { openReferral } = useReferrals();

  const linkActions = [
    { href: "/orders", label: "Orders", hint: "Track & revisit", Icon: ReceiptText, iconClass: "bg-[#fff1f2] text-[#ef4f5f]" },
    { href: "#addresses", label: "Addresses", hint: "Saved places", Icon: MapPin, iconClass: "bg-emerald-50 text-emerald-600" },
    { href: "#favorites", label: "Favorites", hint: "Your shortlist", Icon: Heart, iconClass: "bg-amber-50 text-amber-600" },
    { href: "/contact", label: "Support", hint: "Get help", Icon: LifeBuoy, iconClass: "bg-sky-50 text-sky-600" },
  ];

  return (
    <section aria-label="Quick actions" className="relative mt-6">
      <div className="mb-2.5 flex items-center justify-between px-1">
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-zinc-400">Quick actions</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {linkActions.map(({ href, label, hint, Icon, iconClass }) => (
          <Link
            key={label}
            href={href}
            className="press group flex items-center gap-3 rounded-2xl bg-white p-3.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgba(24,24,27,0.07)] hover:ring-zinc-300/80"
          >
            <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${iconClass}`}>
              <Icon className="size-[18px]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold text-zinc-900">{label}</span>
              <span className="block truncate text-[11px] text-zinc-500">{hint}</span>
            </span>
            <ChevronRight className="hidden size-4 shrink-0 text-zinc-300 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-400 sm:block" />
          </Link>
        ))}
        <button
          type="button"
          onClick={() => openReferral()}
          className="press group flex items-center gap-3 rounded-2xl bg-white p-3.5 text-left shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgba(24,24,27,0.07)] hover:ring-zinc-300/80"
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#fff7ed] text-[#ea7c1b]">
            <Gift className="size-[18px]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-bold text-zinc-900">Rewards</span>
            <span className="block truncate text-[11px] text-zinc-500">Invite & earn</span>
          </span>
          <ChevronRight className="hidden size-4 shrink-0 text-zinc-300 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-400 sm:block" />
        </button>
      </div>
    </section>
  );
}
