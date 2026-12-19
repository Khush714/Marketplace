export default function ProfileLoading() {
  return (
    <div className="mx-auto max-w-6xl px-3 pb-12 pt-5 sm:px-6 sm:pb-16 sm:pt-7 [color-scheme:light]">
      <div className="relative overflow-hidden rounded-[28px] bg-[#f7f7f8] p-2 shadow-[0_18px_60px_rgba(0,0,0,0.3)] ring-1 ring-white/10 sm:rounded-[36px] sm:p-6">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-[radial-gradient(ellipse_70%_80%_at_15%_0%,rgba(239,79,95,0.1),transparent_65%),radial-gradient(ellipse_50%_60%_at_85%_10%,rgba(255,179,71,0.12),transparent_60%)] sm:h-56" />
        <header className="relative mb-4 px-2 sm:mb-5 sm:px-1">
          <div className="h-3 w-24 animate-pulse rounded bg-[#ef4f5f]/20 sm:w-28" />
          <div className="mt-2.5 h-8 w-36 animate-pulse rounded-xl bg-zinc-200 sm:mt-3 sm:h-10 sm:w-40" />
          <div className="mt-2 h-4 w-56 max-w-full animate-pulse rounded bg-zinc-200/80 sm:mt-3 sm:w-72" />
        </header>

        <div className="relative overflow-hidden rounded-[26px] bg-white ring-1 ring-zinc-200/70 sm:rounded-[30px]">
          <div className="h-1.5 bg-gradient-to-r from-[#ef4f5f] via-[#ff8a5c] to-[#f7b733]" />
          <div className="p-4 sm:p-7">
            <div className="flex items-center gap-3.5 sm:gap-5">
              <div className="size-16 shrink-0 animate-pulse rounded-[20px] bg-zinc-100 sm:size-[72px] sm:rounded-[22px]" />
              <div className="min-w-0 flex-1 space-y-2 sm:space-y-2.5">
                <div className="h-3 w-24 animate-pulse rounded bg-zinc-100 sm:w-28" />
                <div className="h-6 w-40 max-w-full animate-pulse rounded bg-zinc-200 sm:h-7 sm:w-52" />
                <div className="h-4 w-48 max-w-full animate-pulse rounded bg-zinc-100 sm:w-64" />
                <div className="hidden h-4 w-64 max-w-full animate-pulse rounded bg-zinc-100 sm:block sm:w-80" />
              </div>
            </div>
          </div>
        </div>

        <div className="relative mt-4 sm:mt-5">
          <div className="mb-2 h-3 w-20 animate-pulse rounded bg-zinc-200/80 px-2 sm:mb-2.5 sm:px-1" />
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="min-h-[102px] rounded-2xl bg-white p-3 ring-1 ring-zinc-200/70 sm:min-h-0 sm:p-4">
                <div className="size-8 animate-pulse rounded-xl bg-zinc-100 sm:size-9" />
                <div className="mt-2.5 h-5 w-12 animate-pulse rounded bg-zinc-200 sm:mt-3 sm:h-6 sm:w-14" />
                <div className="mt-2 h-3 w-14 animate-pulse rounded bg-zinc-100 sm:w-16" />
              </div>
            ))}
          </div>
        </div>

        <div className="relative mt-5 sm:mt-6">
          <div className="mb-2 h-3 w-24 animate-pulse rounded bg-zinc-200/80 px-2 sm:mb-2.5 sm:px-1" />
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5 sm:gap-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex min-h-[104px] flex-col items-start gap-2.5 rounded-2xl bg-white p-3 ring-1 ring-zinc-200/70 sm:min-h-0 sm:flex-row sm:items-center sm:gap-3 sm:p-3.5">
                <div className="size-9 shrink-0 animate-pulse rounded-xl bg-zinc-100 sm:size-10" />
                <div className="w-full flex-1 space-y-2">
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
