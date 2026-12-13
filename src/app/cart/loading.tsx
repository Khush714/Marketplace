import { Suspense } from "react";

export default function CartLoading() {
  return (
    <div className="mx-auto max-w-4xl px-4 pb-12 pt-8 md:mx-0 md:max-w-none md:px-6">
      <header className="mb-6">
        <div className="skeleton h-8 w-24 rounded" />
      </header>
      <div className="space-y-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton h-32 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}