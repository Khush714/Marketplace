import test from "node:test";
import assert from "node:assert/strict";
import {
  createInitialSettlementAgreementTerms,
  validateSettlementAgreementTerms,
} from "../src/lib/settlement-agreement-terms";

test("new Savour agreement starts with zero commission", () => {
  const terms = createInitialSettlementAgreementTerms({
    agreementVersion: 1,
    effectiveFrom: new Date("2026-12-16T00:00:00Z"),
    signedAt: new Date("2026-12-16T01:00:00Z"),
  });
  assert.equal(terms.commissionRateBps, 0);
  assert.equal(terms.commissionGstRateBps, 1_800);
  validateSettlementAgreementTerms(terms);
});

test("missing agreement terms block settlement", () => {
  assert.throws(
    () => validateSettlementAgreementTerms(null),
    /signed commercial agreement terms are missing/,
  );
});

test("agreement cannot be signed before its effective date", () => {
  assert.throws(
    () => createInitialSettlementAgreementTerms({
      agreementVersion: 1,
      effectiveFrom: new Date("2026-12-17T00:00:00Z"),
      signedAt: new Date("2026-12-16T00:00:00Z"),
    }),
    /cannot be signed before/,
  );
});
