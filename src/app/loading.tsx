import { Suspense } from "react";

export default function Loading() {
  return (
    <div className="fixed inset-0 bg-void flex items-center justify-center z-50">
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="relative size-12">
          <svg className="absolute inset-0" viewBox="0 0 100 100">
            <circle
              cx="50"
              cy="50"
              r="45"
              fill="none"
              stroke="url(#gradient)"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray="251.2"
              strokeDashoffset="0"
              style={{ animation: "spin 1s linear infinite" }}
            >
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 50 50"
                to="360 50 50"
                dur="1s"
                repeatCount="indefinite"
              />
            </circle>
            <defs>
              <linearGradient id="gradient" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#ff9e43" />
                <stop offset="100%" stopColor="#ff5a3c" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <p className="text-sm font-semibold text-cream-500">Loading…</p>
      </div>
    </div>
  );
}