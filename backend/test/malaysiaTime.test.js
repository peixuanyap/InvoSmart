// Issue date and time mean the same moment on every computer: a backend in
// Malaysia time and one in UTC (Render) must send LHDN the same IssueDate /
// IssueTime and read stored times the same way.
// Each case runs in a child process with TZ set, since a process's timezone
// is fixed once dates are used.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** Runs a snippet with the given TZ and returns its JSON output. */
const inTz = (tz, code) =>
  JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    env: { ...process.env, TZ: tz }, cwd: SRC, encoding: "utf8",
  }).trim().split("\n").pop());

const SNIPPET = `
  import pkg from "pg";
  await import("./config/db.js");                     // installs the date parsers
  const { types } = pkg;
  const { lhdnIssueDateTime, issuedAt } = await import("./services/malaysiaTime.js");
  const { buildUblDocument } = await import("./services/ublBuilder.js");
  const asDb = (oid, s) => types.getTypeParser(oid)(s);
  const issueDate = asDb(1082, "2026-12-02");          // as the DATE column comes back
  const doc = buildUblDocument({ invoice_number: "X", type_code: "01", issue_date: issueDate,
    issue_time: "12:52:26", currency_code: "MYR", lines: [] });
  const inv = doc.Invoice[0];
  console.log(JSON.stringify({
    date: inv.IssueDate[0]._, time: inv.IssueTime[0]._,
    validated: asDb(1114, "2026-12-02 13:39:44").toISOString(),
    issued: issuedAt("2026-12-02", "00:30:00").toISOString(),
    lhdn: lhdnIssueDateTime("2026-12-02", "00:30:00"),
  }));
`;

describe("issue date and time are timezone-proof", () => {
  const my = inTz("Asia/Kuala_Lumpur", SNIPPET);
  const utc = inTz("UTC", SNIPPET);

  it("sends LHDN the Malaysian issue moment in UTC", () => {
    // 2 Dec 2026 12:52:26 in Malaysia = 04:52:26 UTC the same day.
    assert.equal(my.date, "2026-12-02");
    assert.equal(my.time, "04:52:26Z");
  });

  it("gives the same answer on a Malaysian PC and on a UTC server", () => {
    assert.deepEqual(my, utc);
  });

  it("reads a stored LHDN validation time as UTC (no 8-hour shift)", () => {
    assert.equal(my.validated, "2026-12-02T13:39:44.000Z");
  });

  it("an invoice issued just after midnight in Malaysia is the previous day in UTC", () => {
    assert.equal(my.issued, "2026-12-01T16:30:00.000Z");
    assert.deepEqual(my.lhdn, { date: "2026-12-01", time: "16:30:00Z" });
  });
});
