import {
  ArrowLeftRight,
  Bike,
  Cpu,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  PlugZap,
  Rocket,
  Scale,
  ScrollText,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export type BadgeKey =
  | "codesActive"
  | "restaurantsPending"
  | "batchesPending"
  | "settlementsPending"
  | "reconciliationOpen"
  | "transfersRequested"
  | "ticketsOpen"
  | "workersFailed";

export type NavItem = {
  id: string;
  label: string;
  icon: LucideIcon;
  badge?: BadgeKey;
  hint?: string;
};

export type NavGroup = {
  label: string;
  items: NavItem[];
};

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Workspace",
    items: [{ id: "overview", label: "Overview", icon: LayoutDashboard, hint: "KPIs, live pulse and alerts" }],
  },
  {
    label: "Operations",
    items: [
      { id: "codes", label: "Onboarding Codes", icon: KeyRound, badge: "codesActive", hint: "Partner connection codes" },
      { id: "provisioning", label: "Listing Provisioning", icon: Rocket, badge: "restaurantsPending", hint: "Owner keys, POS link, featured" },
      { id: "connections", label: "POS Connections", icon: PlugZap, hint: "Bridge health and sync" },
      { id: "workers", label: "Workers & Queues", icon: Cpu, badge: "workersFailed", hint: "Background jobs and drains" },
    ],
  },
  {
    label: "Finance",
    items: [
      { id: "payouts", label: "Payout Batches", icon: Wallet, badge: "batchesPending", hint: "Settlement batches & cycle requests" },
      { id: "reconciliation", label: "Reconciliation", icon: Scale, badge: "reconciliationOpen", hint: "Ledger discrepancies" },
      { id: "beneficiaries", label: "Beneficiaries", icon: Users, hint: "Merchant contacts, fund accounts and payout assignments" },
    ],
  },
  {
    label: "Fleet & Delivery",
    items: [{ id: "riders", label: "Riders", icon: Bike, hint: "Fleet profiles and onboarding" }],
  },
  {
    label: "Platform",
    items: [
      { id: "audit", label: "Integration Audit", icon: ScrollText, hint: "Administrative activity history" },
      { id: "transfers", label: "Identity Transfers", icon: ArrowLeftRight, badge: "transfersRequested", hint: "POS provider migrations" },
      { id: "support", label: "Support Inbox", icon: LifeBuoy, badge: "ticketsOpen", hint: "Customer and partner threads" },
    ],
  },
];

export const SECTION_IDS: string[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));

export const SECTION_META: Record<string, { label: string; group: string; description: string }> = Object.fromEntries(
  NAV_GROUPS.flatMap((group) =>
    group.items.map((item) => [item.id, { label: item.label, group: group.label, description: item.hint ?? "" }]),
  ),
);

export const COMMAND_ITEMS = NAV_GROUPS.flatMap((group) =>
  group.items.map((item) => ({ id: item.id, label: item.label, group: group.label, icon: item.icon, hint: item.hint })),
);
