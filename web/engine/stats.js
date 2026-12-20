// Statistical summary (markdown). Used as notes when no AI is connected, and as the
// basis for the AI's notes when one is.

import { Counter, dayNumber, isoWeek, todayYMD } from "./util.js";

export function summarize(meetings, organizations, cfg, today = todayYMD()) {
  if (!meetings.length) return "# Notes\n\nNo meetings in this range.\n";
  const t = dayNumber(today);
  const label = cfg.labels.organization.toLowerCase();
  const real = meetings.filter(m => m.is_prep_block !== "true" && m.category !== "Solo");
  const external = real.filter(m => m.is_internal !== "true");

  const lines = [
    "# Meeting summary", "",
    `- Range: ${meetings[0].timestamp.slice(0, 10)} → ${meetings[meetings.length - 1].timestamp.slice(0, 10)}`,
    `- Meetings with other people: ${real.length} (${external.length} external, ${real.length - external.length} internal)`,
    `- Distinct ${label}s met: ${organizations.length}`,
    "", "## By category",
  ];
  for (const [cat, n] of new Counter(real.map(m => m.category)).mostCommon()) lines.push(`- ${cat || "(none)"}: ${n}`);

  lines.push("", `## Most-met ${label}s`);
  for (const o of organizations.slice(0, 10)) {
    lines.push(`- ${o.organization}: ${o.meetings_count} meetings, ${o.num_people_met} people, ${o.first_met} → ${o.last_met}`);
  }

  const fresh = organizations.filter(o => dayNumber(o.first_met) >= t - 30);
  const quiet = organizations.filter(o => Number(o.meetings_count) >= 3 && dayNumber(o.last_met) < t - 45);
  const growing = [];
  for (const o of organizations) {
    const dates = external.filter(m => m.organization === o.organization).map(m => dayNumber(m.timestamp)).sort((a, b) => a - b);
    if (dates.length >= 3 && dates[dates.length - 1] >= t - 45) {
      const gaps = dates.slice(1).map((d, i) => d - dates[i]);
      const earlier = gaps.slice(0, -1);
      if (gaps[gaps.length - 1] < earlier.reduce((s, g) => s + g, 0) / Math.max(1, earlier.length)) growing.push(o.organization);
    }
  }
  const list = (xs, f) => (xs.length ? xs.map(f) : ["- none"]);
  lines.push("", "## New in the last 30 days", ...list(fresh, o => `- ${o.organization} (first met ${o.first_met})`));
  lines.push("", "## Meeting more often lately", ...list(growing.slice(0, 10), g => `- ${g}`));
  lines.push("", "## Gone quiet (3+ meetings, none in 45 days)", ...list(quiet.slice(0, 10), o => `- ${o.organization} (last ${o.last_met})`));

  const weeks = new Counter(external.map(m => isoWeek(m.timestamp).join("-")));
  if (weeks.size) {
    const [key, n] = weeks.mostCommon(1)[0];
    const [y, w] = key.split("-");
    lines.push("", `Busiest week for external meetings: ${y}-W${w.padStart(2, "0")} (${n} meetings).`);
  }
  return lines.join("\n") + "\n";
}
