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
    <section id="favorites" className="mt-6 scroll-mt-24 sm:mt-8">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2 px-2 sm:mb-4 sm:gap-3 sm:px-1">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#ef4f5f] sm:tracking-[0.18em]">Saved places</p>
          <h2 className="mt-1 flex items-center gap-2 font-display text-lg font-bold tracking-tight text-zinc-950 sm:text-xl">
            <Heart className="size-[18px] text-[#ef4f5f]" /> Favorites
          </h2>
          <p className="mt-1 text-[13px] text-zinc-500 sm:text-sm">Your go-to spots, ready when cravings hit.</p>
        </div>
        {favorites !== null && (
          <span className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[11px] font-semibold text-zinc-600 shadow-sm ring-1 ring-zinc-200/70">
            <span className="size-1.5 rounded-full bg-[#ef4f5f]" />
            {count} saved
          </span>
        )}
      </div>

      {favorites === null ? (
        <div className="space-y-2.5 sm:space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-[86px] rounded-[20px] sm:h-[92px] sm:rounded-[22px]" />
          ))}
        </div>
      ) : favorites.length === 0 ? (
        <div className="rounded-[22px] border border-dashed border-zinc-300/90 bg-white/60 px-5 py-8 text-center sm:rounded-[24px] sm:px-6 sm:py-10">
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-[#fff1f2] text-[#ef4f5f]">
            <Heart className="size-5" />
          </span>
          <p className="mx-auto mt-4 max-w-sm text-[13px] leading-relaxed text-zinc-500 sm:text-sm">
            {signedIn ? (
              <>No favourites yet. Tap the heart on any restaurant and it&apos;ll be waiting for you here.</>
            ) : (
              <>Save the places you love. Tap the heart on any restaurant to build your shortlist.</>
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5 sm:space-y-3">
          {favorites.map((r) => (
            <div
              key={r.slug}
              className="group flex items-center gap-2.5 rounded-[20px] bg-white p-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 transition-all duration-200 hover:shadow-[0_12px_32px_rgba(24,24,27,0.07)] hover:ring-zinc-300/80 sm:gap-3 sm:rounded-[22px] sm:p-3"
            >
              <Link href={`/restaurants/${r.slug}`} className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3.5">
                <span className="relative size-14 shrink-0 overflow-hidden rounded-xl bg-zinc-100 ring-1 ring-zinc-200/60 sm:size-[68px] sm:rounded-2xl">
                  <Image
                    src={r.imageUrl}
                    alt=""
                    fill
                    sizes="(max-width: 639px) 56px, 68px"
                    placeholder="blur"
                    blurDataURL={BLUR_DATA}
                    className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </span>
                <span className="min-w-0 flex-1 py-0.5">
                  <span className="block truncate text-[14px] font-bold tracking-tight text-zinc-950 sm:text-[15px]">{r.name}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-zinc-500 sm:mt-1.5 sm:gap-x-2 sm:text-xs">
                    <span className="truncate">{r.cuisines.slice(0, 2).join(" • ") || "Restaurant"}</span>
                    <span aria-hidden className="text-zinc-300">•</span>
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
                className="press grid size-9 shrink-0 place-items-center rounded-full bg-[#fff8f8] text-[#ef4f5f] ring-1 ring-[#ef4f5f]/10 transition-colors hover:bg-[#fff1f2] sm:mr-1 sm:size-10"
              >
                <Heart className="size-[17px] fill-current sm:size-[18px]" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
