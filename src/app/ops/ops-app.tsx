"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ToastProvider, useToast } from "./ui";
import OpsShell, { type AlertItem, type OpsMeta } from "./ops-shell";
import OpsLogin from "./ops-login";
import OwnerKeyModal from "./owner-key-modal";
import { buildOpsCall, OpsConsoleContext, type OpsConsoleValue } from "./ops-console";

export default function OpsApp({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <ToastProvider>
      <OpsAppInner open={open}>{children}</OpsAppInner>
    </ToastProvider>
  );
}

function OpsAppInner({ open, children }: { open: boolean; children: ReactNode }) {
  const { toast } = useToast();
  const [restaurantId, setRestaurantId] = useState("");
  const [ownerKey, setOwnerKey] = useState("");
  const [verified, setVerified] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [meta, setMeta] = useState<OpsMeta>({ counts: {}, alerts: [] });

  const canAct = verified || open;
  const call = useMemo(() => buildOpsCall(ownerKey, restaurantId), [ownerKey, restaurantId]);

  const verify = useCallback(async () => {
    const id = Number(restaurantId);
    if (!Number.isInteger(id) || id <= 0) {
      toast("Enter a valid restaurant ID", { kind: "error" });
      return false;
    }
    if (!ownerKey) {
      toast("Enter the owner key", { kind: "error" });
      return false;
    }
    setVerifyBusy(true);
    try {
      const res = await fetch("/api/ops/verify-owner-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restaurant_id: id, owner_key: ownerKey }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; restaurantId?: number; error?: string };
      if (res.ok && data.ok) {
        setVerified(true);
        setGateOpen(false);
        toast(`Owner key verified for restaurant ${data.restaurantId ?? id}`, { kind: "success" });
        return true;
      }
      setVerified(false);
      toast(data?.error ?? "Owner key verification failed", { kind: "error" });
      return false;
    } catch (e) {
      setVerified(false);
      toast(e instanceof Error ? e.message : "Owner key verification failed", { kind: "error" });
      return false;
    } finally {
      setVerifyBusy(false);
    }
  }, [ownerKey, restaurantId, toast]);

  const clearKey = useCallback(() => {
    setOwnerKey("");
    setRestaurantId("");
    setVerified(false);
    setMeta({ counts: {}, alerts: [] });
    toast("Owner key cleared", { kind: "info" });
  }, [toast]);

  const refreshMeta = useCallback(async () => {
    if (!canAct) return;
    const [queue, support, codes, listings, payouts, reconciliation, transfers] = await Promise.allSettled([
      fetch("/api/ops/queue-health", { cache: "no-store" }).then((r) => r.json()),
      call<{ threads?: unknown[] }>("/api/ops/support?status=OPEN"),
      call<{ codes?: Array<{ status: string }> }>("/api/partner/codes"),
      call<{ listings?: Array<{ needsSetup: boolean }> }>("/api/ops/owner-key"),
      call<{ batches?: Array<{ status: string }> }>("/api/admin/payout-batches"),
      restaurantId ? call<{ exceptions?: unknown[] }>(`/api/admin/payout-reconciliation?restaurantId=${encodeURIComponent(restaurantId)}`) : Promise.resolve({ exceptions: [] }),
      call<{ transfers?: Array<{ status: string }> }>("/api/ops/integration-transfers"),
    ]);

    const q = queue.status === "fulfilled" ? (queue.value as { terminalFailures?: number; alerts?: string[]; ok?: boolean }) : null;
    const threads = support.status === "fulfilled" ? (support.value.threads?.length ?? 0) : 0;
    const activeCodes = codes.status === "fulfilled" ? (codes.value.codes ?? []).filter((c) => c.status === "unused" || c.status === "active").length : 0;
    const pendingListings = listings.status === "fulfilled" ? (listings.value.listings ?? []).filter((l) => l.needsSetup).length : 0;
    const pendingBatches = payouts.status === "fulfilled" ? (payouts.value.batches ?? []).filter((b) => b.status === "pending_approval").length : 0;
    const openExceptions = reconciliation.status === "fulfilled" ? (reconciliation.value.exceptions?.length ?? 0) : 0;
    const requestedTransfers = transfers.status === "fulfilled" ? (transfers.value.transfers ?? []).filter((t) => t.status === "requested").length : 0;
    const terminalFailures = q?.terminalFailures ?? 0;

    const alerts: AlertItem[] = [];
    (q?.alerts ?? []).slice(0, 3).forEach((detail, i) => {
      alerts.push({ id: `queue-${i}`, tone: "critical", title: "Delivery queue alert", detail });
    });
    if (pendingBatches > 0) alerts.push({ id: "batches", tone: "warning", title: `${pendingBatches} payout batch${pendingBatches > 1 ? "es" : ""} awaiting approval`, detail: "Review and approve settlement batches in Finance." });
    if (openExceptions > 0) alerts.push({ id: "reconciliation", tone: "warning", title: `${openExceptions} open reconciliation exception${openExceptions > 1 ? "s" : ""}`, detail: "Ledger and bank records need attention." });
    if (threads > 0) alerts.push({ id: "support", tone: "info", title: `${threads} open support thread${threads > 1 ? "s" : ""}`, detail: "Customers and partners are waiting for a reply." });
    if (q?.ok && alerts.length === 0) alerts.push({ id: "healthy", tone: "info", title: "All queues healthy", detail: "No terminal delivery failures or stale pending work." });

    setMeta({
      counts: {
        ticketsOpen: threads,
        codesActive: activeCodes,
        restaurantsPending: pendingListings,
        batchesPending: pendingBatches,
        reconciliationOpen: openExceptions,
        transfersRequested: requestedTransfers,
        workersFailed: terminalFailures,
      },
      alerts,
    });
  }, [call, canAct, restaurantId]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refreshMeta(), 0);
    const onChange = () => void refreshMeta();
    window.addEventListener("crave:mutated", onChange);
    const interval = window.setInterval(() => void refreshMeta(), 45000);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("crave:mutated", onChange);
      window.clearInterval(interval);
    };
  }, [refreshMeta]);

  const value: OpsConsoleValue = {
    canAct,
    call,
    restaurantId,
    verified,
    open,
    meta,
    openGate: () => setGateOpen(true),
    closeGate: () => setGateOpen(false),
    gateOpen,
    clearKey,
    refreshMeta,
    restaurantIdInput: restaurantId,
    ownerKeyInput: ownerKey,
    setRestaurantIdInput: setRestaurantId,
    setOwnerKeyInput: setOwnerKey,
    verify,
    verifyBusy,
  };

  return (
    <OpsConsoleContext.Provider value={value}>
      {!canAct ? (
        <OpsLogin
          restaurantId={restaurantId}
          ownerKey={ownerKey}
          verifyBusy={verifyBusy}
          onSaveRestaurant={setRestaurantId}
          onSaveKey={setOwnerKey}
          onVerify={verify}
          open={open}
          onContinueOpen={() => setVerified(true)}
        />
      ) : (
        <OpsShell meta={meta} open={open} verified={verified} restaurantId={restaurantId} onOpenKeyGate={() => setGateOpen(true)} onClearKey={clearKey}>
          {children}
        </OpsShell>
      )}
      <OwnerKeyModal
        open={gateOpen}
        restaurantId={restaurantId}
        ownerKey={ownerKey}
        verified={verified}
        openSurface={open}
        verifyBusy={verifyBusy}
        onSaveRestaurant={setRestaurantId}
        onSaveKey={setOwnerKey}
        onVerify={verify}
        onClearKey={clearKey}
        onClose={() => setGateOpen(false)}
      />
    </OpsConsoleContext.Provider>
  );
}
