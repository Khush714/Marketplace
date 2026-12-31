"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  ChefHat,
  Clock3,
  Coffee,
  Cookie,
  Croissant,
  Drumstick,
  Fish,
  Flame,
  Pizza,
  Salad,
  Sandwich,
  Search,
  Soup,
  Sparkles,
  Star,
  UtensilsCrossed,
  type LucideIcon,
} from "lucide-react";
import { useSearch } from "@/components/search-overlay";
import {
  CountUp,
  Magnetic,
  Scramble,
  WordReveal,
  cssVars,
} from "@/components/motion-primitives";
import { cn, greetingFor, withLoc } from "@/lib/domain";
import { useLocation } from "@/lib/location";
import { useProfileIdentity } from "@/lib/profile";

const CRAVINGS = ["extraordinary", "fiery", "handmade", "midnight-worthy", "indulgent"];

const CATEGORIES: Array<{ label: string; q: string; Icon: LucideIcon; tint: string }> = [
  { label: "Burgers", q: "Burgers", Icon: Sandwich, tint: "text-ember-400" },
  { label: "Pizza", q: "Pizza", Icon: Pizza, tint: "text-chili-400" },
  { label: "Sushi", q: "Sushi", Icon: Fish, tint: "text-berry-400" },
  { label: "Ramen", q: "Ramen", Icon: Soup, tint: "text-gold-400" },
  { label: "Biryani", q: "Biryani", Icon: UtensilsCrossed, tint: "text-ember-400" },
  { label: "Indian", q: "North Indian", Icon: Flame, tint: "text-chili-400" },
  { label: "Tacos", q: "Mexican", Icon: ChefHat, tint: "text-mint-400" },
  { label: "Fried", q: "Fried Chicken", Icon: Drumstick, tint: "text-gold-400" },
  { label: "Healthy", q: "Healthy", Icon: Salad, tint: "text-mint-400" },
  { label: "Pasta", q: "Italian", Icon: Croissant, tint: "text-ember-300" },
  { label: "Desserts", q: "Desserts", Icon: Cookie, tint: "text-berry-400" },
  { label: "Cafe", q: "Cafe", Icon: Coffee, tint: "text-gold-400" },
];

