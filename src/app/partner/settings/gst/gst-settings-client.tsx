"use client";

import { useState, useEffect } from "react";
import { Loader2, Save, Shield, AlertCircle, CheckCircle2, HelpCircle, KeyRound, Store, RefreshCw } from "lucide-react";
import { partnerFetch, establishPartnerSession, usePartnerSession, refreshPartnerSession } from "@/lib/partner-session";
import { useToast } from "@/lib/toast";
import { cn } from "@/lib/domain";

const INDIAN_STATES = [
  { code: "01", name: "Jammu & Kashmir" },
  { code: "02", name: "Himachal Pradesh" },
  { code: "03", name: "Punjab" },
  { code: "04", name: "Chandigarh" },
  { code: "05", name: "Uttarakhand" },
  { code: "06", name: "Haryana" },
  { code: "07", name: "Delhi" },
  { code: "08", name: "Rajasthan" },
  { code: "09", name: "Uttar Pradesh" },
  { code: "10", name: "Bihar" },
  { code: "11", name: "Sikkim" },
  { code: "12", name: "Arunachal Pradesh" },
  { code: "13", name: "Nagaland" },
  { code: "14", name: "Manipur" },
  { code: "15", name: "Mizoram" },
  { code: "16", name: "Tripura" },
  { code: "17", name: "Meghalaya" },
  { code: "18", name: "Assam" },
  { code: "19", name: "West Bengal" },
  { code: "20", name: "Jharkhand" },
  { code: "21", name: "Odisha" },
  { code: "22", name: "Chhattisgarh" },
  { code: "23", name: "Madhya Pradesh" },
  { code: "24", name: "Gujarat" },
  { code: "25", name: "Daman & Diu" },
  { code: "26", name: "Dadra & Nagar Haveli" },
  { code: "27", name: "Maharashtra" },
  { code: "28", name: "Andhra Pradesh (old)" },
  { code: "29", name: "Karnataka" },
  { code: "30", name: "Goa" },
  { code: "31", name: "Lakshadweep" },
  { code: "32", name: "Kerala" },
  { code: "33", name: "Tamil Nadu" },
  { code: "34", name: "Puducherry" },
  { code: "35", name: "Andaman & Nicobar" },
  { code: "36", name: "Telangana" },
  { code: "37", name: "Andhra Pradesh" },
  { code: "38", name: "Ladakh" },
  { code: "97", name: "Other Territory" },
  { code: "99", name: "Centre Jurisdiction" },
];

const GST_RATES = [
  { bps: 0, label: "0% (Exempt)" },
  { bps: 500, label: "5%" },
  { bps: 1200, label: "12%" },
  { bps: 1800, label: "18%" },
  { bps: 2800, label: "28%" },
];

type GstConfig = {
  gstRegistered: boolean;
  gstin: string;
  gstStateCode: string;
  gstRateBps: number;
  gstInclusive: boolean;
  hsnSacCode: string;
};

