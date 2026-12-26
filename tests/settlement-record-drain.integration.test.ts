import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool, type PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { createSettlementRecordDrainStore } from "../src/lib/settlement-record-cursors-core";
import { eq } from "drizzle-orm";
import {
  settlementRecordDrainCursors,
  restaurants,
} from "@/db/schema";
import type {
  CursorState,
  DrainClaim,
  DrainLane,
} from "../src/lib/settlement-record-pagination-core";

// ---------------------------------------------------------------------------
// Environment validation
// ---------------------------------------------------------------------------
const testDbUrl = process.env.TEST_DATABASE_URL;
const integrationEnabled = process.env.SETTLEMENT_RECORD_INTEGRATION_TEST === "1";

function isValidTestDatabaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;
    const dbName = parsed.pathname.replace(/^\//, "");
    return (hostname === "localhost" || hostname === "127.0.0.1") && dbName.endsWith("_test");
  } catch {
    return false;
  }
}

if (integrationEnabled && !testDbUrl) {
  throw new Error("TEST_DATABASE_URL is required when SETTLEMENT_RECORD_INTEGRATION_TEST=1");
}
if (integrationEnabled && testDbUrl && !isValidTestDatabaseUrl(testDbUrl)) {
  throw new Error("TEST_DATABASE_URL database identity validation failed");
}

const canRun = integrationEnabled && testDbUrl;

const testDb = canRun ? test : test.skip;

// ---------------------------------------------------------------------------
// Integration tests
// ---------------------------------------------------------------------------

testDb("claimLane - simultaneous start claims: only one worker wins", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });

  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let clientA: PoolClient | null = null;
  let clientB: PoolClient | null = null;
  let dbA: any = null;

  try {
    clientA = await pool.connect();
    dbA = drizzle(clientA);

    try {
      clientB = await pool.connect();
      const dbB = drizzle(clientB);

      try {
        const storeA = createSettlementRecordDrainStore(dbA);
        const storeB = createSettlementRecordDrainStore(dbB);

        const [restaurant] = await dbA
          .insert(restaurants)
          .values({
            slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            name: "Test Restaurant",
            cuisines: ["Indian"],
            imageUrl: "https://example.com/img.jpg",
            heroUrl: "https://example.com/hero.jpg",
            locality: "Test Locality",
          })
          .returning({ id: restaurants.id });

        lane = {
          restaurantId: restaurant.id,
          lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
        restaurantId = restaurant.id;

        // Two concurrent claims on the same lane via separate connections
        const [resultA, resultB] = await Promise.all([
          storeA.claimLane(lane, "worker-A", { kind: "persisted" }, 5_000, new Date()),
          storeB.claimLane(lane, "worker-B", { kind: "persisted" }, 5_000, new Date()),
        ]);

        const results = [resultA, resultB];
        const winners = results.filter((r) => r !== null);
        assert.equal(winners.length, 1, "Only one worker should win the claim");

        const winner = winners[0] as CursorState;
        assert.ok(
          winner.leaseOwner === "worker-A" || winner.leaseOwner === "worker-B",
          `Winner should be worker-A or worker-B, got ${winner.leaseOwner}`
        );
      } finally {
        if (clientB) await clientB.release();
      }
    } finally {
      if (clientA) await clientA.release();
    }
  } finally {
    // Clean up cursor row and restaurant owned by this test
    try {
      if (lane && dbA) {
        await dbA
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && dbA) {
        await dbA.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}

    // Always close pool, even if cleanup above threw
    try {
      await pool.end();
    } catch {}
  }
});

