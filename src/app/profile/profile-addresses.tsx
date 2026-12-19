"use client";

import { House, MapPin, Plus, Trash2 } from "lucide-react";

export interface ProfileAddressRow {
  id: string;
  label: string;
  text: string;
  isDefault?: boolean;
}

interface ProfileAddressesProps {
  addresses: ProfileAddressRow[];
  signedIn: boolean;
  loaded: boolean;
  allowDelete: boolean;
  showForm: boolean;
  label: string;
  text: string;
  onLabelChange: (value: string) => void;
  onTextChange: (value: string) => void;
  onAdd: () => void | Promise<void>;
  onRemove: (id: string) => void | Promise<void>;
  onShowForm: () => void;
  onHideForm: () => void;
}

export function ProfileAddresses({
  addresses,
  signedIn,
  loaded,
  allowDelete,
  showForm,
  label,
  text,
  onLabelChange,
  onTextChange,
  onAdd,
  onRemove,
  onShowForm,
  onHideForm,
}: ProfileAddressesProps) {
  return (
    <section id="addresses" className="mt-8 scroll-mt-24">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">Delivery</p>
          <h2 className="mt-1 flex items-center gap-2 font-display text-xl font-bold tracking-tight text-zinc-950">
            <MapPin className="size-[18px] text-[#ef4f5f]" /> Addresses
          </h2>
          <p className="mt-1 text-sm text-zinc-500">
            {signedIn ? "Saved to your account for a faster checkout." : "Make ordering home feel effortless."}
          </p>
        </div>
        {!showForm && (
          <button
            type="button"
            onClick={onShowForm}
            className="press inline-flex items-center gap-1.5 rounded-xl bg-[#ef4f5f] px-4 py-2.5 text-xs font-bold text-white shadow-[0_8px_20px_rgba(239,79,95,0.2)] transition-all hover:bg-[#d94150]"
          >
            <Plus className="size-3.5" /> Add address
          </button>
        )}
      </div>

      <div className="space-y-3">
        {addresses.map((a) => (
          <div
            key={a.id}
            className="group flex items-start gap-4 rounded-[22px] bg-white p-4 shadow-[0_1px_2px_rgba(24,24,27,0.04)] ring-1 ring-zinc-200/70 transition-all duration-200 hover:shadow-[0_10px_28px_rgba(24,24,27,0.06)]"
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200/60">
              <House className="size-[18px]" />
            </span>
            <div className="min-w-0 flex-1 py-0.5">
              <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-zinc-950">
                {a.label}
                {a.isDefault && (
                  <span className="rounded-full bg-[#fff1f2] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#ef4f5f] ring-1 ring-[#ef4f5f]/10">
                    Default
                  </span>
                )}
              </p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-zinc-500">{a.text}</p>
            </div>
            {allowDelete && (
              <button
                type="button"
                aria-label={`Delete ${a.label}`}
                onClick={() => void onRemove(String(a.id))}
                className="press grid size-9 shrink-0 place-items-center rounded-full text-zinc-400 transition-colors hover:bg-[#fff1f2] hover:text-[#ef4f5f]"
              >
                <Trash2 className="size-4" />
              </button>
            )}
          </div>
        ))}
        {signedIn && !loaded && <div className="skeleton h-24 rounded-[22px]" />}
        {addresses.length === 0 && signedIn && loaded && (
          <div className="rounded-[24px] border border-dashed border-zinc-300/90 bg-white/60 px-6 py-10 text-center">
            <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-zinc-100 text-zinc-500">
              <MapPin className="size-5" />
            </span>
            <p className="mx-auto mt-4 max-w-sm text-sm leading-relaxed text-zinc-500">
              No saved addresses yet. Add one and your next checkout will feel instant.
            </p>
          </div>
        )}
      </div>

      {showForm && (
        <div className="animate-fade-in mt-4 space-y-3 rounded-[24px] border border-zinc-200/80 bg-white p-4 shadow-sm sm:p-5">
          <div>
            <p className="text-sm font-bold text-zinc-900">Add a new address</p>
            <p className="mt-0.5 text-xs text-zinc-500">We&apos;ll keep it handy for your next order.</p>
          </div>
          <input
            value={label}
            onChange={(e) => onLabelChange(e.target.value)}
            placeholder="Label — Home, Work…"
            className="w-full rounded-xl border border-zinc-200 bg-zinc-50/50 px-4 py-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#ef4f5f]/5"
          />
          <textarea
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder="Flat, street, landmark, city, pincode"
            rows={3}
            className="w-full resize-none rounded-xl border border-zinc-200 bg-zinc-50/50 px-4 py-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#ef4f5f]/5"
          />
          <div className="flex flex-wrap gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void onAdd()}
              className="press rounded-xl bg-[#ef4f5f] px-5 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(239,79,95,0.2)] transition-all hover:bg-[#d94150]"
            >
              Save address
            </button>
            <button
              type="button"
              onClick={onHideForm}
              className="press rounded-xl bg-zinc-100 px-5 py-2.5 text-sm font-semibold text-zinc-700 hover:bg-zinc-200"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
