import { NextRequest, NextResponse } from "next/server";

import { processPendingRiderDeliveryOutbox } from "@/lib/rider-dispatch";
import { requireCronAuth } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

async function run() {
  const processed = await processPendingRiderDeliveryOutbox(50);
  return NextResponse.json({ ok: true, processed });
}

export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  return run();
}

export async function GET(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  return run();
}
