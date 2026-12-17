import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { recordPayoutStatus } from "@/lib/payout-dispatcher";
import { db } from "@/db";
import { marketplacePayoutInstructions } from "@/db/schema";

export const dynamic = "force-dynamic";

/**
 * Razorpay payout webhook endpoint.
 *
 * Razorpay sends payout status updates (paid/failed) with an
 * X-Razorpay-Signature header. We verify the signature, then record the
 * status. Only provider confirmation (not API request acceptance) marks a
 * payout paid.
 *
 * Idempotent: Razorpay may resend the same event; recordPayoutStatus is
 * append-only and re-applying the same status is safe.
 */
export async function POST(req: NextRequest) {
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET ?? "").trim();
  if (!webhookSecret) {
    return NextResponse.json({ ok: false, error: "Webhook secret not configured." }, { status: 503 });
  }

  const signature = req.headers.get("x-razorpay-signature") ?? "";
  const body = await req.text();

  // Verify signature before processing.
  const { verifyRazorpayWebhookSignature } = await import("@/lib/payout-dispatcher");
  if (!verifyRazorpayWebhookSignature({ body, signature, webhookSecret })) {
    return NextResponse.json({ ok: false, error: "Invalid signature." }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }

  const event = payload as { event?: string; payload?: { payout?: { entity?: { id?: string; status?: string; utr?: string; amount?: number; failure_reason?: string } } } };

  const eventType = event.event;
  const payoutEntity = event.payload?.payout?.entity;
  if (!payoutEntity || !payoutEntity.id) {
    return NextResponse.json({ ok: true, received: true }, { status: 200 });
  }

  const providerPayoutId = payoutEntity.id!;
  const providerStatus = payoutEntity.status ?? "processing";
  const utr = payoutEntity.utr ?? null;
  const failureReason = payoutEntity.failure_reason ?? null;

  // Map Razorpay payout status to our internal status.
  let newStatus: string;
  if (providerStatus === "paid") newStatus = "paid";
  else if (providerStatus === "failed") newStatus = "failed";
  else if (providerStatus === "processing") newStatus = "processing";
  else newStatus = providerStatus;

  // Stable idempotency key: Razorpay webhook event id + provider payout id.
  // Redeliveries of the same event must not duplicate ledger/paid writes.
  const razorEventId = (payload as { id?: string })?.id ?? `${eventType}:${providerPayoutId}`;
  const idempotencyKey = `webhook:${razorEventId}:${providerPayoutId}`;

  // Find the instruction by provider_payout_id.
  const [instruction] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.providerPayoutId, providerPayoutId))
    .limit(1);

  if (!instruction) {
    // Instruction not found — log but don't fail (webhook may be for an old record).
    return NextResponse.json({ ok: true, received: true, reason: "instruction_not_found" }, { status: 200 });
  }

  try {
    await recordPayoutStatus({
      payoutReference: instruction.payoutReference,
      previousStatus: instruction.status,
      newStatus,
      source: "razorpay_webhook",
      providerReference: providerPayoutId,
      actor: "system",
      reason: failureReason ? `Razorpay webhook: ${failureReason}` : `Razorpay webhook: ${eventType}`,
      idempotencyKey,
    });

    // If UTR is present and status is paid, ensure it's recorded.
    if (newStatus === "paid" && utr) {
      await db
        .update(marketplacePayoutInstructions)
        .set({ bankUtr: utr })
        .where(eq(marketplacePayoutInstructions.id, instruction.id));
    }

    return NextResponse.json({ ok: true, received: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Webhook processing failed." },
      { status: 500 },
    );
  }
}
