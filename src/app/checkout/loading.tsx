import { Suspense } from "react";

export default function CheckoutLoading() {
  return (
    <div className="mx-auto max-w-5xl px-4 pb-10 pt-8 md:mx-0 md:max-w-none md:px-6">
      <div className="skeleton h-12 w-1/3 rounded mb-6 md:mb-8" />
      <div className="grid grid-cols-1 gap-5 md:mt-5 lg:grid-cols-[1fr_340px] lg:gap-6">
        <div className="space-y-5">
          <div className="skeleton h-64 w-full rounded-2xl" />
          <div className="skeleton h-48 w-full rounded-2xl" />
          <div className="skeleton h-48 w-full rounded-2xl" />
        </div>
        <aside className="hidden lg:block">
          <div className="skeleton h-64 w-full rounded-2xl" />
        </aside>
      </div>
    </div>
  );
}