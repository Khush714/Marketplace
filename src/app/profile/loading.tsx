export default function ProfileLoading() {
  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 pt-7 md:px-6 [color-scheme:light]">
      <div className="rounded-[32px] bg-[#f6f7f9] p-3 shadow-[0_24px_80px_rgba(0,0,0,0.28)] ring-1 ring-white/5 sm:p-5">
        <header className="mb-4 px-1">
          <div className="h-3 w-24 animate-pulse rounded bg-[#ef4f5f]/25" />
          <div className="mt-3 h-9 w-40 animate-pulse rounded-xl bg-zinc-200" />
          <div className="mt-2 h-4 w-64 animate-pulse rounded bg-zinc-200/80" />
        </header>

        <div className="overflow-hidden rounded-[26px] bg-white ring-1 ring-zinc-200/80">
          <div className="h-1.5 bg-gradient-to-r from-[#ef4f5f] via-[#ff8a5c] to-[#f7b733]" />
          <div className="p-5 sm:p-6">
            <div className="flex items-center gap-4">
              <div className="size-16 shrink-0 animate-pulse rounded-2xl bg-zinc-100" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3 w-20 animate-pulse rounded bg-zinc-100" />
                <div className="h-6 w-48 animate-pulse rounded bg-zinc-200" />
                <div className="h-4 w-56 animate-pulse rounded bg-zinc-100" />
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-white p-4 ring-1 ring-zinc-200/80">
              <div className="size-4 animate-pulse rounded bg-zinc-100" />
              <div className="mt-3 h-5 w-14 animate-pulse rounded bg-zinc-200" />
              <div className="mt-2 h-3 w-16 animate-pulse rounded bg-zinc-100" />
            </div>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3 rounded-2xl bg-white p-3.5 ring-1 ring-zinc-200/80">
              <div className="size-9 shrink-0 animate-pulse rounded-xl bg-zinc-100" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3 w-16 animate-pulse rounded bg-zinc-200" />
                <div className="h-2.5 w-20 animate-pulse rounded bg-zinc-100" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
