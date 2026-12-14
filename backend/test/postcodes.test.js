// Postcode formats by country (services/postcodes.js).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkPostcode } from "../src/services/postcodes.js";
import { FIELD_VALIDATORS } from "../src/services/lhdnValidation.js";

describe("checkPostcode", () => {
  const ok = [["50480", "MYS"], ["018956", "SGP"], ["10110", "IDN"], ["SW1A 1AA", "GBR"], ["94105-1234", "USA"],
    ["K1A 0B1", "CAN"], ["100-0001", "JPN"], ["1012 AB", "NLD"], ["BS8811", "BRN"], ["anything", "HKG"], ["", "SGP"]];
  for (const [v, c] of ok) it(`${c} ${v || "(blank)"} is accepted`, () => assert.equal(checkPostcode(v, c).valid, true));

  const bad = [["5048", "MYS", /5 digits/], ["50480", "SGP", /Singapore must be 6 digits/], ["12345", "GBR", /United Kingdom/], ["00123", "MYS", /start from 01000/]];
  for (const [v, c, re] of bad) it(`${c} ${v} is refused with the country's format`, () => {
    const r = checkPostcode(v, c);
    assert.equal(r.valid, false);
    assert.match(r.message, re);
  });
  it("a Malaysian address keeps the 5-digit rule in the field validator", () => {
    assert.equal(FIELD_VALIDATORS.postcode("5048").valid, false);
    assert.equal(FIELD_VALIDATORS.postcode("018956", "SGP").valid, true);
  });
});
