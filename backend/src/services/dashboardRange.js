// Date ranges for the dashboard's year / month / week filter.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];
const DAY = 864e5;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * The calendar year, month, or Monday-to-Sunday week containing `date`
 * (YYYY-MM-DD, default today in Malaysia). Returns null for a bad input.
 *   from / to  — [from, to) filter on issue_date
 *   last       — start of the last chart bucket; lastDay — last day in range
 *   trunc      — chart bucket ('month' for a year, 'day' otherwise)
 *   labelFmt   — Postgres to_char format for the bucket labels
 */
export const dashboardRange = (period, date, now = Date.now()) => {
  if (!["year", "month", "week"].includes(period)) return null;
  const d = date || new Date(now + 8 * 3600e3).toISOString().slice(0, 10); // UTC+8
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + "T00:00:00Z"))) return null;
  const [y, m, day] = d.split("-").map(Number);
  if (period === "year") {
    return { type: "year", from: `${y}-01-01`, to: `${y + 1}-01-01`, last: `${y}-12-01`, lastDay: `${y}-12-31`,
             trunc: "month", labelFmt: "Mon", label: String(y) };
  }
  if (period === "month") {
    const from = Date.UTC(y, m - 1, 1), to = Date.UTC(y, m, 1);
    return { type: "month", from: iso(from), to: iso(to), last: iso(to - DAY), lastDay: iso(to - DAY),
             trunc: "day", labelFmt: "FMDD", label: `${MONTHS[m - 1]} ${y}` };
  }
  const t = Date.UTC(y, m - 1, day);
  const monday = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;
  const sunday = monday + 6 * DAY;
  const short = (x) => { const z = new Date(x); return `${z.getUTCDate()} ${MONTHS[z.getUTCMonth()].slice(0, 3)}`; };
  return { type: "week", from: iso(monday), to: iso(monday + 7 * DAY), last: iso(sunday), lastDay: iso(sunday),
           trunc: "day", labelFmt: "Dy DD", label: `${short(monday)} – ${short(sunday)} ${new Date(sunday).getUTCFullYear()}` };
};
