import { CardGridSkeleton, RailSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <div className="pb-8" aria-busy="true">
      <div className="mx-auto max-w-6xl px-4 pt-6 md:px-6 md:pt-10">
        <div className="skeleton h-3 w-32" />
        <div className="skeleton mt-3 h-10 w-[min(100%,640px)]" />
        <div className="skeleton mt-2 h-10 w-[min(100%,520px)]" />
        <div className="skeleton mt-4 h-4 w-[min(100%,420px)]" />
        <div className="mt-5 flex gap-2">
          <div className="skeleton h-8 w-28 rounded-full" />
          <div className="skeleton h-8 w-24 rounded-full" />
          <div className="skeleton h-8 w-32 rounded-full" />
        </div>
        <div className="no-scrollbar mt-7 flex gap-3 overflow-hidden md:gap-2.5">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="skeleton size-14 shrink-0 rounded-full md:h-9 md:w-24 md:rounded-full" />
          ))}
        </div>
      </div>

      <div className="mt-8 border-y border-white/6 py-3 md:mt-10">
        <div className="skeleton mx-auto h-3 w-[80%] max-w-3xl" />
      </div>

      <div className="mx-auto mt-8 max-w-6xl px-4 md:mt-9 md:px-6">
        <div className="skeleton h-6 w-44" />
        <div className="no-scrollbar mt-4 flex gap-2.5 overflow-hidden">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="skeleton h-[70px] w-[230px] shrink-0 rounded-2xl md:w-[250px]" />
          ))}
        </div>
      </div>

      <section className="mx-auto mt-10 max-w-6xl px-4 md:mt-12 md:px-6">
        <div className="skeleton h-6 w-48" />
        <div className="mt-4">
          <RailSkeleton count={4} />
        </div>
      </section>

      <section className="mx-auto mt-10 max-w-6xl px-4 md:mt-12 md:px-6">
        <div className="skeleton h-6 w-56" />
        <div className="mt-4">
          <CardGridSkeleton count={8} />
        </div>
      </section>

      <section className="mx-auto mt-10 max-w-6xl px-4 md:mt-12 md:px-6">
        <div className="skeleton h-6 w-40" />
        <div className="mt-4">
          <RailSkeleton count={5} />
        </div>
      </section>
    </div>
  );
}
