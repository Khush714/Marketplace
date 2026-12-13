import { Suspense } from "react";

export default function PartnerConnectLoading() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 md:mx-0 md:max-w-none md:px-6 text-center">
      <div className="skeleton h-12 w-32 rounded mx-auto mb-4" />
      <div className="skeleton h-8 w-64 mx-auto mb-4" />
      <div className="skeleton h-6 w-48 mx-auto" />
    </div>
  );
}