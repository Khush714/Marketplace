import { Suspense } from "react";

export default function OrderTrackTokenLoading() {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center px-4 text-center">
      <div className="skeleton mx-auto size-28 rounded-full" />
      <div className="skeleton mx-auto mt-8 h-9 w-64" />
      <div className="skeleton mx-auto mt-4 h-5 w-80" />
    </div>
  );
}