import { Suspense } from "react";

export default function PartnerMenuBulkLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 md:mx-0 md:max-w-none md:px-6">
      <header className="mb-6">
        <div className="skeleton h-8 w-40 rounded" />
        <div className="mt-2 skeleton h-6 w-64 rounded" />
      </header>
      <div className="space-y-4">
        <div className="skeleton h-20 w-full rounded-2xl" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton h-48 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    </div>
  );
}