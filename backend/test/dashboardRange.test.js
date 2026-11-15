import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardRange } from "../src/services/dashboardRange.js";

test("year covers the calendar year, charted by month", () => {
  const r = dashboardRange("year", "2026-10-15");
  assert.equal(r.from, "2026-01-01");
  assert.equal(r.to, "2027-01-01");
  assert.equal(r.trunc, "month");
});

test("month covers the calendar month, charted by day", () => {
  const r = dashboardRange("month", "2028-02-10");
  assert.deepEqual([r.from, r.to, r.lastDay, r.trunc], ["2028-02-01", "2028-03-01", "2028-02-29", "day"]);
});

test("week runs Monday to Sunday, across a month end", () => {
  const r = dashboardRange("week", "2026-10-30"); // a Friday
  assert.deepEqual([r.from, r.to, r.lastDay], ["2026-10-26", "2026-11-02", "2026-11-01"]);
  assert.equal(dashboardRange("week", "2026-11-01").from, "2026-10-26"); // Sunday belongs to the week before
});

test("defaults to today in Malaysia and rejects bad input", () => {
  // 2026-11-14 20:00 UTC is already the 15th in Malaysia
  assert.equal(dashboardRange("month", undefined, Date.UTC(2026, 10, 14, 20)).from, "2026-11-01");
  assert.equal(dashboardRange("week", undefined, Date.UTC(2026, 10, 14, 20)).from, "2026-11-09");
  assert.equal(dashboardRange("decade", "2026-01-01"), null);
  assert.equal(dashboardRange("month", "2026-13-40"), null);
  assert.equal(dashboardRange("month", "15/11/2026"), null);
});
