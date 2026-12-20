/*
 * Calendar dashboard — one view for an analysis, used by the web app and by the exported
 * single-file dashboard. Classic script (no modules) so it can be inlined anywhere.
 *
 *   CalendarDashboard.mount(element, data, options) → { destroy() }
 *     data:    { meta, meetings, research, researchFields, notes, config }   (pipeline.dashboardData)
 *     options: { standalone, actions: [{ label, onClick, menu?, hint?, danger? }] }  (menu: in the ⋮ menu)
 *
 * Needs d3 v7 (global `d3`) for charts. Pure helpers are exposed as CalendarDashboard._internals
 * so they can be tested without a browser.
 */
(function (root) {
  "use strict";

  // ─── Pure helpers (no DOM, no d3) ──────────────────────────────
  const NON_ORGS = new Set(["Unknown", "Individual", ""]);
  const DAY = 864e5;

  function parseTs(ts) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(ts || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
  }

  function parseMeetings(rows, config) {
    const hl = new Map(((config && config.highlighted) || []).map(h => [h.name.toLowerCase(), h.label || "Highlighted"]));
    return (rows || []).map(r => ({
      ...r,
      date: parseTs(r.timestamp),
      dur: +r.duration_minutes || 30,
      people: String(r.persona || "").split(";").map(s => s.trim()).filter(Boolean),
      cals: String(r.calendar || "").split(";").map(s => s.trim()).filter(Boolean),
      prep: r.is_prep_block === "true" || r.is_prep_block === true,
      internal: r.is_internal === "true" || r.is_internal === true,
      highlighted: r.is_highlighted === "true" || r.is_highlighted === true || hl.has(String(r.organization || "").toLowerCase()),
    })).filter(r => r.date).sort((a, b) => a.date - b.date);
  }

  const isOrgMeeting = m => !m.internal && !NON_ORGS.has(m.organization) && m.category !== "Solo";
  const isReal = m => !m.prep && m.category !== "Solo";
  const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

  /** The date "now" for relative periods: today, or the last meeting if the data ends earlier. */
  function anchorDate(meetings, now) {
    now = now || new Date();
    const last = meetings.length ? meetings[meetings.length - 1].date : now;
    return startOfDay(last < now ? last : now);
  }

  /** [from, to) for a period key, relative to the anchor. null = no limit. */
  function periodRange(period, anchor) {
    if (!period || period === "all") return null;
    const end = new Date(anchor.getTime() + DAY);
    if (period === "ytd") return [new Date(anchor.getFullYear(), 0, 1), end];
    const days = parseInt(period, 10);
    return [new Date(end.getTime() - days * DAY), end];
  }

  function inFocus(config, org, cat) {
    const f = (config && config.focus) || {};
    return (f.organizations || []).some(o => o.toLowerCase() === String(org).toLowerCase()) || (f.categories || []).includes(cat);
  }
  const hasFocus = config => !!(config && config.focus && ((config.focus.organizations || []).length || (config.focus.categories || []).length));

  /** Apply the shared filters. Returns the meetings that every view shows. */
  function applyFilters(meetings, f, config, anchor) {
    const range = periodRange(f.period, anchor || anchorDate(meetings));
    const q = String(f.q || "").trim().toLowerCase();
    const off = f.hiddenCats || new Set();
    const offCals = f.hiddenCals || new Set();
    const orgCats = dominantByOrg(meetings);
    return meetings.filter(m => {
      if (range && (m.date < range[0] || m.date >= range[1])) return false;
      if (off.has(m.category)) return false;
      if (offCals.size && m.cals.length && m.cals.every(c => offCals.has(c))) return false;
      if (!f.includeInternal && (m.internal || m.category === "Internal")) return false;
      if (!f.includeSolo && m.category === "Solo") return false;
      if (f.focusOnly && hasFocus(config) && !inFocus(config, m.organization, orgCats.get(m.organization) || m.category)) return false;
      if (q && !(m.organization + " " + m.title + " " + m.people.join(" ") + " " + (m.estimated_purpose || "")).toLowerCase().includes(q)) return false;
      return true;
    });
  }

  /** Calendar names, most meetings first; [] when the data has fewer than two calendars. */
  function calendarsOf(meetings) {
    const c = new Map();
    for (const m of meetings) for (const k of m.cals || []) c.set(k, (c.get(k) || 0) + 1);
    const names = [...c.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
    return names.length > 1 ? names : [];
  }

  function dominant(values) {
    const c = new Map();
    for (const v of values) c.set(v, (c.get(v) || 0) + 1);
    let best, n = -1;
    for (const [k, v] of c) if (v > n) { best = k; n = v; }
    return best === undefined ? "" : best;
  }

  function dominantByOrg(meetings) {
    const g = new Map();
    for (const m of meetings) if (!m.prep) { if (!g.has(m.organization)) g.set(m.organization, []); g.get(m.organization).push(m.category); }
    return new Map([...g].map(([k, v]) => [k, dominant(v)]));
  }

  /** One summary per organization (prep blocks kept separately). */
  function orgSummaries(meetings) {
    const g = new Map();
    for (const m of meetings) {
      if (!isOrgMeeting(m) && !(m.prep && !NON_ORGS.has(m.organization))) continue;
      if (!g.has(m.organization)) g.set(m.organization, { org: m.organization, all: [], real: [], people: new Set(), hl: false });
      const o = g.get(m.organization);
      o.all.push(m);
      if (!m.prep) { o.real.push(m); m.people.forEach(p => o.people.add(p)); }
      o.hl = o.hl || m.highlighted;
    }
    return [...g.values()].filter(o => o.real.length).map(o => ({
      org: o.org, meetings: o.all, real: o.real, count: o.real.length, people: o.people.size,
      first: o.real[0].date, last: o.real[o.real.length - 1].date,
      category: dominant(o.real.map(m => m.category)), highlighted: o.hl,
    }));
  }

  function peopleSummaries(meetings) {
    const g = new Map();
    for (const m of meetings) {
      if (m.prep) continue;
      for (const p of m.people) {
        const k = p.toLowerCase();
        if (!g.has(k)) g.set(k, { name: p, orgs: [], count: 0, first: m.date, last: m.date });
        const x = g.get(k);
        x.orgs.push(m.organization); x.count++; x.last = m.date;
      }
    }
    return [...g.values()].map(x => ({ name: x.name, org: dominant(x.orgs), count: x.count, first: x.first, last: x.last }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  }

  function weekStart(d) {   // Monday
    const x = startOfDay(d);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }

  /** [{ week: Date, counts: {category: n} }] for every week between the first and last meeting. */
  function weeklyCounts(meetings) {
    if (!meetings.length) return [];
    const byWeek = new Map();
    for (const m of meetings) {
      const k = +weekStart(m.date);
      if (!byWeek.has(k)) byWeek.set(k, {});
      const c = byWeek.get(k);
      c[m.category] = (c[m.category] || 0) + 1;
    }
    const out = [];
    for (let w = weekStart(meetings[0].date); w <= meetings[meetings.length - 1].date; w = new Date(w.getFullYear(), w.getMonth(), w.getDate() + 7)) {
      out.push({ week: w, counts: byWeek.get(+w) || {} });
    }
    return out;
  }

  function kpis(filtered, anchor) {
    const real = filtered.filter(isReal);
    const ext = real.filter(isOrgMeeting);
    const orgs = orgSummaries(filtered);
    const cut = new Date(anchor.getTime() - 30 * DAY);
    const fresh = orgs.filter(o => o.first >= cut);
    const people = new Set(ext.flatMap(m => m.people));
    const weeks = weeklyCounts(ext).map(w => [w.week, Object.values(w.counts).reduce((a, b) => a + b, 0)]).sort((a, b) => b[1] - a[1]);
    const hours = real.reduce((s, m) => s + m.dur, 0) / 60;
    return {
      meetings: real.length, external: ext.length, hours: Math.round(hours),
      organizations: orgs.length, people: people.size, newOrgs: fresh.map(o => o.org),
      busiestWeek: weeks.length && weeks[0][1] ? { week: weeks[0][0], count: weeks[0][1] } : null,
      topOrg: orgs.slice().sort((a, b) => b.count - a.count)[0] || null,
    };
  }

  /** Relationship signals relative to the anchor date. */
  function signals(orgs, anchor) {
    const t = anchor.getTime();
    const quiet = orgs.filter(o => o.count >= 3 && t - o.last.getTime() > 45 * DAY).sort((a, b) => b.count - a.count);
    const growing = orgs.filter(o => {
      if (o.count < 3 || t - o.last.getTime() > 45 * DAY) return false;
      const d = o.real.map(m => startOfDay(m.date).getTime());
      const gaps = d.slice(1).map((x, i) => (x - d[i]) / DAY);
      const earlier = gaps.slice(0, -1);
      return gaps[gaps.length - 1] < earlier.reduce((a, b) => a + b, 0) / Math.max(1, earlier.length);
    });
    const fresh = orgs.filter(o => o.first.getTime() >= t - 30 * DAY).sort((a, b) => a.first - b.first);
    return { quiet, growing, fresh };
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Minimal, safe markdown: headings, lists, rules, paragraphs, bold, italic and inline code.
  function renderMarkdown(md) {
    const inline = s => esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[\s(])[*_]([^*_]+)[*_](?=[\s).,;:!?]|$)/g, "$1<i>$2</i>");
    const out = [];
    let list = false, para = [];
    const flush = () => {
      if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; }
      if (list) { out.push("</ul>"); list = false; }
    };
    for (const raw of String(md || "").split(/\r?\n/)) {
      const line = raw.trim();
      let m;
      if (!line) { flush(); continue; }
      if (/^(-{3,}|\*{3,})$/.test(line)) { flush(); out.push("<hr>"); continue; }
      if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); const lv = Math.min(4, m[1].length + 2); out.push(`<h${lv}>${inline(m[2])}</h${lv}>`); continue; }
      if ((m = /^[-*+]\s+(.*)$/.exec(line)) || (m = /^\d+[.)]\s+(.*)$/.exec(line))) {
        if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; }
        if (!list) { out.push("<ul>"); list = true; }
        out.push(`<li>${inline(m[1])}</li>`);
        continue;
      }
      if (list) { out.push("</ul>"); list = false; }
      para.push(line);
    }
    flush();
    return out.join("\n");
  }

  // no #3b82f6: that blue belongs to the built-in "External" category
  const PALETTE = ["#22c55e", "#a855f7", "#f97316", "#ec4899", "#14b8a6", "#eab308", "#ef4444", "#8b5cf6", "#06b6d4"];
  function colorFor(config, cat) {
    const cc = (config && config.categoryColors) || {};
    if (cc[cat]) return cc[cat];
    let h = 0;
    for (const ch of String(cat)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }

  function toCSV(rows, fields) {
    const cell = v => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [fields.join(","), ...rows.map(r => fields.map(f => cell(r[f])).join(","))].join("\r\n") + "\r\n";
  }

  const internals = { calendarsOf, parseTs, parseMeetings, anchorDate, periodRange, applyFilters, orgSummaries, peopleSummaries,
    weeklyCounts, kpis, signals, renderMarkdown, dominant, weekStart, colorFor, inFocus, hasFocus, toCSV };

  // ─── Formatting ────────────────────────────────────────────────
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const fmtDate = d => `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  const fmtShort = d => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  const fmtDT = d => `${fmtDate(d)} · ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const IRREGULAR = { person: "people" };
  const plural = (n, w) => `${n} ${n === 1 ? w : IRREGULAR[w] || w + "s"}`;

  const VIEWS = [
    ["overview", "Overview"], ["timeline", "Timeline"], ["engagement", "Engagement"], ["categories", "Categories"],
    ["organizations", "Organizations"], ["people", "People"], ["notes", "Notes"],
  ];

  // ─── Mount ─────────────────────────────────────────────────────
  function mount(el, data, options) {
    options = options || {};
    const config = data.config || {};
    const meta = data.meta || {};
    const research = data.research || {};
    const all = parseMeetings(data.meetings, config);
    const anchor = anchorDate(all);
    const orgLabel = (config.labels && config.labels.organization) || "Organization";
    const hl = new Map((config.highlighted || []).map(h => [h.name.toLowerCase(), h.label || "Highlighted"]));
    const allCats = [...new Map(all.filter(m => m.category !== "Solo").map(m => [m.category, 1])).keys()];
    const hover = typeof matchMedia === "function" && matchMedia("(hover: hover)").matches;

    const state = {
      view: "overview",
      filters: { period: "all", hiddenCats: new Set(), hiddenCals: new Set(), includeInternal: true, includeSolo: false,
        focusOnly: false, q: "" },
      minMeetings: (config.vis && config.vis.min_meetings) || 2,
      catMode: "count", orgSort: "count", engageSort: "first",
    };

    el.classList.add("cd");
    el.innerHTML = `
      <div class="cd-head">
        <h1>${esc(meta.calendar_name || "Calendar dashboard")}</h1>
        <div class="cd-sub">${esc([meta.start_date && meta.end_date ? `${meta.start_date} → ${meta.end_date}` : "",
          plural(all.length, "event"), meta.ai ? `AI: ${meta.ai.provider} · ${meta.ai.model}` : "rules only (no AI)"].filter(Boolean).join(" · "))}</div>
        <div class="cd-actions"></div>
      </div>
      <div class="cd-filters">
        <div class="cd-frow">
          <select data-f="period" aria-label="Period">
            <option value="all">All time</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option>
            <option value="180">Last 6 months</option><option value="365">Last 12 months</option><option value="ytd">This year</option>
          </select>
          <input type="search" data-f="q" placeholder="Search ${esc(orgLabel.toLowerCase())}s, people, titles" aria-label="Search">
          <button class="cd-btn cd-morebtn" type="button" aria-expanded="false">Filters</button>
        </div>
        <div class="cd-frow cd-more">
          <label class="cd-toggle" data-focuswrap ${hasFocus(config) ? "" : "hidden"}><input type="checkbox" data-f="focusOnly"> ${esc((config.labels && config.labels.focus) || "Focus")} only</label>
          <label class="cd-toggle"><input type="checkbox" data-f="includeInternal" checked> Internal</label>
          <label class="cd-toggle"><input type="checkbox" data-f="includeSolo"> Solo blocks</label>
        </div>
        <div class="cd-frow cd-more"><div class="cd-chips" data-chips="cats" role="group" aria-label="Categories"></div></div>
        <div class="cd-frow cd-more" data-calrow hidden><div class="cd-chips" data-chips="cals" role="group" aria-label="Calendars"></div></div>
      </div>
      <div class="cd-kpis"></div>
      <div class="cd-tabs" role="tablist">${VIEWS.map(([id, label]) => `<button class="cd-tab" role="tab" data-view="${id}" aria-selected="false">${label}</button>`).join("")}</div>
      <div class="cd-view" role="tabpanel"></div>
      <div class="cd-scrim"></div>
      <aside class="cd-sheet" role="dialog" aria-modal="true" aria-label="Details"><header><b></b><button type="button" aria-label="Close">×</button></header><div class="body"></div></aside>`;

    const $ = s => el.querySelector(s);
    const tip = document.createElement("div");
    tip.className = "cd-tip";
    document.body.appendChild(tip);

    // actions: main ones are buttons; { menu: true } ones go in the ⋮ menu
    const actions = (options.actions || []).slice();
    if (options.standalone) {
      actions.push({ menu: true, label: "Download meetings.csv", hint: "The meetings table, for a spreadsheet",
        onClick: () => download("meetings.csv", toCSV(data.meetings || [], Object.keys((data.meetings || [])[0] || {})), "text/csv") });
    }
    const bar = $(".cd-actions");
    actions.filter(a => !a.menu).forEach(a => {
      const b = document.createElement("button");
      b.className = "cd-btn"; b.type = "button"; b.textContent = a.label; b.onclick = a.onClick;
      bar.appendChild(b);
    });
    const menuItems = actions.filter(a => a.menu);
    let closeMenu = () => {};
    if (menuItems.length) {
      const btn = document.createElement("button");
      btn.className = "cd-btn cd-menubtn"; btn.type = "button"; btn.textContent = "⋮";
      btn.setAttribute("aria-label", "More"); btn.setAttribute("aria-haspopup", "menu"); btn.setAttribute("aria-expanded", "false");
      const menu = document.createElement("div");
      menu.className = "cd-menu"; menu.setAttribute("role", "menu"); menu.hidden = true;
      menuItems.forEach(a => {
        const it = document.createElement("button");
        it.type = "button"; it.setAttribute("role", "menuitem");
        if (a.danger) it.className = "danger";
        it.innerHTML = `<b>${esc(a.label)}</b>${a.hint ? `<small>${esc(a.hint)}</small>` : ""}`;
        it.onclick = () => { closeMenu(); a.onClick(); };
        menu.appendChild(it);
      });
      const onDoc = e => { if (!menu.contains(e.target) && e.target !== btn) closeMenu(); };
      const onKey = e => { if (e.key === "Escape") { closeMenu(); btn.focus(); } };
      closeMenu = () => {
        menu.hidden = true; btn.setAttribute("aria-expanded", "false");
        document.removeEventListener("click", onDoc, true); document.removeEventListener("keydown", onKey);
      };
      btn.onclick = () => {
        if (!menu.hidden) return closeMenu();
        menu.hidden = false; btn.setAttribute("aria-expanded", "true");
        document.addEventListener("click", onDoc, true); document.addEventListener("keydown", onKey);
        const first = menu.querySelector("button"); if (first) first.focus();
      };
      const wrap = document.createElement("div");
      wrap.className = "cd-menuwrap";
      wrap.append(btn, menu);
      bar.appendChild(wrap);
    }

    // filters
    el.querySelectorAll("[data-f]").forEach(inp => {
      inp.addEventListener(inp.type === "search" ? "input" : "change", () => {
        const k = inp.dataset.f;
        state.filters[k] = inp.type === "checkbox" ? inp.checked : inp.value;
        refresh();
      });
    });
    $(".cd-morebtn").onclick = e => {
      const open = $(".cd-filters").classList.toggle("open");
      e.currentTarget.setAttribute("aria-expanded", String(open));
    };
    function chipRow(host, names, hidden, dot) {
      names.forEach(c => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "cd-chip"; b.setAttribute("aria-pressed", "true");
        b.innerHTML = (dot ? `<i style="background:${esc(colorFor(config, c))}"></i>` : "📅 ") + esc(c);
        b.onclick = () => {
          hidden.has(c) ? hidden.delete(c) : hidden.add(c);
          b.classList.toggle("off", hidden.has(c));
          b.setAttribute("aria-pressed", String(!hidden.has(c)));
          refresh();
        };
        host.appendChild(b);
      });
    }
    chipRow($('[data-chips="cats"]'), allCats, state.filters.hiddenCats, true);
    const allCals = calendarsOf(all);
    if (allCals.length) {
      $("[data-calrow]").hidden = false;
      chipRow($('[data-chips="cals"]'), allCals, state.filters.hiddenCals, false);
    }

    // tabs
    el.querySelectorAll(".cd-tab").forEach(t => t.onclick = () => { state.view = t.dataset.view; renderView(); });

    // detail sheet
    const closeSheet = () => el.classList.remove("sheet-open");
    $(".cd-sheet header button").onclick = closeSheet;
    $(".cd-scrim").onclick = closeSheet;
    const onKey = e => { if (e.key === "Escape") closeSheet(); };
    document.addEventListener("keydown", onKey);

    let filtered = [];
    function refresh() {
      filtered = applyFilters(all, state.filters, config, anchor);
      renderKpis();
      renderView();
    }

    function renderKpis() {
      const k = kpis(filtered, anchor);
      const cards = [
        ["Meetings", k.meetings, `${k.hours} h · ${k.external} external`],
        [`${orgLabel}s`, k.organizations, `${k.people} people`],
        ["New in 30 days", k.newOrgs.length, k.newOrgs.slice(0, 3).join(", ") || "—"],
        [`Most-met`, k.topOrg ? k.topOrg.org : "—", k.topOrg ? plural(k.topOrg.count, "meeting") : ""],
        ["Busiest week", k.busiestWeek ? fmtShort(k.busiestWeek.week) : "—", k.busiestWeek ? plural(k.busiestWeek.count, "external meeting") : ""],
        ["Period", state.filters.period === "all" ? "All time" : $('[data-f="period"]').selectedOptions[0].textContent, `${plural(filtered.length, "event")} shown`],
      ];
      $(".cd-kpis").innerHTML = cards.map(([k2, v, d]) => `<div class="cd-kpi"><div class="k">${esc(k2)}</div><div class="v" title="${esc(v)}">${esc(v)}</div><div class="d" title="${esc(d)}">${esc(d)}</div></div>`).join("");
    }

    function renderView() {
      el.querySelectorAll(".cd-tab").forEach(t => t.setAttribute("aria-selected", String(t.dataset.view === state.view)));
      const v = $(".cd-view");
      v.innerHTML = "";
      hideTip();
      if (!filtered.length && state.view !== "notes") {
        v.innerHTML = `<div class="cd-empty">No meetings match these filters.</div>`;
        return;
      }
      ({ overview, timeline, engagement, categories, organizations, people, notes })[state.view](v);
    }

    // ─── Shared UI bits ──────────────────────────────────────────
    function showTip(ev, html) {
      if (!hover) return;
      tip.innerHTML = html; tip.style.display = "block";
      const x = Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8);
      const y = Math.min(ev.clientY + 14, innerHeight - tip.offsetHeight - 8);
      tip.style.left = x + "px"; tip.style.top = y + "px";
    }
    function hideTip() { tip.style.display = "none"; }
    const meetingTip = m => `<b>${esc(m.organization)}</b>${m.prep ? " <i>(prep)</i>" : ""}<br>${esc(fmtDT(m.date))}<br>${esc(m.title)}` +
      (m.people.length ? `<br>👥 ${esc(m.people.join(", "))}` : "") +
      (m.estimated_purpose ? `<br><span style="color:#94a3b8">${esc(m.estimated_purpose)}</span>` : "");
    const catDot = c => `<span class="cd-cat"><i style="background:${esc(colorFor(config, c))}"></i>${esc(c)}</span>`;
    const tag = org => { const l = hl.get(String(org).toLowerCase()); return l ? `<span class="cd-tag">${esc(l)}</span>` : ""; };
    const width = v => {
      const cs = getComputedStyle(v);
      const inner = v.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      return Math.max(280, inner || 280);
    };
    const narrow = v => width(v) < 600;

    function openOrg(org) {
      hideTip();
      const ms = all.filter(m => m.organization === org);
      const real = ms.filter(m => !m.prep);
      const peopleSet = [...new Set(real.flatMap(m => m.people))];
      const r = research[org];
      let html = `<div>${plural(real.length, "meeting")} · ${plural(peopleSet.length, "person")} · ${catDot(dominant(real.map(m => m.category)))}</div>`;
      if (real.length) html += `<div class="cd-hint">${fmtDate(real[0].date)} → ${fmtDate(real[real.length - 1].date)}</div>`;
      if (r) {
        html += "<h3>Research</h3><table>" + Object.entries(r).filter(([k]) => k !== "name")
          .map(([k, val]) => `<tr><td>${esc(k.replace(/_/g, " "))}</td><td>${esc(val)}</td></tr>`).join("") + "</table>";
      }
      if (peopleSet.length) html += `<h3>People</h3><div>${esc(peopleSet.join(", "))}</div>`;
      html += "<h3>Meetings</h3>" + ms.slice().reverse().map(m => `
        <div class="mtg ${m.prep ? "prep" : ""}" style="border-left-color:${m.prep ? "#475569" : esc(colorFor(config, m.category))}">
          <div class="when">${esc(fmtDT(m.date))} · ${m.dur} min${m.meeting_mode ? " · " + esc(m.meeting_mode) : ""}${m.prep ? " · prep" : ""}${allCals.length && m.cals.length ? " · " + esc(m.cals.join(", ")) : ""}</div>
          <div>${esc(m.title)}</div>
          ${m.people.length ? `<div class="sub">${esc(m.people.join(", "))}</div>` : ""}
          ${m.estimated_purpose ? `<div class="sub">${esc(m.estimated_purpose)}</div>` : ""}
        </div>`).join("");
      $(".cd-sheet header b").innerHTML = esc(org) + tag(org);
      $(".cd-sheet .body").innerHTML = html;
      $(".cd-sheet .body").scrollTop = 0;
      el.classList.add("sheet-open");
    }

    function drawToday(g, x, h) {
      const now = new Date(), [a, b] = x.domain();
      if (now < a || now > b) return;
      const t = g.append("g").attr("class", "today");
      t.append("line").attr("x1", x(now)).attr("x2", x(now)).attr("y1", -6).attr("y2", h);
      t.append("text").attr("x", x(now) + 4).attr("y", -8).text("TODAY");
    }
    const tickFmt = d3 => d3.timeFormat("%b %d");

    function legendHtml(cats) {
      return `<div class="cd-legend">${cats.map(c => `<span><i style="background:${esc(colorFor(config, c))}"></i>${esc(c)}</span>`).join("")}</div>`;
    }

    // ─── Views ───────────────────────────────────────────────────
    function overview(v) {
      const real = filtered.filter(isReal);
      const counts = [...new Map(real.map(m => [m.category, 0]))].map(([c]) => [c, real.filter(m => m.category === c).length]).sort((a, b) => b[1] - a[1]);
      const orgs = orgSummaries(filtered).sort((a, b) => b.count - a.count);
      const sig = signals(orgSummaries(all.filter(m => !state.filters.hiddenCats.has(m.category))), anchor);
      v.innerHTML = `<div class="cd-grid2">
          <div><h2>Category mix</h2><div class="donut"></div>${legendHtml(counts.map(c => c[0]))}</div>
          <div><h2>Most-met ${esc(orgLabel.toLowerCase())}s</h2><div class="cd-bars top"></div></div>
        </div>
        <div class="cd-grid2" style="margin-top:6px">
          <div><h2>New in the last 30 days</h2><ul class="cd-list fresh"></ul></div>
          <div><h2>Meeting more often lately</h2><ul class="cd-list growing"></ul>
               <h2>Gone quiet (3+ meetings, none in 45 days)</h2><ul class="cd-list quiet"></ul></div>
        </div>`;
      // donut
      if (root.d3 && counts.length) {
        const d3 = root.d3, S = Math.min(260, width(v)), R = S / 2;
        const g = d3.select(v.querySelector(".donut")).append("svg").attr("width", S).attr("height", S).attr("role", "img")
          .attr("aria-label", "Category mix").append("g").attr("transform", `translate(${R},${R})`);
        g.selectAll("path").data(d3.pie().value(d => d[1]).sort(null)(counts)).join("path")
          .attr("d", d3.arc().innerRadius(R * 0.58).outerRadius(R - 4)).attr("fill", d => colorFor(config, d.data[0]))
          .attr("stroke", "#0b1120").attr("stroke-width", 2)
          .on("mousemove", (e, d) => showTip(e, `<b>${esc(d.data[0])}</b><br>${d.data[1]} (${Math.round((100 * d.data[1]) / real.length)}%)`))
          .on("mouseleave", hideTip);
        g.append("text").attr("text-anchor", "middle").attr("dy", "-0.1em").attr("font-size", 26).attr("font-weight", 700).text(real.length);
        g.append("text").attr("text-anchor", "middle").attr("dy", "1.4em").attr("fill", "#94a3b8").text("meetings");
      }
      const max = orgs.length ? orgs[0].count : 1;
      v.querySelector(".top").innerHTML = orgs.slice(0, 8).map(o => `<div class="row" data-org="${esc(o.org)}">
          <span class="name">${esc(o.org)}${tag(o.org)}</span><span class="cd-hint" style="margin:0">${plural(o.count, "meeting")}</span>
          <div class="bar" style="width:${(100 * o.count) / max}%;background:${esc(colorFor(config, o.category))}"></div></div>`).join("") || `<div class="cd-hint">None in this view.</div>`;
      const li = (xs, f) => xs.length ? xs.slice(0, 8).map(o => `<li data-org="${esc(o.org)}"><span>${esc(o.org)}${tag(o.org)}</span><span>${f(o)}</span></li>`).join("") : `<li style="cursor:default"><span class="cd-hint" style="margin:0">None</span></li>`;
      v.querySelector(".fresh").innerHTML = li(sig.fresh, o => `first met ${fmtShort(o.first)}`);
      v.querySelector(".growing").innerHTML = li(sig.growing, o => `last ${fmtShort(o.last)}`);
      v.querySelector(".quiet").innerHTML = li(sig.quiet, o => `last ${fmtShort(o.last)}`);
      v.querySelectorAll("[data-org]").forEach(n => n.onclick = () => openOrg(n.dataset.org));
    }

    function timeline(v) {
      v.innerHTML = `<div class="cd-frow" style="margin-bottom:8px">
          <label class="cd-toggle">Min meetings <input type="range" min="1" max="10" value="${state.minMeetings}" data-min> <b>${state.minMeetings}</b></label>
        </div>
        <p class="cd-hint">One row per ${esc(orgLabel.toLowerCase())}. Dot size = length, colour = category, dashed grey = prep block, gold = highlighted. Tap for details.</p>
        <div class="chart"></div>`;
      v.querySelector("[data-min]").oninput = e => { state.minMeetings = +e.target.value; renderView(); };
      const rows = orgSummaries(filtered).filter(o => o.count >= state.minMeetings).sort((a, b) => a.first - b.first);
      const host = v.querySelector(".chart");
      if (!rows.length) { host.innerHTML = `<div class="cd-empty">No ${esc(orgLabel.toLowerCase())} has ${state.minMeetings}+ meetings here.</div>`; return; }
      if (!root.d3) return;
      const d3 = root.d3, W = width(v), small = narrow(v);
      const m = { t: 22, r: 12, b: 28, l: small ? 104 : 200 }, rowH = small ? 30 : 26, H = rows.length * rowH;
      const dates = filtered.map(x => x.date);
      const x = d3.scaleTime().domain([d3.timeDay.offset(d3.min(dates), -3), d3.timeDay.offset(d3.max(dates), 3)]).range([0, W - m.l - m.r]);
      const r = d3.scaleSqrt().domain([15, 240]).range([3.5, small ? 8 : 10]).clamp(true);
      const svg = d3.select(host).append("svg").attr("width", W).attr("height", H + m.t + m.b);
      const g = svg.append("g").attr("transform", `translate(${m.l},${m.t})`);
      g.append("g").attr("class", "grid").call(d3.axisBottom(x).ticks(W / 110).tickSize(H).tickFormat(""));
      g.append("g").attr("class", "axis").attr("transform", `translate(0,${H})`).call(d3.axisBottom(x).ticks(W / 110).tickFormat(tickFmt(d3)));
      drawToday(g, x, H);
      const maxChars = Math.floor((m.l - 12) / 6.4);
      const row = g.selectAll(".row").data(rows).join("g").attr("transform", (d, i) => `translate(0,${i * rowH + rowH / 2})`);
      row.append("rect").attr("x", -m.l).attr("y", -rowH / 2).attr("width", W).attr("height", rowH).attr("fill", "transparent")
        .style("cursor", "pointer").on("click", (e, d) => openOrg(d.org));
      row.append("line").attr("x1", d => x(d.first)).attr("x2", d => x(d.last)).attr("stroke", "#334155");
      row.append("text").attr("class", "row-label").attr("x", -8).attr("dy", "0.35em").attr("text-anchor", "end")
        .attr("fill", d => (d.highlighted ? "#fbbf24" : null))
        .text(d => { const s = `${d.org} (${d.count})`; return s.length > maxChars ? d.org.slice(0, Math.max(3, maxChars - 5)) + `… (${d.count})` : s; })
        .on("click", (e, d) => openOrg(d.org));
      row.selectAll("circle").data(d => d.meetings.map(mm => ({ ...mm, hl: d.highlighted }))).join("circle")
        .attr("cx", d => x(d.date)).attr("r", d => (d.prep ? 4 : r(d.dur)))
        .attr("fill", d => (d.prep ? "#475569" : colorFor(config, d.category))).attr("fill-opacity", d => (d.prep ? 0.6 : 0.9))
        .attr("stroke", d => (d.prep ? "#94a3b8" : d.hl ? "#fbbf24" : "#0b1120")).attr("stroke-width", d => (d.hl && !d.prep ? 2 : 1))
        .attr("stroke-dasharray", d => (d.prep ? "2 2" : null)).style("cursor", "pointer")
        .on("mousemove", (e, d) => showTip(e, meetingTip(d))).on("mouseleave", hideTip)
        .on("click", (e, d) => openOrg(d.organization));
    }

    function engagement(v) {
      v.innerHTML = `<div class="cd-frow" style="margin-bottom:8px">
          <label class="cd-toggle">Sort <select data-sort><option value="first">first meeting</option><option value="last">most recent</option><option value="count">most meetings</option></select></label>
        </div>
        <p class="cd-hint">First → last meeting for each ${esc(orgLabel.toLowerCase())} met at least twice. ● first · ◉ follow-up · ⬤ more people joined · ★ in person.</p>
        <div class="chart"></div>`;
      const sel = v.querySelector("[data-sort]");
      sel.value = state.engageSort;
      sel.onchange = () => { state.engageSort = sel.value; renderView(); };
      const s = state.engageSort;
      const rows = orgSummaries(filtered).filter(o => o.count >= 2)
        .sort((a, b) => (s === "first" ? a.first - b.first : s === "last" ? b.last - a.last : b.count - a.count));
      const host = v.querySelector(".chart");
      if (!rows.length) { host.innerHTML = `<div class="cd-empty">No ${esc(orgLabel.toLowerCase())} has two or more meetings here.</div>`; return; }
      if (!root.d3) return;
      const d3 = root.d3, W = width(v), small = narrow(v);
      const m = { t: 22, r: 12, b: 28, l: small ? 104 : 200 }, rowH = small ? 30 : 24, H = rows.length * rowH;
      const x = d3.scaleTime().domain([d3.timeDay.offset(d3.min(rows, r => r.first), -3), d3.timeDay.offset(d3.max(rows, r => r.last), 3)]).range([0, W - m.l - m.r]);
      const g = d3.select(host).append("svg").attr("width", W).attr("height", H + m.t + m.b).append("g").attr("transform", `translate(${m.l},${m.t})`);
      g.append("g").attr("class", "grid").call(d3.axisBottom(x).ticks(W / 110).tickSize(H).tickFormat(""));
      g.append("g").attr("class", "axis").attr("transform", `translate(0,${H})`).call(d3.axisBottom(x).ticks(W / 110).tickFormat(tickFmt(d3)));
      drawToday(g, x, H);
      const maxChars = Math.floor((m.l - 12) / 6.4);
      const row = g.selectAll(".row").data(rows).join("g").attr("transform", (d, i) => `translate(0,${i * rowH})`)
        .style("cursor", "pointer").on("click", (e, d) => openOrg(d.org));
      row.append("text").attr("class", "row-label").attr("x", -8).attr("y", rowH / 2).attr("dy", "0.35em").attr("text-anchor", "end")
        .attr("fill", d => (d.highlighted ? "#fbbf24" : null)).text(d => (d.org.length > maxChars ? d.org.slice(0, maxChars - 1) + "…" : d.org));
      row.append("rect").attr("x", d => x(d.first)).attr("y", 5).attr("height", rowH - 10).attr("rx", 4)
        .attr("width", d => Math.max(4, x(d.last) - x(d.first)))
        .attr("fill", d => colorFor(config, d.category)).attr("fill-opacity", 0.35)
        .attr("stroke", d => (d.highlighted ? "#fbbf24" : colorFor(config, d.category))).attr("stroke-width", d => (d.highlighted ? 2 : 1))
        .on("mousemove", (e, d) => showTip(e, `<b>${esc(d.org)}</b><br>${plural(d.count, "meeting")} · ${esc(d.category)}<br>${fmtDate(d.first)} → ${fmtDate(d.last)}`))
        .on("mouseleave", hideTip);
      const sizes = { first: 3.5, follow: 5, grow: 7.5 };
      const marks = row.selectAll(".mk").data(d => {
        let maxP = 0;
        return d.real.map((mm, i) => {
          let type = i === 0 ? "first" : "follow";
          if (i > 0 && mm.people.length > maxP) type = "grow";
          if (mm.meeting_mode === "in-person") type = "person";
          maxP = Math.max(maxP, mm.people.length);
          return { ...mm, type };
        });
      }).join("g").attr("class", "mk").attr("transform", d => `translate(${x(d.date)},${rowH / 2})`)
        .on("mousemove", (e, d) => showTip(e, meetingTip(d))).on("mouseleave", hideTip);
      marks.filter(d => d.type !== "person").append("circle").attr("r", d => sizes[d.type]).attr("fill", "#e2e8f0").attr("stroke", "#0b1120");
      marks.filter(d => d.type === "person").append("path").attr("d", d3.symbol(d3.symbolStar, 90)).attr("fill", "#fbbf24").attr("stroke", "#0b1120");
    }

    function categories(v) {
      v.innerHTML = `<div class="cd-frow" style="margin-bottom:8px">
          <div class="cd-seg" role="group" aria-label="Scale"><button type="button" data-mode="count">Meetings per week</button><button type="button" data-mode="share">Share</button></div>
        </div><div class="legendhost"></div><div class="chart"></div>`;
      v.querySelectorAll("[data-mode]").forEach(b => {
        b.setAttribute("aria-pressed", String(b.dataset.mode === state.catMode));
        b.onclick = () => { state.catMode = b.dataset.mode; renderView(); };
      });
      const real = filtered.filter(isReal);
      const cats = [...new Map(real.map(m => [m.category, 1])).keys()];
      v.querySelector(".legendhost").innerHTML = legendHtml(cats);
      const weeks = weeklyCounts(real);
      if (!root.d3 || !weeks.length) return;
      const d3 = root.d3, W = width(v), H = narrow(v) ? 240 : 340, m = { t: 12, r: 12, b: 28, l: 36 };
      const rows = weeks.map(w => Object.assign({ week: w.week }, ...cats.map(c => ({ [c]: w.counts[c] || 0 }))));
      let stack = d3.stack().keys(cats);
      if (state.catMode === "share") stack = stack.offset(d3.stackOffsetExpand);
      const series = stack(rows);
      const x = d3.scaleTime().domain(d3.extent(weeks, w => w.week)).range([0, W - m.l - m.r]);
      const ymax = state.catMode === "share" ? 1 : d3.max(series.length ? series[series.length - 1] : [[0, 1]], d => d[1]) || 1;
      const y = d3.scaleLinear().domain([0, ymax]).nice().range([H, 0]);
      const svg = d3.select(v.querySelector(".chart")).append("svg").attr("width", W).attr("height", H + m.t + m.b);
      const g = svg.append("g").attr("transform", `translate(${m.l},${m.t})`);
      g.append("g").attr("class", "grid").call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat(""));
      g.append("g").attr("class", "axis").attr("transform", `translate(0,${H})`).call(d3.axisBottom(x).ticks(W / 110).tickFormat(tickFmt(d3)));
      g.append("g").attr("class", "axis").call(d3.axisLeft(y).ticks(5, state.catMode === "share" ? "%" : "d"));
      const area = d3.area().x(d => x(d.data.week)).y0(d => (isNaN(d[0]) ? H : y(d[0]))).y1(d => (isNaN(d[1]) ? H : y(d[1]))).curve(d3.curveMonotoneX);
      g.selectAll("path.s").data(series).join("path").attr("class", "s").attr("d", area).attr("fill", d => colorFor(config, d.key)).attr("fill-opacity", 0.85);
      drawToday(g, x, H);
      const guide = g.append("line").attr("stroke", "#94a3b8").attr("y1", 0).attr("y2", H).style("display", "none");
      svg.on("mousemove", e => {
        const [px] = d3.pointer(e, g.node());
        const w = weekStart(x.invert(px));
        const r = rows.find(d => +d.week === +w);
        if (!r) return hideTip();
        guide.style("display", null).attr("x1", x(w)).attr("x2", x(w));
        const total = cats.reduce((s, c) => s + r[c], 0);
        showTip(e, `<b>Week of ${fmtDate(w)}</b> — ${plural(total, "meeting")}<br>` + cats.filter(c => r[c]).map(c => `<span style="color:${esc(colorFor(config, c))}">■</span> ${esc(c)}: ${r[c]}`).join("<br>"));
      }).on("mouseleave", () => { hideTip(); guide.style("display", "none"); });
    }

    function organizations(v) {
      const orgs = orgSummaries(filtered);
      const s = state.orgSort;
      const sorted = orgs.sort((a, b) => s === "count" ? b.count - a.count : s === "last" ? b.last - a.last : s === "first" ? a.first - b.first : a.org.localeCompare(b.org));
      const head = [["org", orgLabel], ["count", "Meetings"], ["people", "People"], ["last", "Last met"]];
      v.innerHTML = `<p class="cd-hint">${plural(orgs.length, orgLabel.toLowerCase())}. Tap a row for details; tap a heading to sort.</p>
        <div class="cd-scroll"><table class="cd-table"><thead><tr>${head.map(([k, l]) => `<th data-sort="${k}" class="${k === "org" ? "" : "num"}">${esc(l)}${s === k ? " ▾" : ""}</th>`).join("")}<th class="cd-hide-m">Category</th><th class="cd-hide-m">First met</th></tr></thead>
        <tbody>${sorted.map(o => `<tr class="click" data-org="${esc(o.org)}"><td>${esc(o.org)}${tag(o.org)}<div class="cd-hint" style="margin:2px 0 0">${narrow(v) ? catDot(o.category) : ""}</div></td>
          <td class="num">${o.count}</td><td class="num">${o.people}</td><td class="num">${fmtShort(o.last)}</td>
          <td class="cd-hide-m">${catDot(o.category)}</td><td class="cd-hide-m">${fmtDate(o.first)}</td></tr>`).join("")}</tbody></table></div>`;
      v.querySelectorAll("th[data-sort]").forEach(th => th.onclick = () => { state.orgSort = th.dataset.sort; renderView(); });
      v.querySelectorAll("tr[data-org]").forEach(tr => tr.onclick = () => openOrg(tr.dataset.org));
    }

    function people(v) {
      const ps = peopleSummaries(filtered.filter(isOrgMeeting));
      v.innerHTML = `<p class="cd-hint">${plural(ps.length, "person")} met in this view.</p>
        <div class="cd-scroll"><table class="cd-table"><thead><tr><th>Name</th><th>${esc(orgLabel)}</th><th class="num">Meetings</th><th class="num">Last met</th></tr></thead>
        <tbody>${ps.map(p => `<tr class="click" data-org="${esc(p.org)}"><td>${esc(p.name)}</td><td>${esc(p.org)}${tag(p.org)}</td><td class="num">${p.count}</td><td class="num">${fmtShort(p.last)}</td></tr>`).join("")}</tbody></table></div>`;
      v.querySelectorAll("tr[data-org]").forEach(tr => tr.onclick = () => openOrg(tr.dataset.org));
    }

    function notes(v) {
      v.innerHTML = `<div class="cd-notes">${renderMarkdown(data.notes || "No notes.")}</div>`;
    }

    function download(name, text, type) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: type || "text/plain" }));
      a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    // re-render charts when the width changes (rotation, resize)
    let lastW = 0, timer = null;
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const w = $(".cd-view").clientWidth;
      if (Math.abs(w - lastW) < 8) return;
      lastW = w;
      clearTimeout(timer);
      timer = setTimeout(() => { if (["overview", "timeline", "engagement", "categories"].includes(state.view)) renderView(); }, 120);
    }) : null;
    if (ro) ro.observe($(".cd-view"));

    refresh();
    return {
      openOrg,
      setView(id) { state.view = id; renderView(); },
      destroy() { closeMenu(); clearTimeout(timer); if (ro) ro.disconnect(); document.removeEventListener("keydown", onKey); tip.remove(); el.innerHTML = ""; el.classList.remove("cd", "sheet-open"); },
    };
  }

  root.CalendarDashboard = { mount, _internals: internals };
})(typeof window !== "undefined" ? window : globalThis);
