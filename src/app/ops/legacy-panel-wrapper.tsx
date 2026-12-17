"use client";

import { Activity, ClipboardList, KeyRound, Wallet } from "lucide-react";
import { useMemo } from "react";
import { CodesPanel } from "@/app/ops/codes-panel";
import { ConnectionsPanel } from "@/app/ops/connections-panel";
import { IntegrationAuditPanel } from "@/app/ops/ops-console";
import { ProvisionPanel } from "@/app/ops/provisioning-panel";
import SupportPanel from "@/app/ops/support-panel";
import { TransferPanel } from "@/app/ops/transfer-panel";
import { WorkersPanel } from "@/app/ops/workers-panel";
import { FinancePanel } from "@/app/ops/finance-panel";
import type { OpsCall } from "@/app/ops/ops-console";

type PanelId =
  | "overview"
  | "finance"
  | "codes"
  | "provisioning"
  | "connections"
  | "audit"
  | "transfers"
  | "workers";

interface LegacyPanelWrapperProps {
  panelId: PanelId | null;
  canAct: boolean;
  call: OpsCall;
  restaurantId: string;
}

export function LegacyPanelWrapper({ panelId, canAct, call, restaurantId }: LegacyPanelWrapperProps) {
  const panels = useMemo(
    () => [
      {
        id: "overview",
        label: "Overview",
        component: OverviewPanel,
      },
      {
        id: "finance",
        label: "Finance & payouts",
        component: FinancePanel,
      },
      {
        id: "codes",
        label: "Onboarding codes",
        component: CodesPanel,
      },
      {
        id: "provisioning",
        label: "Listing provisioning",
        component: ProvisionPanel,
      },
      {
        id: "connections",
        label: "POS connections",
        component: ConnectionsPanel,
      },
      {
        id: "audit",
        label: "Integration audit",
        component: IntegrationAuditPanel,
      },
      {
        id: "transfers",
        label: "Identity transfers",
        component: TransferPanel,
      },
      {
        id: "workers",
        label: "Workers",
        component: WorkersPanel,
      },
    ],
    [],
  );

  const PanelComponent = panels.find((p) => p.id === panelId)?.component ?? OverviewPanel;

  return <PanelComponent canAct={canAct} call={call} restaurantId={restaurantId} />;
}

function OverviewPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  return (
    <section className="glass rounded-3xl p-5 md:p-6">
      <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
        <Activity className="size-4.5 text-ember-400" /> Overview
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
        Select a panel from the sidebar to manage marketplace operations.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-2 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
        >
          <Wallet className="size-3.5 text-cream-300" />
          Finance & payouts
        </button>
        <button
          type="button"
          className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-2 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
        >
          <ClipboardList className="size-3.5 text-cream-300" />
          Integration audit
        </button>
        <button
          type="button"
          className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-2 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
        >
          <KeyRound className="size-3.5 text-cream-300" />
          Onboarding codes
        </button>
        <button
          type="button"
          className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-2 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12"
        >
          <Activity className="size-3.5 text-cream-300" />
          POS connections
        </button>
      </div>
    </section>
  );
}
