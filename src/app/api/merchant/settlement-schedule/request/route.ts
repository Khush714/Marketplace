import { NextRequest, NextResponse } from "next/server";

import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { createScheduleRequest, getActiveSchedule } from "@/db/settlement-schedules";
import { evaluateAndRecordEligibility, loadEligibilityInputFromRecords } from "@/db/settlement-eligibility";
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

  // Never accept eligibility/risk/refund/verification facts from the client.
  // The client may request a cycle; Marketplace derives the facts itself.
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 240) : undefined;
  const requestedWeeklyDay = requestedCycle === "WEEKLY"
    ? (typeof body.weeklyDay === "string" ? body.weeklyDay.trim().toUpperCase().slice(0, 3) : "FRI")
    : undefined;
  const requestedEffectiveAt = body.requestedEffectiveAt ? new Date(String(body.requestedEffectiveAt)) : undefined;
  const idempotencyKey = `req_${randomBytes(12).toString("hex")}`;

  try {
    const eligibilityInput = await loadEligibilityInputFromRecords({
      restaurantId: auth.restaurantId,
      requestedCycle,
      sourceReferences: {
        businessId: auth.businessId,
        requestedBy: "merchant",
        reason: reason ?? null,
        requestedWeeklyDay: requestedWeeklyDay ?? null,
      },
    });
    const eligibility = await evaluateAndRecordEligibility(eligibilityInput);

    const schedule = await getActiveSchedule(auth.restaurantId);
    const request = await createScheduleRequest({
      restaurantId: auth.restaurantId,
      currentScheduleId: schedule?.id ?? null,
      requestedCycle,
      requestedWeeklyDay,
      requestedEffectiveAt: requestedEffectiveAt && !Number.isNaN(requestedEffectiveAt.getTime()) ? requestedEffectiveAt : undefined,
      requestedBy: "merchant",
      reason,
      idempotencyKey,
      eligibilitySnapshot: {
        status: eligibility.status,
        reasonCodes: eligibility.reasonCodes,
        policyVersion: eligibility.policyVersion,
        nextReviewAt: eligibility.nextReviewAt?.toISOString() ?? null,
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
          nextReviewAt: eligibility.nextReviewAt?.toISOString() ?? null,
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
