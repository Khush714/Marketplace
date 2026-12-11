"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import { BLUR_DATA } from "@/components/atoms";
import { cn } from "@/lib/domain";
import { usePerformanceMode } from "@/lib/performance-mode";

/**
 * Cover art for a restaurant page. The slow scroll drift is a finishing touch,
 * not a page dependency: it only runs on the full performance tier and stops
 * at the end of the hero, so the image never separates from its scrim.
 */
export function RestaurantHeroArt({ src, alt }: { src: string; alt: string }) {
  const layer = useRef<HTMLDivElement>(null);
  const full = usePerformanceMode().mode === "full";

  useEffect(() => {
    if (!full) return;
    let frame = 0;

    const paint = () => {
      frame = 0;
      const el = layer.current;
      if (!el) return;
      const travelled = Math.min(Math.max(window.scrollY, 0), 380);
      el.style.transform = `translate3d(0, ${(travelled * 0.22).toFixed(1)}px, 0) scale(1.08)`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };

    paint();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [full]);

  return (
    <>
      <div
        ref={layer}
        className={cn("absolute inset-0", full && "will-change-transform")}
      >
        <Image
          src={src}
          alt={alt}
          fill
          priority
          sizes="100vw"
          placeholder="blur"
          blurDataURL={BLUR_DATA}
          className="object-cover"
        />
      </div>
      <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-transparent to-void" />
      <div className="absolute inset-0 bg-[radial-gradient(80%_60%_at_50%_100%,rgba(255,110,60,0.12),transparent_70%)]" />
    </>
  );
}
