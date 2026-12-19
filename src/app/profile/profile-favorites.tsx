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
    <section id="favorites" className="mt-7 scroll-mt-24">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">Saved places</p>
          <h2 className="mt-1 flex items-center gap-2 font-display text-xl font-bold tracking-tight text-zinc-900">
            <Heart className="size-4.5 text-[#ef4f5f]" /> Favorites
          </h2>
        </div>
        {favorites !== null && (
          <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-500 ring-1 ring-zinc-200/80">
            {count} saved
          </span>
        )}
      </div>

      {favorites === null ? (
        <div className="space-y-2.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-[84px] rounded-2xl" />
          ))}
        </div>
      ) : favorites.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/70 px-5 py-8 text-center text-sm text-zinc-500">
          {signedIn ? (
            <>No saved favorites on your account yet. Tap the heart on any restaurant to add one.</>
          ) : (
            <>Tap the heart on any restaurant to pin it here.</>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {favorites.map((r) => (
            <div
              key={r.slug}
              className="group flex items-center gap-3 rounded-2xl bg-white p-3 ring-1 ring-zinc-200/80 transition-all hover:ring-[#ef4f5f]/30"
            >
              <Link href={`/restaurants/${r.slug}`} className="flex min-w-0 flex-1 items-center gap-3">
                <span className="relative size-16 shrink-0 overflow-hidden rounded-xl bg-zinc-100">
                  <Image
                    src={r.imageUrl}
                    alt=""
                    fill
                    sizes="64px"
                    placeholder="blur"
                    blurDataURL={BLUR_DATA}
                    className="object-cover"
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-zinc-900">{r.name}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 truncate text-xs text-zinc-500">
                    <span className="truncate">{r.cuisines.slice(0, 2).join(" · ") || "Restaurant"}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock3 className="size-3" /> {r.deliveryMinutes} min
                    </span>
                  </span>
                </span>
              </Link>
              <button
                type="button"
                aria-label={`Remove ${r.name} from favorites`}
                onClick={() => void onRemove(r.slug)}
                className="press grid size-9 shrink-0 place-items-center rounded-full text-[#ef4f5f] transition-colors hover:bg-[#fff1f2]"
              >
                <Heart className="size-4.5 fill-current" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
