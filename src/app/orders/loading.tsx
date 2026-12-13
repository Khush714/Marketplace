import { Suspense } from "react";

export default function OrdersLoading() {
  return (
    <div className="mx-auto max-w-3xl px-4 pb-12 pt-6 md:mx-0 md:max-w-none md:px-6 md:pt-9">
      <header className="mb-6">
        <div className="skeleton h-6 w-40 rounded" />
        <div className="mt-2 skeleton h-12 w-48 rounded" />
      </header>
      <div className="space-y-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton h-40 rounded-3xl" />
        ))}
      </div>
    </div>
  );
}