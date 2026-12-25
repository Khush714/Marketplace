import "server-only";

import { db } from "@/db";
import { createSettlementRecordDrainStore } from "@/lib/settlement-record-cursors-core";

/**
 * Default settlement drain cursor store bound to the application database
 * connection.
 */
export const settlementRecordDrainStore: ReturnType<typeof createSettlementRecordDrainStore> =
  createSettlementRecordDrainStore(db);
