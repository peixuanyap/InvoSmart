import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { askLhdnNow, tinQuestion, tinRefusal } from "../src/services/tinCheck.js";

// UAT issue 1: a TIN LHDN cannot find is caught when the record is saved.
describe("checking a TIN with LHDN before saving", () => {
  const id = { tin: "c2584563202", registrationType: "BRN", registrationNo: "202001234567" };

  it("passes on LHDN's answer", async () => {
    const no = await askLhdnNow(id, { validate: async () => ({ valid: false, message: "not found" }) });
    assert.equal(no.valid, false);
    assert.match(tinRefusal(id), /LHDN cannot find TIN C2584563202 with BRN 202001234567/);
  });

  it("gives no answer when LHDN cannot be asked, so the save goes ahead", async () => {
    assert.equal(await askLhdnNow(id, { validate: async () => { throw new Error("not connected"); } }), null);
    assert.equal(await askLhdnNow(id, { ms: 20, validate: () => new Promise(() => {}) }), null);
  });

  it("does not ask about general TINs or without an ID number", () => {
    assert.equal(tinQuestion({ tin: "EI00000000010", registrationNo: "NA" }), null);
    assert.equal(tinQuestion({ tin: "C2584563202", registrationNo: "" }), null);
  });
});
