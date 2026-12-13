import { Suspense } from "react";

export default function PartnerIntegrationsLoading() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:mx-0 md:max-w-none md:px-6">
      <header className="mb-6">
        <div className="skeleton h-8 w-40 rounded" />
        <div className="mt-2 skeleton h-6 w-64 rounded" />
      </header>
      <div className="space-y-4">
        <div className="skeleton h-20 w-full rounded-2xl" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="skeleton h-48 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    </div>
  );
}