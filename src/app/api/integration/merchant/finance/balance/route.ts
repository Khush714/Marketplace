import { NextRequest, NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { settlementLedgerEntries } from "@/db/schema";
import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";

export const dynamic = "force-dynamic";

/** Four-balance view for the paired outlet, computed from the double-entry ledger. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    const accounts = ["pending", "available", "reserved", "processing"] as const;
    const balances: Record<string, number> = {};

    for (const account of accounts) {
      const [{ credits }] = await db
        .select({ credits: sql<number>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::int` })
        .from(settlementLedgerEntries)
        .where(and(
          eq(settlementLedgerEntries.restaurantId, auth.restaurantId),
          eq(settlementLedgerEntries.creditAccount, account),
        ));
      const [{ debits }] = await db
        .select({ debits: sql<number>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::int` })
        .from(settlementLedgerEntries)
        .where(and(
          eq(settlementLedgerEntries.restaurantId, auth.restaurantId),
          eq(settlementLedgerEntries.debitAccount, account),
        ));
      balances[account] = Number(credits ?? 0) - Number(debits ?? 0);
    }

    // Lifetime settled = total paid out
    const [{ paid }] = await db
      .select({ paid: sql<number>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::int` })
      .from(settlementLedgerEntries)
      .where(and(
        eq(settlementLedgerEntries.restaurantId, auth.restaurantId),
        eq(settlementLedgerEntries.creditAccount, "paid"),
      ));

    return NextResponse.json({
      pending: balances.pending,
      available: balances.available,
      reserved: balances.reserved,
      processing: balances.processing,
      lifetimeSettled: Number(paid ?? 0),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch balance." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
