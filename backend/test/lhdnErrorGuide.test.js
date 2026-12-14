// Plain-language help for LHDN rejection reasons (services/lhdnErrorGuide.js).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseReason, explainFromGuide, actionsFor, GUIDE } from "../src/services/lhdnErrorGuide.js";

const ERR406 = "Step05-Taxpayer Profile Validator: Buyer TIN is invalid. Kindly use the Search TIN function to get the correct TIN Please refer to https://sdk.myinvois.hasil.gov.my/documentvalidationrules/taxpayer-validator-error/#ERR406 (document.Invoice.AccountingCustomerParty.Party.PartyIdentification.ID)";
const HEADLINE = "Step05-Taxpayer Profile Validator: Step05-Invalid Taxpayer Profile Validator [Error05]";

describe("parseReason", () => {
  it("reads the code, step and field path", () => {
    const r = parseReason(ERR406);
    assert.equal(r.code, "ERR406");
    assert.equal(r.step, "Step05-Taxpayer Profile Validator");
    assert.equal(r.party, "customer");
    assert.equal(r.generic, false);
  });
  it("recognises a step's headline", () => assert.equal(parseReason(HEADLINE).generic, true));
});

describe("explainFromGuide", () => {
  const invoice = { type_code: "01", client_id: 12 };
  it("explains ERR406 and offers to check the buyer's TIN; the headline is folded in", () => {
    const { explained, unknown } = explainFromGuide(invoice, [HEADLINE, ERR406]);
    assert.equal(explained.length, 1);
    assert.equal(unknown.length, 0);
    assert.equal(explained[0].title, "Buyer TIN not recognised");
    assert.deepEqual(explained[0].actions.map((a) => a.action || a.type), ["verify_tin", "client"]);
  });
  it("an unknown reason is left for the LLM", () => {
    const { unknown } = explainFromGuide(invoice, ["Step04-Code Field Validator: something new (document.Invoice.InvoiceLine)"]);
    assert.equal(unknown.length, 1);
  });
  it("every guide entry has a title, an explanation and fix steps", () => {
    for (const [code, g] of Object.entries(GUIDE)) {
      assert.ok(g.title && g.what && g.fix.length, code);
    }
  });
});

describe("actionsFor", () => {
  it("on a self-billed document the supplier is the client", () => {
    const a = actionsFor({ type_code: "11", client_id: 3 }, { party: "supplier", topic: "tin" });
    assert.deepEqual(a.map((x) => x.label), ["Check supplier TIN now", "Edit supplier"]);
  });
  it("the company's own details point to the profile", () => {
    assert.deepEqual(actionsFor({ type_code: "01", client_id: 3 }, { party: "supplier", topic: "tin" }).map((x) => x.route), ["/profile"]);
  });
});
