"use client";

import Link from "next/link";
import { ArrowRight, Leaf, LifeBuoy } from "lucide-react";

export function ProfileMore() {
  return (
    <section className="mt-6 sm:mt-8">
      <div className="mb-3 px-2 sm:mb-4 sm:px-1">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#ef4f5f] sm:tracking-[0.18em]">More</p>
        <h2 className="mt-1 font-display text-lg font-bold tracking-tight text-zinc-950 sm:text-xl">Preferences &amp; help</h2>
        <p className="mt-1 text-[13px] text-zinc-500 sm:text-sm">Fine-tune how you browse and get support when you need it.</p>
      </div>
      <div className="overflow-hidden rounded-[22px] bg-white shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 sm:rounded-[24px]">
        <Link href="/restaurants?veg=1" className="press group flex min-h-[72px] items-center justify-between gap-3 p-3.5 transition-colors hover:bg-zinc-50/80 sm:min-h-0 sm:gap-4 sm:p-5">
          <span className="flex min-w-0 items-center gap-3 sm:gap-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/50 sm:size-11 sm:rounded-2xl">
              <Leaf className="size-[18px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-bold text-zinc-950 sm:text-[15px]">Veg mode</span>
              <span className="mt-0.5 block truncate text-[12px] text-zinc-500 sm:text-[13px]">Surface pure-veg kitchens first when you browse</span>
            </span>
          </span>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-zinc-50 text-zinc-400 ring-1 ring-zinc-200/70 transition-all group-hover:translate-x-0.5 group-hover:text-zinc-600">
            <ArrowRight className="size-4" />
          </span>
        </Link>
        <div className="mx-4 h-px bg-zinc-100 sm:mx-5" />
        <Link href="/contact" className="press group flex min-h-[72px] items-center justify-between gap-3 p-3.5 transition-colors hover:bg-zinc-50/80 sm:min-h-0 sm:gap-4 sm:p-5">
          <span className="flex min-w-0 items-center gap-3 sm:gap-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#fff1f2] text-[#ef4f5f] ring-1 ring-[#ef4f5f]/10 sm:size-11 sm:rounded-2xl">
              <LifeBuoy className="size-[18px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-bold text-zinc-950 sm:text-[15px]">Help &amp; support</span>
              <span className="mt-0.5 block truncate text-[12px] text-zinc-500 sm:text-[13px]">Get help with orders, payments and refunds</span>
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