export function HomeHero({ restaurantCount }: { restaurantCount: number }) {
  const { open } = useSearch();
  const { name } = useProfileIdentity();
  const { locality } = useLocation();
  const [greeting, setGreeting] = useState("Good evening");

  useEffect(() => {
    setGreeting(greetingFor());
  }, []);

  return (
    <section className="relative mx-auto max-w-6xl px-4 pt-6 md:mx-0 md:max-w-none md:px-6 md:pt-10">
      {/* Focal glow — a brightness accent, not a second motion source.
          This was a second full-width morphing aurora field, running the same
          `animate-morph`/`animate-aurora` pair as the global ambience with a
          near-identical gradient, so the home route carried two competing
          backgrounds instead of one. `morph` also animated border-radius, so
          every frame repainted both blobs and re-ran the blur and the blend
          behind them, and `parallax-far` re-composited that blend again on
          every scroll frame.

          What is left is the hero's actual job: making the headline sit in
          brighter light than the rest of the page. It still moves, on
          `aurora` alone, which is transform-only and therefore promoted to its
          own layer and rastered once. Blur, blend and phone behaviour are in
          CSS ("hero glow" in globals.css), alongside the ambient modes.

          The box clips itself, and that is not cosmetic. This glow was the
          single reason the whole home route could be panned sideways on a
          phone: `-right-10` on the inner blob pushed 60px past the right edge
          of a 390px viewport, which widened the document to 450 and — because
          the layout viewport follows the document on mobile — left
          `window.innerWidth` reporting 450 too. Every `position: fixed`
          `inset-0` decoration on the route then sized itself to that inflated
          viewport, so the damage was self-sustaining. Nothing was visible out
          there to explain it: the blob is `-z-10`, `pointer-events-none`, and
          `.hero-glow-blob` drops its blur entirely on phones, leaving a 16%
          alpha gradient fading to nothing.

          So `max-w-full` keeps the glow inside the section rather than letting
          it claim 110% of the viewport, and `overflow-hidden` trims the
          `-right-10` bleed at the wrapper instead of at the screen edge. The
          rendered result is unchanged — the glow is a `closest-side` radial
          gradient, so losing 39px off a 429px ellipse is not visible, and the
          bleed still runs off both edges exactly as before. */}
      <div
        aria-hidden
        className="hero-glow pointer-events-none absolute -top-24 left-1/2 -z-10 h-[420px] w-[860px] max-w-full -translate-x-1/2 overflow-hidden"
      >
        <div className="hero-glow-blob hero-glow-blob--a absolute inset-0 bg-[radial-gradient(closest-side,rgba(255,120,70,0.22),transparent_72%)]" />
        <div className="hero-glow-blob absolute -right-10 top-16 h-64 w-64 bg-[radial-gradient(closest-side,rgba(196,161,255,0.16),transparent_72%)]" />
      </div>

      {/* greeting */}
      <p className="animate-rise flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.22em] text-ember-400">
        <Sparkles className="size-3.5 animate-glow-breathe" />
        {greeting}
        {name ? `, ${name.split(" ")[0]}` : ""}
      </p>

      {/* headline — masked word reveal */}
      <h1 className="mt-3 max-w-3xl font-display text-[34px] font-bold leading-[1.05] tracking-tight text-cream-50 sm:text-[42px] md:text-6xl">
        <WordReveal text="Craving something" delay={80} step={95} />
        <br />
        <span className="text-gradient-flow">
          <Scramble words={CRAVINGS} />
        </span>
        <span className="mask-word ml-2">
          <span className="animate-word-up inline-block" style={cssVars({ animationDelay: "420ms" })}>
            tonight?
          </span>
        </span>
      </h1>

      <p
        className="animate-rise mt-4 max-w-md text-base leading-relaxed text-cream-400"
        style={cssVars({ animationDelay: "520ms" })}
      >
        The city&apos;s most-loved kitchens, curated — hand-tossed, flame-kissed and delivered in minutes.
      </p>

      {/* magnetic search trigger */}
      <Magnetic className="animate-rise mt-5 hidden w-full max-w-xl md:mt-6 md:block" strength={0.16} max={9}>
        <button
          type="button"
          onClick={open}
          className="hero-discover-trigger press group relative flex w-full items-center gap-3 overflow-hidden rounded-2xl glass px-5 py-4 text-left transition-all duration-300 hover:bg-white/10"
          style={cssVars({ animationDelay: "600ms" })}
        >
          <span className="absolute inset-0 rounded-2xl [background:radial-gradient(60%_120%_at_0%_50%,rgba(255,158,67,0.15),transparent_70%)]" />
          <span
            aria-hidden
            className="sheen-band absolute inset-y-0 -left-1/3 w-1/3 opacity-0 group-hover:animate-sheen group-hover:opacity-100"
          />
          <Search className="relative size-5 shrink-0 text-ember-400 transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6" />
          <span className="relative flex-1 truncate text-[15px] text-cream-500 transition-colors group-hover:text-cream-300">
            Search “truffle fries”, “biryani”, “ramen”…
          </span>
          <span className="relative hidden items-center gap-1 rounded-full bg-white/8 px-3 py-1.5 text-xs font-semibold text-cream-300 md:flex">
            Discover <ArrowRight className="size-3.5 transition-transform duration-300 group-hover:translate-x-0.5" />
          </span>
        </button>
      </Magnetic>

      {/* stats — odometer roll-up */}
      <div
        className="animate-rise mt-5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-cream-500 md:mt-4 md:gap-x-4"
        style={cssVars({ animationDelay: "680ms" })}
      >
        <span className="flex items-center gap-1.5">
          <span className="relative flex size-1.5" aria-hidden>
            <span className="animate-dot-ping absolute inline-flex h-full w-full rounded-full bg-mint-400" />
            <span className="relative inline-flex size-1.5 rounded-full bg-mint-400" />
          </span>
          <CountUp to={restaurantCount} className="font-semibold text-cream-300" /> kitchens open now
        </span>
        <span className="flex items-center gap-1.5">
          <Clock3 className="size-3.5 text-ember-400" />
          <CountUp to={15} className="font-semibold text-cream-300" /> min fastest delivery
        </span>
        <span className="flex items-center gap-1.5">
          <Star className="size-3.5 fill-gold-400 text-gold-400" />
          <CountUp to={46} className="font-semibold text-cream-300" format={(n) => (n / 10).toFixed(1)} /> average
          rating
        </span>
      </div>

      {/* categories */}
      <div className="mt-8 md:mt-7">
        <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.2em] text-cream-500 md:hidden">What’s on your mind?</p>
        <p className="mb-3 hidden text-[11px] font-bold uppercase tracking-[0.2em] text-cream-500 md:block">What’s on your mind?</p>

        <div className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 md:hidden">
          {CATEGORIES.map(({ label, q, Icon, tint }, i) => (
            <Link
              key={label}
              href={withLoc(`/restaurants?cuisine=${encodeURIComponent(q)}`, locality.key)}
              data-reveal="zoom"
              style={cssVars({ "--rd": `${i * 45}ms` })}
              className="press group flex w-[72px] shrink-0 flex-col items-center gap-2"
            >
              <span className="grid size-14 place-items-center rounded-full border border-white/8 bg-white/[0.045] shadow-hairline transition-all duration-300 group-hover:-translate-y-0.5 group-hover:border-white/20 group-hover:bg-white/10">
                <Icon
                  className={cn(
                    "size-6 transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6",
                    tint,
                  )}
                />
              </span>
              <span className="text-center text-[11px] font-medium leading-tight text-cream-300">{label}</span>
            </Link>
          ))}
        </div>

        <div className="no-scrollbar mask-fade-x -mx-4 hidden gap-2.5 overflow-x-auto px-4 pb-1 md:mx-0 md:flex md:flex-wrap md:gap-2 md:px-0">
          {CATEGORIES.map(({ label, q, Icon, tint }, i) => (
            <Link
              key={label}
              href={withLoc(`/restaurants?cuisine=${encodeURIComponent(q)}`, locality.key)}
              data-reveal="zoom"
              style={cssVars({ "--rd": `${i * 45}ms` })}
              className="press group flex shrink-0 items-center gap-2 rounded-full border border-white/8 bg-white/[0.045] py-2 pl-3 pr-4 transition-all duration-300 hover:-translate-y-0.5 hover:border-white/20 hover:bg-white/10"
            >
              <Icon
                className={cn(
                  "size-4 transition-transform duration-300 group-hover:scale-125 group-hover:-rotate-12",
                  tint,
                )}
              />
              <span className="text-sm font-medium text-cream-200">{label}</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
