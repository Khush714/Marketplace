"use client";

import Image from "next/image";
import Link from "next/link";
import { Clock3, Heart } from "lucide-react";
import { BLUR_DATA } from "@/components/atoms";
import type { RestaurantDto } from "@/lib/types";

interface ProfileFavoritesProps {
  favorites: RestaurantDto[] | null;
  signedIn: boolean;
  onRemove: (slug: string) => void | Promise<void>;
}

export function ProfileFavorites({ favorites, signedIn, onRemove }: ProfileFavoritesProps) {
  const count = favorites?.length ?? 0;

  return (
    <section id="favorites" className="mt-8 scroll-mt-24">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">Saved places</p>
          <h2 className="mt-1 flex items-center gap-2 font-display text-xl font-bold tracking-tight text-zinc-950">
            <Heart className="size-[18px] text-[#ef4f5f]" /> Favorites
          </h2>
          <p className="mt-1 text-sm text-zinc-500">Your go-to spots, ready when cravings hit.</p>
        </div>
        {favorites !== null && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[11px] font-semibold text-zinc-600 shadow-sm ring-1 ring-zinc-200/70">
            <span className="size-1.5 rounded-full bg-[#ef4f5f]" />
            {count} saved
          </span>
        )}
      </div>

      {favorites === null ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-[92px] rounded-[22px]" />
          ))}
        </div>
      ) : favorites.length === 0 ? (
        <div className="rounded-[24px] border border-dashed border-zinc-300/90 bg-white/60 px-6 py-10 text-center">
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-[#fff1f2] text-[#ef4f5f]">
            <Heart className="size-5" />
          </span>
          <p className="mx-auto mt-4 max-w-sm text-sm leading-relaxed text-zinc-500">
            {signedIn ? (
              <>No favourites yet. Tap the heart on any restaurant and it&apos;ll be waiting for you here.</>
            ) : (
              <>Save the places you love. Tap the heart on any restaurant to build your shortlist.</>
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {favorites.map((r) => (
            <div
              key={r.slug}
              className="group flex items-center gap-3 rounded-[22px] bg-white p-3 shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_32px_rgba(24,24,27,0.07)] hover:ring-zinc-300/80"
            >
              <Link href={`/restaurants/${r.slug}`} className="flex min-w-0 flex-1 items-center gap-3.5">
                <span className="relative size-[68px] shrink-0 overflow-hidden rounded-2xl bg-zinc-100 ring-1 ring-zinc-200/60">
                  <Image
                    src={r.imageUrl}
                    alt=""
                    fill
                    sizes="68px"
                    placeholder="blur"
                    blurDataURL={BLUR_DATA}
                    className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </span>
                <span className="min-w-0 flex-1 py-0.5">
                  <span className="block truncate text-[15px] font-bold tracking-tight text-zinc-950">{r.name}</span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
                    <span className="truncate">{r.cuisines.slice(0, 2).join(" · ") || "Restaurant"}</span>
                    <span className="text-zinc-300">•</span>
                    <span className="inline-flex items-center gap-1 text-zinc-600">
                      <Clock3 className="size-3" /> {r.deliveryMinutes} min
                    </span>
                  </span>
                </span>
              </Link>
              <button
                type="button"
                aria-label={`Remove ${r.name} from favorites`}
                onClick={() => void onRemove(r.slug)}
                className="press mr-1 grid size-10 shrink-0 place-items-center rounded-full bg-[#fff8f8] text-[#ef4f5f] ring-1 ring-[#ef4f5f]/10 transition-colors hover:bg-[#fff1f2]"
              >
                <Heart className="size-[18px] fill-current" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}