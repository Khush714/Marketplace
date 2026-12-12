import { Suspense } from "react";

export default function MerchantAppLoading() {
  return (
    <div className="h-full flex flex-col p-4 md:p-6 bg-void">
      <header className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="skeleton h-10 w-12 rounded-xl" />
          <div>
            <div className="skeleton h-6 w-32 rounded" />
            <div className="mt-1 skeleton h-4 w-24 rounded" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="skeleton h-10 w-24 rounded-full" />
          <div className="skeleton h-10 w-24 rounded-full" />
        </div>
      </header>
      <div className="flex-1 overflow-y-auto space-y-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-32 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}