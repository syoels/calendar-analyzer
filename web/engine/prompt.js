// "Ask my AI app": a ready-made question the user can share with the AI app they already use
// (Claude, Gemini, ChatGPT…), running on their own subscription. No key is involved.
//
// It carries only aggregates: organization names, categories, meeting counts and dates, and the
// statistical summary. It never includes people's names, email addresses or meeting titles.

const MAX_CHARS = 12000;

const cell = s => String(s ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").trim();

export function buildAskPrompt(result, { context = "", maxOrgs = 30 } = {}) {
  const meta = result.meta || {};
  const orgs = result.organizations || [];
  const range = meta.start_date && meta.end_date ? `${meta.start_date} → ${meta.end_date}` : "";

  const head = [
    "You are helping me understand my own calendar. Below is a summary of my meetings" +
      (range ? ` from ${range}` : "") + ", produced by a calendar analysis app.",
    "",
    "Please give me:",
    "1. The 3–5 most important patterns: relationships that are growing, going quiet, or changing.",
    "2. Concrete follow-ups I should consider, and with whom (by organization).",
    "3. Anything about how I spend my meeting time that I might want to change.",
    "Only draw conclusions the data supports, and say when something is uncertain.",
  ];
  if (String(context).trim()) head.push("", `My goal: ${String(context).trim()}`);

  const table = [];
  if (orgs.length) {
    table.push("## Organizations", "", "| Organization | Category | Meetings | People | First met | Last met |", "|---|---|---|---|---|---|");
    for (const o of orgs.slice(0, maxOrgs)) {
      table.push(`| ${cell(o.organization)} | ${cell(o.category)} | ${o.meetings_count} | ${o.num_people_met} | ${o.first_met} | ${o.last_met} |`);
    }
    if (orgs.length > maxOrgs) table.push("", `(and ${orgs.length - maxOrgs} more)`);
  }

  let text = [...head, "", "---", "", String(result.summary || "").trim(), "", ...table].join("\n").trim() + "\n";
  // keep it short enough to pass between phone apps: drop table rows from the end until it fits
  while (text.length > MAX_CHARS && maxOrgs > 5) {
    maxOrgs = Math.floor(maxOrgs * 0.8);
    text = buildAskPrompt(result, { context, maxOrgs });
  }
  return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS - 2) + "…\n" : text;
}
