// Suggestions from past invoices (services/suggestions.js): the pure parts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { trigramSimilarity, smoothed, itemScore, preferredPrice, seesAll } from "../src/services/suggestions.js";

describe("suggestions", () => {
  it("trigram similarity: same words score high, different ones low", () => {
    assert.ok(trigramSimilarity("Monthly office cleaning", "monthly  OFFICE cleaning") > 0.95);
    assert.ok(trigramSimilarity("office cleaning", "Monthly office cleaning") > 0.5);
    assert.ok(trigramSimilarity("laptop", "A4 paper") < 0.1);
  });
  it("picks nudge an item up, but less than a better match", () => {
    assert.ok(itemScore(0.7, 5) > itemScore(0.7, 0));
    assert.ok(itemScore(0.9, 0) > itemScore(0.7, 20));
  });
  it("the preferred price follows what users chose, smoothed", () => {
    assert.equal(preferredPrice(0, 0), "last");
    assert.equal(preferredPrice(0, 1), "usual");
    assert.equal(preferredPrice(3, 1), "last");
    assert.equal(smoothed(0, 0), 0.5);
  });
  it("staff without 'view history' only see their own invoices", () => {
    assert.equal(seesAll({ role: "staff" }, { can_view_history: false }), false);
    assert.equal(seesAll({ role: "staff" }, { can_view_history: true }), true);
    assert.equal(seesAll({ role: "admin" }, {}), true);
  });
});

import { normaliseName } from "../src/services/suggestions.js";
describe("normaliseName", () => {
  it("drops legal suffixes and punctuation", () => {
    assert.equal(normaliseName("PUBLIC BANK BHD."), "public bank");
    assert.equal(normaliseName("Public Bank Berhad"), "public bank");
    assert.equal(normaliseName("Maju Jaya Sdn. Bhd."), "maju jaya");
  });
});