export default function GstSettingsClient() {
  const { toast } = useToast();
  const session = usePartnerSession();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [config, setConfig] = useState<GstConfig>({
    gstRegistered: false,
    gstin: "",
    gstStateCode: "",
    gstRateBps: 500,
    gstInclusive: false,
    hsnSacCode: "996331",
  });
  const [errors, setErrors] = useState<Partial<Record<keyof GstConfig, string>>>({});
  const [touched, setTouched] = useState<Partial<Record<keyof GstConfig, boolean>>>({});
  const [signInBusy, setSignInBusy] = useState(false);
  const [ownerKey, setOwnerKey] = useState("");

  // Load current config when session becomes signed-in
  useEffect(() => {
    if (session.status !== "signed-in") return;
    let cancelled = false;
    (async () => {
      const res = await partnerFetch<{ ok: boolean; restaurant?: { gstRegistered: boolean; gstin: string | null; gstStateCode: string | null; gstRateBps: number; gstInclusive: boolean; hsnSacCode: string } }>("/api/partner/restaurant");
      if (cancelled || !res.ok || !res.restaurant) return;
      const r = res.restaurant;
      setConfig({
        gstRegistered: r.gstRegistered ?? false,
        gstin: r.gstin ?? "",
        gstStateCode: r.gstStateCode ?? "",
        gstRateBps: r.gstRateBps ?? 500,
        gstInclusive: r.gstInclusive ?? false,
        hsnSacCode: r.hsnSacCode ?? "996331",
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [session.status]);

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    const key = ownerKey.trim();
    if (!key) return;
    setSignInBusy(true);
    const d = await establishPartnerSession(key);
    setSignInBusy(false);
    if (!d.ok) {
      toast(d.error, { kind: "error" });
      return;
    }
    setOwnerKey("");
    toast("Signed in", { sub: d.restaurant.name });
    // Session state will update automatically via establishPartnerSession
  }

  if (session.status === "loading") {
    return (
      <section className="mx-auto mt-8 max-w-2xl">
        <p className="mt-6 flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-6 text-xs text-cream-500">
          <RefreshCw className="size-3.5 animate-spin" /> Checking your session…
        </p>
      </section>
    );
  }

  if (session.status === "signed-out") {
    return (
      <section className="mx-auto mt-8 max-w-2xl">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-mint-300">
          <Shield className="size-4" /> Tax &amp; GST Settings
        </p>
        <h1 className="mt-3 font-display text-2xl font-bold text-cream-50">GST Configuration</h1>
        <p className="mt-2 text-sm leading-relaxed text-cream-400">
          Sign in with your owner key to manage GST settings for your restaurant.
        </p>

        <form onSubmit={handleSignIn} className="mt-6 glass rounded-3xl p-5 md:p-6">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-cream-50">
            <KeyRound className="size-4.5 text-ember-400" /> Sign in with Owner Key
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            Enter the owner key you received when connecting your restaurant to the marketplace.
          </p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <input
              value={ownerKey}
              onChange={(e) => setOwnerKey(e.target.value)}
              placeholder="Paste your owner key"
              className={cn(
                "w-full rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-sm text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none",
                "flex-1 font-mono font-bold"
              )}
            />
            <button
              type="submit"
              disabled={signInBusy || !ownerKey.trim()}
              className="press flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 px-4 py-2.5 text-sm font-bold text-white shadow-glow transition-opacity disabled:opacity-60"
            >
              {signInBusy ? <RefreshCw className="size-4 animate-spin" /> : <Store className="size-4" />}
              {signInBusy ? "Signing in…" : "Sign in"}
            </button>
          </div>
          <p className="mt-2.5 text-[11px] leading-relaxed text-cream-600">
            The owner key you received when connecting. This does not expose the key again — it
            exchanges it for a session once, and everything after that uses the session.
          </p>
        </form>
      </section>
    );
  }

  // Signed in - show GST settings form
  return (
    <section className="mx-auto mt-8 max-w-2xl">
      <div className="flex items-center justify-between gap-3 mb-6">
        <div>
          <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-mint-300">
            <Shield className="size-4" /> Tax &amp; GST Settings
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold text-cream-50">GST Configuration</h1>
        </div>
        <span className="flex items-center gap-1.5 rounded-xl bg-mint-500/10 px-3 py-1.5 text-xs font-bold text-mint-300">
          <span className="size-1.5 rounded-full bg-mint-400" />
          Signed in as {session.restaurant.name}
        </span>
      </div>

      <p className="mt-2 text-sm leading-relaxed text-cream-400 mb-6">
        Configure your restaurant&apos;s GST registration. This determines how tax is calculated on orders
        and what appears on customer invoices. Changes apply to new orders only — past invoices remain unchanged.
      </p>

      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
        {/* GST Registration Toggle */}
        <fieldset className="rounded-2xl border border-white/10 bg-black/20 p-5">
          <legend className="flex items-center gap-2 text-sm font-semibold text-cream-100">
            <Shield className="size-4.5 text-mint-400" />
            GST Registration
          </legend>
          <label className="mt-4 flex cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              checked={config.gstRegistered}
              onChange={(e) => {
                setConfig((c) => ({ ...c, gstRegistered: e.target.checked }));
                setErrors((prev) => ({ ...prev, gstin: undefined, gstStateCode: undefined }));
              }}
              className="h-5 w-5 shrink-0 rounded border-white/20 bg-black/30 text-mint-400 focus:ring-2 focus:ring-mint-400/50"
            />
            <div>
              <span className="block text-sm font-medium text-cream-50">GST Registered</span>
              <p className="mt-0.5 text-[12px] text-cream-500">
                Enable to charge GST on orders. When disabled, no tax is applied and GST fields are not required.
              </p>
            </div>
          </label>
        </fieldset>

        {config.gstRegistered && (
          <>
            {/* GSTIN */}
            <div className="space-y-1.5">
              <label htmlFor="gstin" className="flex items-center gap-1.5 text-sm font-medium text-cream-100">
                GSTIN <span className="text-chili-400">*</span>
                <span title="15-character GST Identification Number" className="cursor-help">
                  <HelpCircle className="size-3.5 text-cream-600" />
                </span>
              </label>
              <input
                id="gstin"
                type="text"
                value={config.gstin}
                onChange={(e) => {
                  const value = e.target.value.toUpperCase();
                  setConfig((c) => ({
                    ...c,
                    gstin: value,
                    // Auto-derive state code from first 2 digits of GSTIN
                    gstStateCode: value.length >= 2 ? value.slice(0, 2) : "",
                  }));
                }}
                onBlur={() => setTouched((t) => ({ ...t, gstin: true }))}
                placeholder="24AAAAA0000A1Z5"
                maxLength={15}
                className={cn(
                  "w-full rounded-xl border bg-black/30 px-3.5 py-2.5 text-sm text-cream-50 placeholder:text-cream-600 focus:outline-none transition-colors",
                  touched.gstin && errors.gstin
                    ? "border-chili-400/60 focus:border-chili-400"
                    : "border-white/10 focus:border-ember-400/60"
                )}
              />
              {touched.gstin && errors.gstin && (
                <p className="flex items-center gap-1.5 text-xs text-chili-300" role="alert">
                  <AlertCircle className="size-3.5 shrink-0" /> {errors.gstin}
                </p>
              )}
              {!touched.gstin && config.gstin && (
                <p className="text-[11px] text-cream-500">Blur to validate GSTIN format</p>
              )}
            </div>

            {/* State Code (derived, read-only) */}
            <div className="space-y-1.5">
              <label htmlFor="gstStateCode" className="flex items-center gap-1.5 text-sm font-medium text-cream-100">
                State Code <span className="text-chili-400">*</span>
                <span title="Derived from first 2 digits of GSTIN" className="cursor-help">
                  <HelpCircle className="size-3.5 text-cream-600" />
                </span>
              </label>
              <select
                id="gstStateCode"
                value={config.gstStateCode}
                onChange={(e) => setConfig((c) => ({ ...c, gstStateCode: e.target.value }))}
                onBlur={() => setTouched((t) => ({ ...t, gstStateCode: true }))}
                disabled
                className={cn(
                  "w-full rounded-xl border bg-black/30 px-3.5 py-2.5 text-sm text-cream-400 focus:outline-none transition-colors opacity-60",
                  "border-white/10"
                )}
              >
                <option value="">Select state</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-cream-500">Auto-derived from GSTIN (first 2 digits). Cannot be edited independently.</p>
            </div>

            {/* GST Rate */}
            <div className="space-y-1.5">
              <label htmlFor="gstRateBps" className="flex items-center gap-1.5 text-sm font-medium text-cream-100">
                GST Rate <span className="text-chili-400">*</span>
                <span title="Standard GST rates only" className="cursor-help">
                  <HelpCircle className="size-3.5 text-cream-600" />
                </span>
              </label>
              <select
                id="gstRateBps"
                value={config.gstRateBps}
                onChange={(e) => setConfig((c) => ({ ...c, gstRateBps: Number(e.target.value) }))}
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-sm text-cream-50 focus:outline-none focus:border-ember-400/60"
              >
                {GST_RATES.map((r) => (
                  <option key={r.bps} value={r.bps}>
                    {r.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-cream-500">Only legally applicable rates are available. Confirm with your tax advisor.</p>
            </div>

            {/* GST Inclusive/Exclusive */}
            <div className="space-y-1.5">
              <label className="flex items-center gap-1.5 text-sm font-medium text-cream-100">
                <span title="Whether menu prices include GST" className="cursor-help">
                  <HelpCircle className="size-3.5 text-cream-600" />
                </span>
              </label>
              <fieldset className="flex items-center gap-4">
                <legend className="sr-only">GST Inclusive Pricing</legend>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="gstInclusive"
                    value="true"
                    checked={config.gstInclusive}
                    onChange={() => setConfig((c) => ({ ...c, gstInclusive: true }))}
                    className="h-4 w-4 shrink-0 rounded border-white/20 bg-black/30 text-mint-400 focus:ring-2 focus:ring-mint-400/50"
                  />
                  <span className="text-sm text-cream-50">GST Inclusive</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="gstInclusive"
                    value="false"
                    checked={!config.gstInclusive}
                    onChange={() => setConfig((c) => ({ ...c, gstInclusive: false }))}
                    className="h-4 w-4 shrink-0 rounded border-white/20 bg-black/30 text-mint-400 focus:ring-2 focus:ring-mint-400/50"
                  />
                  <span className="text-sm text-cream-50">GST Exclusive</span>
                </label>
              </fieldset>
              <p className="text-[11px] text-cream-500">
                <strong>Inclusive:</strong> Menu prices include tax. Tax is extracted from the price.
                <br />
                <strong>Exclusive:</strong> Tax is added on top of menu prices.
              </p>
            </div>

            {/* HSN/SAC Code */}
            <div className="space-y-1.5">
              <label htmlFor="hsnSacCode" className="flex items-center gap-1.5 text-sm font-medium text-cream-100">
                HSN / SAC Code <span className="text-chili-400">*</span>
                <span title="Harmonized System of Nomenclature / Services Accounting Code" className="cursor-help">
                  <HelpCircle className="size-3.5 text-cream-600" />
                </span>
              </label>
              <input
                id="hsnSacCode"
                type="text"
                value={config.hsnSacCode}
                onChange={(e) => setConfig((c) => ({ ...c, hsnSacCode: e.target.value }))}
                onBlur={() => setTouched((t) => ({ ...t, hsnSacCode: true }))}
                placeholder="996331"
                maxLength={8}
                className={cn(
                  "w-full rounded-xl border bg-black/30 px-3.5 py-2.5 text-sm text-cream-50 placeholder:text-cream-600 focus:outline-none transition-colors",
                  touched.hsnSacCode && errors.hsnSacCode
                    ? "border-chili-400/60 focus:border-chili-400"
                    : "border-white/10 focus:border-ember-400/60"
                )}
              />
              {touched.hsnSacCode && errors.hsnSacCode && (
                <p className="flex items-center gap-1.5 text-xs text-chili-300" role="alert">
                  <AlertCircle className="size-3.5 shrink-0" /> {errors.hsnSacCode}
                </p>
              )}
              <p className="text-[11px] text-cream-500">4-8 digit code for your primary service (e.g., 996331 for restaurant services).</p>
            </div>
          </>
        )}

        {/* Save Button */}
        <div className="flex items-center gap-3 pt-2">
          <button
            type="submit"
            disabled={busy}
            className="press flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-mint-400 to-mint-300 px-6 py-3 text-sm font-bold text-ink-950 disabled:opacity-60"
          >
            {busy ? (
              <>
                <Loader2 className="size-4 animate-spin" /> Saving…
              </>
            ) : (
              <>
                <Save className="size-4" /> Save GST Settings
              </>
            )}
          </button>
        </div>

        {saved && (
          <p className="flex items-center gap-1.5 text-sm font-medium text-mint-300" role="status">
            <CheckCircle2 className="size-4" /> GST settings saved. Effective for new orders.
          </p>
        )}

        {/* Info Panel */}
        <div className="rounded-xl border border-ember-400/25 bg-ember-500/10 p-4 ring-1 ring-ember-400/20">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ember-200">
            <HelpCircle className="size-4" /> Important
          </h3>
          <ul className="mt-2 space-y-1.5 text-[12px] text-cream-400">
            <li>• GST settings are <strong>restaurant-scoped</strong> — only this restaurant is affected.</li>
            <li>• Changes apply to <strong>new orders only</strong>. Past orders and invoices are immutable.</li>
            <li>• State code is <strong>derived from GSTIN</strong> (first 2 digits) and cannot be set independently.</li>
            <li>• Only standard GST rates (0%, 5%, 12%, 18%, 28%) are allowed.</li>
            <li>• Invalid GSTIN or missing fields will block saving until corrected.</li>
          </ul>
        </div>
      </form>
    </section>
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSaved(false);

    // Client-side validation
    const newErrors: Partial<Record<keyof GstConfig, string>> = {};
    if (config.gstRegistered) {
      if (!config.gstin.trim()) {
        newErrors.gstin = "GSTIN is required";
      } else if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(config.gstin)) {
        newErrors.gstin = "Invalid GSTIN format (15 chars, e.g., 24AAAAA0000A1Z5)";
      }
      if (!config.gstStateCode) {
        newErrors.gstStateCode = "State code is required (derived from GSTIN)";
      }
      if (!/^[0-9]{4,8}$/.test(config.hsnSacCode)) {
        newErrors.hsnSacCode = "HSN/SAC code must be 4-8 digits";
      }
    }
    setErrors(newErrors);
    setTouched({ gstin: true, gstStateCode: true, hsnSacCode: true });
    if (Object.keys(newErrors).length > 0) {
      setBusy(false);
      return;
    }

    // Auto-derive state code from GSTIN before sending
    const payload = {
      ...config,
      gstStateCode: config.gstin.slice(0, 2),
    };

    const res = await partnerFetch<{ ok: boolean; error?: string }>("/api/partner/restaurant", {
      method: "PATCH",
      body: JSON.stringify({ profile: payload }),
    });

    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? "Failed to save GST settings", { kind: "error" });
      // Try to map server errors to fields
      if (res.error?.includes("GSTIN")) setErrors((e) => ({ ...e, gstin: res.error }));
      if (res.error?.includes("state")) setErrors((e) => ({ ...e, gstStateCode: res.error }));
      if (res.error?.includes("rate")) setErrors((e) => ({ ...e, gstRateBps: res.error }));
      if (res.error?.includes("HSN")) setErrors((e) => ({ ...e, hsnSacCode: res.error }));
      return;
    }

    setSaved(true);
    toast("GST settings saved", { kind: "success" });
    setTimeout(() => setSaved(false), 3000);
  }
}