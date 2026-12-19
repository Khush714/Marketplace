export default function ProfileLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-7 md:px-6 [color-scheme:light]">
      <div className="relative overflow-hidden rounded-[36px] bg-[#f7f7f8] p-3 shadow-[0_30px_100px_rgba(0,0,0,0.32)] ring-1 ring-white/10 sm:p-6">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-56 bg-[radial-gradient(ellipse_70%_80%_at_15%_0%,rgba(239,79,95,0.12),transparent_65%),radial-gradient(ellipse_50%_60%_at_85%_10%,rgba(255,179,71,0.14),transparent_60%)]" />
        <header className="relative mb-5 px-1">
          <div className="h-3 w-28 animate-pulse rounded bg-[#ef4f5f]/20" />
          <div className="mt-3 h-10 w-40 animate-pulse rounded-xl bg-zinc-200" />
          <div className="mt-3 h-4 w-72 max-w-full animate-pulse rounded bg-zinc-200/80" />
        </header>

        <div className="relative overflow-hidden rounded-[30px] bg-white ring-1 ring-zinc-200/70">
          <div className="h-1.5 bg-gradient-to-r from-[#ef4f5f] via-[#ff8a5c] to-[#f7b733]" />
          <div className="p-5 sm:p-7">
            <div className="flex items-center gap-4 sm:gap-5">
              <div className="size-[72px] shrink-0 animate-pulse rounded-[22px] bg-zinc-100" />
              <div className="min-w-0 flex-1 space-y-2.5">
                <div className="h-3 w-28 animate-pulse rounded bg-zinc-100" />
                <div className="h-7 w-52 max-w-full animate-pulse rounded bg-zinc-200" />
                <div className="h-4 w-64 max-w-full animate-pulse rounded bg-zinc-100" />
                <div className="h-4 w-80 max-w-full animate-pulse rounded bg-zinc-100" />
              </div>
            </div>
          </div>
        </div>

        <div className="relative mt-5">
          <div className="mb-2.5 h-3 w-20 animate-pulse rounded bg-zinc-200/80 px-1" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="rounded-2xl bg-white p-4 ring-1 ring-zinc-200/70">
                <div className="size-9 animate-pulse rounded-xl bg-zinc-100" />
                <div className="mt-3 h-6 w-14 animate-pulse rounded bg-zinc-200" />
                <div className="mt-2 h-3 w-16 animate-pulse rounded bg-zinc-100" />
              </div>
            ))}
          </div>
        </div>

        <div className="relative mt-6">
          <div className="mb-2.5 h-3 w-24 animate-pulse rounded bg-zinc-200/80" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-3 rounded-2xl bg-white p-3.5 ring-1 ring-zinc-200/70">
                <div className="size-10 shrink-0 animate-pulse rounded-xl bg-zinc-100" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="h-3.5 w-16 animate-pulse rounded bg-zinc-200" />
                  <div className="h-2.5 w-20 animate-pulse rounded bg-zinc-100" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
