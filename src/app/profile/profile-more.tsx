"use client";

import Link from "next/link";
import { ArrowRight, Leaf, LifeBuoy } from "lucide-react";

export function ProfileMore() {
  return (
    <section className="mt-8">
      <div className="mb-4 px-1">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">More</p>
        <h2 className="mt-1 font-display text-xl font-bold tracking-tight text-zinc-950">Preferences &amp; help</h2>
        <p className="mt-1 text-sm text-zinc-500">Fine-tune how you browse and get support when you need it.</p>
      </div>
      <div className="overflow-hidden rounded-[24px] bg-white shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70">
        <Link href="/restaurants?veg=1" className="press group flex items-center justify-between gap-4 p-4 transition-colors hover:bg-zinc-50/80 sm:p-5">
          <span className="flex min-w-0 items-center gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/50">
              <Leaf className="size-[18px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-bold text-zinc-950">Veg mode</span>
              <span className="mt-0.5 block truncate text-[13px] text-zinc-500">Surface pure-veg kitchens first when you browse</span>
            </span>
          </span>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-zinc-50 text-zinc-400 ring-1 ring-zinc-200/70 transition-all group-hover:translate-x-0.5 group-hover:text-zinc-600">
            <ArrowRight className="size-4" />
          </span>
        </Link>
        <div className="mx-5 h-px bg-zinc-100" />
        <Link href="/contact" className="press group flex items-center justify-between gap-4 p-4 transition-colors hover:bg-zinc-50/80 sm:p-5">
          <span className="flex min-w-0 items-center gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-[#fff1f2] text-[#ef4f5f] ring-1 ring-[#ef4f5f]/10">
              <LifeBuoy className="size-[18px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-bold text-zinc-950">Help &amp; support</span>
              <span className="mt-0.5 block truncate text-[13px] text-zinc-500">Get help with orders, payments and refunds</span>
            </span>
          </span>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-zinc-50 text-zinc-400 ring-1 ring-zinc-200/70 transition-all group-hover:translate-x-0.5 group-hover:text-zinc-600">
            <ArrowRight className="size-4" />
          </span>
        </Link>
      </div>
    </section>
  );
}
