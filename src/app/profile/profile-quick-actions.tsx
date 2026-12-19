"use client";

import Link from "next/link";
import { Gift, Heart, LifeBuoy, MapPin, ReceiptText } from "lucide-react";
import { useReferrals } from "@/components/referral-ui";

export function ProfileQuickActions() {
  const { openReferral } = useReferrals();

  const linkActions = [
    { href: "/orders", label: "Orders", hint: "Track & revisit", Icon: ReceiptText },
    { href: "#addresses", label: "Addresses", hint: "Saved places", Icon: MapPin },
    { href: "#favorites", label: "Favorites", hint: "Your shortlist", Icon: Heart },
    { href: "/contact", label: "Support", hint: "Get help", Icon: LifeBuoy },
  ];

  return (
    <section aria-label="Quick actions" className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
      {linkActions.map(({ href, label, hint, Icon }) => (
        <Link
          key={label}
          href={href}
          className="press flex items-center gap-3 rounded-2xl bg-white p-3.5 ring-1 ring-zinc-200/80 transition-all hover:ring-[#ef4f5f]/35"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#fff1f2] text-[#ef4f5f]">
            <Icon className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold text-zinc-900">{label}</span>
            <span className="block truncate text-[11px] text-zinc-500">{hint}</span>
          </span>
        </Link>
      ))}
      <button
        type="button"
        onClick={() => openReferral()}
        className="press flex items-center gap-3 rounded-2xl bg-white p-3.5 text-left ring-1 ring-zinc-200/80 transition-all hover:ring-[#ef4f5f]/35"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#fff7ed] text-[#ea7c1b]">
          <Gift className="size-4" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-bold text-zinc-900">Rewards</span>
          <span className="block truncate text-[11px] text-zinc-500">Invite & earn</span>
        </span>
      </button>
    </section>
  );
}
