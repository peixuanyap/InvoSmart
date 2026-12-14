// Which deadline alert a document is due (jobs/complianceAlerts.js).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { issueAlertFor } from "../src/jobs/complianceAlerts.js";

const now = new Date("2026-12-14T04:00:00Z");          // 12:00 in Malaysia
describe("issueAlertFor", () => {
  it("nothing in the first 48 hours", () => assert.equal(issueAlertFor({ issue_date: "2026-12-13", issue_time: "09:00:00" }, now), null));
  it("between 48 and 72 hours: the hours left", () =>
    assert.deepEqual(issueAlertFor({ issue_date: "2026-12-12", issue_time: "09:00:00" }, now), { kind: "issue_deadline", hoursLeft: 21 }));
  it("past 72 hours: expired", () =>
    assert.equal(issueAlertFor({ issue_date: "2026-12-10", issue_time: "09:00:00" }, now).kind, "issue_expired"));
});