testDb("claimLane - persisted claim by different owner blocked while lease valid", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });

  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimedA = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimedA, "First claim should succeed");

    const claimedB = await store.claimLane(
      lane,
      "owner-B",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.equal(
      claimedB,
      null,
      "Different owner should not be able to claim while lease is valid"
    );
  } finally {
    // Clean up cursor row and restaurant owned by this test
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("claimLane - same owner re-claims while lease valid", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });

  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimedA = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimedA, "First claim should succeed");

    const claimedAgain = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimedAgain, "Same owner should be able to re-claim while lease valid");
    assert.equal(
      claimedAgain!.leaseOwner,
      "owner-A",
      "Lease owner should remain the same owner"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("renewLane - same owner before expiry succeeds", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      5_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    // Renew before expiry (lease is 5000ms, renew after 1000ms)
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const renewalNow = new Date();
    const renewed = await store.renewLane(claimed, "owner-A", 5_000, renewalNow);
    assert.ok(renewed, "Owner should be able to renew before expiry");
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("renewLane - wrong owner rejected", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    // Different owner tries to renew - should fail
    const renewed = await store.renewLane(claimed, "owner-B", 30_000, new Date());
    assert.equal(
      renewed,
      false,
      "Different owner should not be able to renew while lease is valid"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("renewLane - expired lease rejected", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      1_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    // Wait for lease to expire (1000ms lease, wait 1500ms)
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const afterExpiry = new Date();

    const renewed = await store.renewLane(claimed, "owner-A", 5_000, afterExpiry);
    assert.equal(
      renewed,
      false,
      "Expired lease should not be renewable by the same owner"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("claimLane - new claim after expiry succeeds", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimedA = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      1_000,
      new Date()
    );
    assert.ok(claimedA, "First claim should succeed");

    // Wait for expiry
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const afterExpiry = new Date();

    const claimedB = await store.claimLane(
      lane,
      "owner-B",
      { kind: "persisted" },
      30_000,
      afterExpiry
    );
    assert.ok(claimedB, "New claim should succeed after expiry");
    assert.equal(
      claimedB!.leaseOwner,
      "owner-B",
      "New owner should own the lease after expiry"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("completeLane - successful completion by owner", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    const cursor: CursorState = {
      id: claimed.id,
      restaurantId: claimed.restaurantId,
      lane: claimed.lane,
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now() - 1000, paymentId: 1 },
      pageNumber: 0,
      processedCount: 0,
      leaseOwner: claimed.leaseOwner,
      leaseUntil: claimed.leaseUntil,
      updatedAt: claimed.updatedAt,
    };

    const completed = await store.completeLane({
      state: cursor,
      owner: "owner-A",
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 2 },
      pageNumber: 1,
      processedCount: 5,
      now: new Date(),
    });
    assert.ok(completed, "Owner should be able to complete");
    assert.equal(cursor.pageNumber, 0, "Cursor page number should be 0 before completion");

    // Verify the row was updated
    const updated = await store.readLane(lane);
    assert.ok(updated, "Cursor row should exist");
    assert.equal(updated.leaseOwner, null, "Lease owner should be cleared after completion");
    assert.equal(updated.leaseUntil, null, "Lease until should be cleared after completion");
    assert.equal(updated.pageNumber, 1, "Page number should be updated");
    assert.equal(updated.processedCount, 5, "Processed count should be updated");
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("completeLane - expired lease rejected", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      1_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    // Wait for expiry
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const afterExpiry = new Date();

    const cursor: CursorState = {
      id: claimed.id,
      restaurantId: claimed.restaurantId,
      lane: claimed.lane,
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 1 },
      pageNumber: 0,
      processedCount: 0,
      leaseOwner: claimed.leaseOwner,
      leaseUntil: claimed.leaseUntil,
      updatedAt: claimed.updatedAt,
    };

    const completed = await store.completeLane({
      state: cursor,
      owner: "owner-A",
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 2 },
      pageNumber: 1,
      processedCount: 5,
      now: afterExpiry,
    });
    assert.equal(
      completed,
      false,
      "Expired lease should not allow completion"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("completeLane - wrong owner rejected", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    const cursor: CursorState = {
      id: claimed.id,
      restaurantId: claimed.restaurantId,
      lane: claimed.lane,
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 1 },
      pageNumber: 0,
      processedCount: 0,
      leaseOwner: claimed.leaseOwner,
      leaseUntil: claimed.leaseUntil,
      updatedAt: claimed.updatedAt,
    };

    const completed = await store.completeLane({
      state: cursor,
      owner: "owner-B",
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 2 },
      pageNumber: 1,
      processedCount: 5,
      now: new Date(),
    });
    assert.equal(
      completed,
      false,
      "Wrong owner should not be able to complete"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("releaseLane - owner releases successfully", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    const cursor: CursorState = {
      id: claimed.id,
      restaurantId: claimed.restaurantId,
      lane: claimed.lane,
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 1 },
      pageNumber: 0,
      processedCount: 0,
      leaseOwner: claimed.leaseOwner,
      leaseUntil: claimed.leaseUntil,
      updatedAt: claimed.updatedAt,
    };

    await store.releaseLane(cursor, "owner-A");

    const updated = await store.readLane(lane);
    assert.ok(updated, "Cursor row should exist");
    assert.equal(updated.leaseOwner, null, "Lease owner should be cleared after release");
    assert.equal(updated.leaseUntil, null, "Lease until should be cleared after release");

    // Another worker should be able to claim after release
    const claimedAgain = await store.claimLane(
      lane,
      "owner-B",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimedAgain, "New owner should be able to claim after release");
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});

testDb("releaseLane - wrong owner cannot release", async () => {
  const pool = new Pool({ connectionString: testDbUrl! });
  let restaurantId: number | null = null;
  let lane: DrainLane | null = null;
  let client: PoolClient | null = null;
  let db: any = null;

  try {
    client = await pool.connect();
    db = drizzle(client);
    const store = createSettlementRecordDrainStore(db);

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        slug: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: "Test Restaurant",
        cuisines: ["Indian"],
        imageUrl: "https://example.com/img.jpg",
        heroUrl: "https://example.com/hero.jpg",
        locality: "Test Locality",
      })
      .returning({ id: restaurants.id });

    lane = {
      restaurantId: restaurant.id,
      lane: `test-lane-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    restaurantId = restaurant.id;

    const claimed = await store.claimLane(
      lane,
      "owner-A",
      { kind: "persisted" },
      30_000,
      new Date()
    );
    assert.ok(claimed, "Claim should succeed");

    const cursor: CursorState = {
      id: claimed.id,
      restaurantId: claimed.restaurantId,
      lane: claimed.lane,
      windowFrom: claimed.windowFrom,
      windowTo: claimed.windowTo,
      cursor: { capturedAtMs: Date.now(), paymentId: 1 },
      pageNumber: 0,
      processedCount: 0,
      leaseOwner: claimed.leaseOwner,
      leaseUntil: claimed.leaseUntil,
      updatedAt: claimed.updatedAt,
    };

    // Wrong owner tries to release - should be a no-op
    await store.releaseLane(cursor, "owner-B");

    const updated = await store.readLane(lane);
    assert.ok(updated, "Cursor row should exist");
    assert.equal(
      updated.leaseOwner,
      "owner-A",
      "Lease owner should not change after wrong-owner release attempt"
    );
  } finally {
    // Clean up
    try {
      if (lane && db) {
        await db
          .delete(settlementRecordDrainCursors)
          .where(eq(settlementRecordDrainCursors.lane, lane.lane));
      }
    } catch {}
    try {
      if (restaurantId && db) {
        await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
      }
    } catch {}
    try {
      if (client) await client.release();
    } catch {}
    try {
      await pool.end();
    } catch {}
  }
});