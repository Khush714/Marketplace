import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";

import { generateBatchesForProcessingDate } from "@/lib/settlement-batch-generator";

/** Shadow-mode batch generation: validates batch logic without moving money.
 * Requires SETTLEMENT_BATCH_GENERATION_ENABLED or shadow=1 query param.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { processingDate, restaurantIds, shadow } = await req.json().catch(() => ({})) as {
    processingDate?: string; restaurantIds?: number[]; shadow?: boolean;
  };
  const date = processingDate ? new Date(processingDate) : new Date();

  try {
    const result = await generateBatchesForProcessingDate({
      processingDate: date,
      restaurantIds,
      shadow: shadow ?? true,
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Batch generation failed." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

