import { NextRequest, NextResponse } from "next/server";

import { generateBatchesForProcessingDate } from "@/lib/settlement-batch-generator";

/** Shadow-mode batch generation: validates batch logic without moving money.
 * Requires SETTLEMENT_BATCH_GENERATION_ENABLED or shadow=1 query param.
 */
export async function POST(req: NextRequest) {
  const expected = (process.env.ADMIN_API_SECRET ?? "").trim();
  const supplied = req.headers.get("authorization") ?? "";
  const token = supplied.startsWith("Bearer ") ? supplied.slice(7).trim() : "";
  if (!expected || token !== expected) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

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
