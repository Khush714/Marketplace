import { Suspense } from "react";

export default function RestaurantsLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 md:mx-0 md:max-w-none md:px-6">
      <header className="mb-5">
        <div className="skeleton h-6 w-48 rounded" />
        <div className="mt-2 skeleton h-10 w-3/4 rounded" />
      </header>
      <div className="grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 lg:gap-x-4 lg:gap-y-6">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div key={i} className="skeleton h-72 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}