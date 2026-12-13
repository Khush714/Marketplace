import { NextRequest, NextResponse } from "next/server";

import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { createScheduleRequest, getActiveSchedule } from "@/db/settlement-schedules";
import { evaluateAndRecordEligibility } from "@/db/settlement-eligibility";
import { normalizeSettlementCycle } from "@/lib/settlement-schedule";
import { randomBytes } from "node:crypto";

export const dynamic = "force-dynamic";

/** Request a settlement cycle change. Evaluates eligibility and records the request. */
export async function POST(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body as Record<string, unknown>;

  const requestedCycleRaw = body.requestedCycle;
  let requestedCycle: string;
  try {
    requestedCycle = normalizeSettlementCycle(requestedCycleRaw);
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid requested cycle." }, { status: 400 });
  }

  const requestedWeeklyDay = typeof body.requestedWeeklyDay === "string" ? body.requestedWeeklyDay : undefined;
  const requestedEffectiveAt = body.requestedEffectiveAt ? new Date(body.requestedEffectiveAt as string) : undefined;
  const requestedBy = typeof body.requestedBy === "string" ? body.requestedBy : "merchant";
  const reason = typeof body.reason === "string" ? body.reason : undefined;
  const idempotencyKey = `req_${randomBytes(12).toString("hex")}`;

  try {
    // Evaluate eligibility first.
    const eligibility = await evaluateAndRecordEligibility({
      restaurantId: auth.restaurantId,
      requestedCycle,
      accountVerified: Boolean(body.accountVerified),
      accountActive: Boolean(body.accountActive),
      accountAgeDays: typeof body.accountAgeDays === "number" ? body.accountAgeDays : 0,
      refundRateBps: typeof body.refundRateBps === "number" ? body.refundRateBps : 0,
      unresolvedRefunds: Boolean(body.unresolvedRefunds),
      criticalExceptions: typeof body.criticalExceptions === "number" ? body.criticalExceptions : 0,
      repeatedPayoutFailures: Boolean(body.repeatedPayoutFailures),
      activeRiskHold: Boolean(body.activeRiskHold),
      adminRestricted: Boolean(body.adminRestricted),
      sourceReferences: { businessId: auth.businessId, requestedBy },
    });

    // Record the request regardless of eligibility; decision is made by admin/auto-approval.
    const schedule = await getActiveSchedule(auth.restaurantId);
    const request = await createScheduleRequest({
      restaurantId: auth.restaurantId,
      currentScheduleId: schedule?.id ?? null,
      requestedCycle,
      requestedWeeklyDay,
      requestedEffectiveAt,
      requestedBy,
      reason,
      idempotencyKey,
      eligibilitySnapshot: {
        status: eligibility.status,
        reasonCodes: eligibility.reasonCodes,
        policyVersion: eligibility.policyVersion,
      },
      policyVersion: eligibility.policyVersion,
    });

    return NextResponse.json(
      {
        ok: true,
        requestId: request.id,
        requestedCycle: request.requestedCycle,
        decision: request.decision,
        eligibility: {
          status: eligibility.status,
          reasonCodes: eligibility.reasonCodes,
          policyVersion: eligibility.policyVersion,
          nextReviewAt: eligibility.nextReviewAt,
        },
        effectiveAt: request.requestedEffectiveAt,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to create schedule request." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
