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
    <section id="addresses" className="mt-7 scroll-mt-24">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#ef4f5f]">Delivery</p>
          <h2 className="mt-1 flex items-center gap-2 font-display text-xl font-bold tracking-tight text-zinc-900">
            <MapPin className="size-4.5 text-[#ef4f5f]" /> Addresses
            {signedIn && loaded && (
              <span className="text-xs font-medium text-zinc-500">(saved to account)</span>
            )}
          </h2>
        </div>
        {!showForm && (
          <button
            type="button"
            onClick={onShowForm}
            className="press inline-flex items-center gap-1.5 rounded-xl bg-[#ef4f5f] px-3.5 py-2 text-xs font-bold text-white transition-colors hover:bg-[#d94150]"
          >
            <Plus className="size-3.5" /> Add address
          </button>
        )}
      </div>

      <div className="space-y-2.5">
        {addresses.map((a) => (
          <div
            key={a.id}
            className="flex items-start gap-3.5 rounded-2xl bg-white p-4 ring-1 ring-zinc-200/80"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-zinc-100 text-zinc-600">
              <House className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-zinc-900">
                {a.label}
                {a.isDefault && (
                  <span className="rounded-full bg-[#fff1f2] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#ef4f5f]">
                    Default
                  </span>
                )}
              </p>
              <p className="mt-1 text-[13px] leading-relaxed text-zinc-500">{a.text}</p>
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
        {signedIn && !loaded && <div className="skeleton h-20 rounded-2xl" />}
        {addresses.length === 0 && signedIn && loaded && (
          <p className="rounded-2xl border border-dashed border-zinc-300 bg-white/70 px-5 py-6 text-center text-sm text-zinc-500">
            No saved addresses yet. Add one for faster checkout.
          </p>
        )}
      </div>

      {showForm && (
        <div className="animate-fade-in mt-3 space-y-2.5 rounded-2xl bg-white p-4 ring-1 ring-zinc-200/80">
          <input
            value={label}
            onChange={(e) => onLabelChange(e.target.value)}
            placeholder="Label — Home, Work…"
            className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:outline-none"
          />
          <textarea
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder="Flat, street, landmark, city, pincode"
            rows={2}
            className="w-full resize-none rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#ef4f5f] focus:outline-none"
          />
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => void onAdd()}
              className="press rounded-xl bg-[#ef4f5f] px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[#d94150]"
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
