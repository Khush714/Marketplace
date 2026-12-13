import { Suspense } from "react";

export default function RestaurantDetailLoading() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:mx-0 md:max-w-none md:px-6">
      <div className="skeleton h-96 w-full rounded-3xl mb-6" />
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <div className="md:col-span-2 space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-10 w-3/4 rounded" />
          ))}
        </div>
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-12 w-full rounded-xl" />
          ))}
        </div>
      </div>
    </div>
  );
}