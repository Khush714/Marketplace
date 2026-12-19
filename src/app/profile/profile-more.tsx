"use client";

import Link from "next/link";
import { ArrowRight, Leaf, LifeBuoy } from "lucide-react";

export function ProfileMore() {
  return (
    <section className="mt-7">
      <div className="mb-3 px-1">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">More</p>
        <h2 className="mt-1 font-display text-xl font-bold tracking-tight text-zinc-900">Preferences &amp; help</h2>
      </div>
      <div className="divide-y divide-zinc-100 overflow-hidden rounded-2xl bg-white ring-1 ring-zinc-200/80">
        <Link href="/restaurants?veg=1" className="press flex items-center justify-between gap-3 p-4 hover:bg-zinc-50">
          <span className="flex min-w-0 items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
              <Leaf className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-zinc-900">Veg mode</span>
              <span className="block truncate text-xs text-zinc-500">Surface pure-veg kitchens first in browse</span>
            </span>
          </span>
          <ArrowRight className="size-4 shrink-0 text-zinc-400" />
        </Link>
        <Link href="/contact" className="press flex items-center justify-between gap-3 p-4 hover:bg-zinc-50">
          <span className="flex min-w-0 items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#fff1f2] text-[#ef4f5f]">
              <LifeBuoy className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-zinc-900">Help &amp; support</span>
              <span className="block truncate text-xs text-zinc-500">Orders, payments and refunds</span>
            </span>
          </span>
          <ArrowRight className="size-4 shrink-0 text-zinc-400" />
        </Link>
      </div>
    </section>
  );
}
