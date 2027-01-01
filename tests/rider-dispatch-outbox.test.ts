import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function source(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

const DISPATCH = source("src/lib/rider-dispatch.ts");
const MERCHANT_ORDERS = source("src/db/merchant-orders.ts");

test("Rider outbox claims only due PENDING jobs with a conditional update", () => {
  assert.match(DISPATCH, /status:\s*"PROCESSING"[\s\S]*?attempts:\s*sql`[^`]*\+ 1`/);
  assert.match(DISPATCH, /eq\(riderDeliveryOutbox\.status,\s*"PENDING"\)/);
  assert.match(DISPATCH, /or\(isNull\(riderDeliveryOutbox\.nextAttemptAt\),\s*lte\(riderDeliveryOutbox\.nextAttemptAt,\s*now\)\)/);
  assert.match(DISPATCH, /\.returning\(\)/);
  assert.match(DISPATCH, /if\s*\(!job\)\s*return\s*\{\s*status:\s*"skipped"/);
});

test("Rider outbox recovers abandoned PROCESSING claims after the lock timeout", () => {
  assert.match(DISPATCH, /eq\(riderDeliveryOutbox\.status,\s*"PROCESSING"\)/);
  assert.match(DISPATCH, /lt\(riderDeliveryOutbox\.lockedAt,\s*new Date\(now\.getTime\(\)\s*-\s*120_000\)\)/);
  assert.match(DISPATCH, /status:\s*"PENDING",\s*lockedAt:\s*null/);
});

test("Rider outbox retries transient failures with bounded exponential backoff", () => {
  assert.match(DISPATCH, /function retryAt\(attempt: number\)/);
  assert.match(DISPATCH, /Math\.min\(30,\s*2\s*\*\*\s*Math\.min\(attempt,\s*5\)\)/);
  assert.match(DISPATCH, /nextAttemptAt:\s*permanent\s*\?\s*null\s*:\s*retryAt\(job\.attempts\)/);
});

test("permanent validation and configuration failures are marked FAILED", () => {
  assert.match(DISPATCH, /status:\s*permanent\s*\?\s*"FAILED"\s*:\s*"PENDING"/);
  assert.match(DISPATCH, /fail\("Delivery order could not be verified",\s*true\)/);
  assert.match(DISPATCH, /fail\("Rider integration secret is not configured",\s*true\)/);
  assert.match(DISPATCH, /fail\("Customer delivery address or coordinates are incomplete",\s*true\)/);
});

test("Rider handoff uses the durable event ID and signs the exact request body", () => {
  assert.match(DISPATCH, /eventId:\s*job\.eventId/);
  assert.match(DISPATCH, /createHmac\("sha256",\s*secret\)/);
  assert.match(DISPATCH, /`\$\{timestamp\}\.POST\.\$\{RIDER_PATH\}\.\.\$\{rawBody\}`/);
  assert.match(DISPATCH, /"x-savour-timestamp":\s*timestamp/);
  assert.match(DISPATCH, /"x-savour-signature":\s*signature/);
});

test("Marketplace links Rider ownership only after a confirmed task ID", () => {
  const confirmation = DISPATCH.indexOf("if (!response.ok || typeof taskId !== \"string\"");
  const ownership = DISPATCH.indexOf("markMerchantOrderRiderManaged(");
  assert.ok(confirmation >= 0, "Rider response must be checked");
  assert.ok(ownership > confirmation, "ownership must only be linked after response confirmation");
  assert.match(DISPATCH, /data\?:\s*\{\s*task\?:\s*\{\s*id\?:\s*unknown\s*\}/);
  assert.match(DISPATCH, /if \(!saved\.ok\) return await fail/);
});

test("already-linked Rider tasks are treated idempotently", () => {
  assert.match(DISPATCH, /if \(order\.riderManaged && order\.riderDeliveryTaskId\)/);
  assert.match(DISPATCH, /status:\s*"SUCCEEDED"[\s\S]*?return \{\s*status:\s*"dispatched",\s*taskId:\s*order\.riderDeliveryTaskId\s*\}/);
});

test("merchant acceptance inserts the Rider outbox job in the same transaction", () => {
  const insert = MERCHANT_ORDERS.indexOf("tx.insert(riderDeliveryOutbox)");
  assert.ok(insert >= 0, "acceptance must insert a Rider outbox job");
  const transition = MERCHANT_ORDERS.indexOf("await tx.update(orders).set({");
  assert.ok(transition >= 0 && insert > transition, "outbox insert must follow the order transition in the transaction");
  const block = MERCHANT_ORDERS.slice(transition, insert + 700);
  assert.match(block, /expectedStatus === "PLACED"/);
  assert.match(block, /nextStatus === "PREPARING"/);
  assert.match(block, /merchantFulfilment === "delivery"/);
  assert.match(block, /eventId:\s*`savour_order_\$\{current\.id\}`/);
  assert.match(block, /onConflictDoNothing/);
});

test("scheduled drain selects due jobs and caps each batch at 100", () => {
  assert.match(DISPATCH, /Math\.max\(1,\s*Math\.min\(100,\s*limit\)\)/);
  assert.match(DISPATCH, /orderBy\(riderDeliveryOutbox\.id\)/);
  assert.match(DISPATCH, /if \(result\.status !== "skipped"\) processed \+= 1/);
});
