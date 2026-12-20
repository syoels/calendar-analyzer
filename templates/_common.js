// ─── Shared helpers for all visualizations ───────────────────────
async function loadCSV() {
  try {
    const r = await fetch('../../meetings.csv', { cache: 'no-store' });
    if (r.ok) {
      const t = await r.text();
      if (t.startsWith('timestamp')) return t;
    }
  } catch (e) { /* opened from disk: use the embedded copy */ }
  return FALLBACK_CSV;
}

const NON_ORGS = new Set(['Unknown', 'Individual', '']);
const ORG_LABEL = (CONFIG.labels && CONFIG.labels.organization) || 'Organization';
const HIGHLIGHT = new Map((CONFIG.highlighted || []).map(h => [h.name.toLowerCase(), h.label || 'Highlighted']));

function parseTs(ts) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(ts || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
}

function parseMeetings(text) {
  return d3.csvParse(text).map(r => ({
    ...r,
    date: parseTs(r.timestamp),
    dur: +r.duration_minutes || 30,
    people: (r.persona || '').split(';').map(s => s.trim()).filter(Boolean),
    prep: r.is_prep_block === 'true',
    internal: r.is_internal === 'true',
    highlighted: r.is_highlighted === 'true' || HIGHLIGHT.has((r.organization || '').toLowerCase()),
  })).filter(r => r.date).sort((a, b) => a.date - b.date);
}

const isOrgMeeting = m => !m.internal && !NON_ORGS.has(m.organization) && m.category !== 'Solo';
const isRealMeeting = m => !m.prep && m.category !== 'Solo';

const _fallbackColors = d3.schemeTableau10;
function catColor(c) {
  const cc = CONFIG.categoryColors || {};
  if (cc[c]) return cc[c];
  let h = 0; for (const ch of String(c)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return _fallbackColors[h % _fallbackColors.length];
}

const hasFocus = () => ((CONFIG.focus && (CONFIG.focus.organizations || []).length) ||
                        (CONFIG.focus && (CONFIG.focus.categories || []).length)) > 0;
function inFocus(org, cat) {
  const f = CONFIG.focus || {};
  return (f.organizations || []).some(o => o.toLowerCase() === org.toLowerCase()) ||
         (f.categories || []).includes(cat);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const fmtDate = d3.timeFormat('%b %d, %Y');
const fmtDT = d3.timeFormat('%a %b %d, %Y · %H:%M');

function dominant(arr) {
  const c = d3.rollup(arr, v => v.length, d => d);
  return Array.from(c).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

// ─── Tooltip ─────────────────────────────────────────────────────
const tip = document.createElement('div'); tip.id = 'tip'; document.body.appendChild(tip);
function showTip(ev, html) {
  tip.innerHTML = html; tip.style.display = 'block';
  const x = Math.min(ev.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.min(ev.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
}
function hideTip() { tip.style.display = 'none'; }

function meetingTip(m) {
  return `<b>${esc(m.organization)}</b>${m.prep ? ' <i>(prep)</i>' : ''}<br>${esc(fmtDT(m.date))}<br>` +
    `${esc(m.title)}${m.people.length ? '<br>👥 ' + esc(m.people.join(', ')) : ''}` +
    `${m.estimated_purpose ? '<br><span style="color:#94a3b8">' + esc(m.estimated_purpose) + '</span>' : ''}`;
}

// ─── Draggable info panel ────────────────────────────────────────
const panel = document.createElement('div'); panel.id = 'panel';
panel.innerHTML = '<div class="bar"><span id="ptitle"></span><button title="Close">×</button></div><div class="body" id="pbody"></div>';
document.body.appendChild(panel);
panel.querySelector('button').onclick = () => panel.style.display = 'none';
(function drag() {
  const bar = panel.querySelector('.bar'); let sx, sy, ox, oy;
  bar.addEventListener('mousedown', e => {
    if (e.target.tagName === 'BUTTON') return;
    const r = panel.getBoundingClientRect(); sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
    const mv = ev => { panel.style.left = (ox + ev.clientX - sx) + 'px'; panel.style.top = (oy + ev.clientY - sy) + 'px'; panel.style.right = 'auto'; };
    const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
  });
})();

function showOrgPanel(org, all) {
  const ms = all.filter(m => m.organization === org);
  const real = ms.filter(m => !m.prep);
  const people = [...new Set(real.flatMap(m => m.people))];
  const hl = HIGHLIGHT.get(org.toLowerCase()) || (ms.some(m => m.highlighted) ? 'Highlighted' : '');
  const research = orgResearch[org];
  let html = `<div>${real.length} meetings · ${people.length} people · ${esc(dominant(real.map(m => m.category)))}</div>`;
  if (real.length) html += `<div class="sub">${fmtDate(real[0].date)} → ${fmtDate(real[real.length - 1].date)}</div>`;
  if (research) {
    html += '<h3>Research</h3><table>' + Object.entries(research).filter(([k]) => k !== 'name')
      .map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${esc(v)}</td></tr>`).join('') + '</table>';
  }
  if (people.length) html += `<h3>People</h3><div>${esc(people.join(', '))}</div>`;
  html += '<h3>Meetings</h3>' + ms.slice().reverse().map(m => `
    <div class="mtg ${m.prep ? 'prep' : ''}" style="border-left-color:${m.prep ? '#475569' : catColor(m.category)}">
      <div class="when">${esc(fmtDT(m.date))} · ${m.dur} min${m.meeting_mode ? ' · ' + esc(m.meeting_mode) : ''}${m.prep ? ' · prep' : ''}</div>
      <div>${esc(m.title)}</div>
      ${m.people.length ? `<div class="sub">${esc(m.people.join(', '))}</div>` : ''}
      ${m.estimated_purpose ? `<div class="sub">${esc(m.estimated_purpose)}</div>` : ''}
    </div>`).join('');
  document.getElementById('ptitle').innerHTML = esc(org) + (hl ? `<span class="tag">${esc(hl)}</span>` : '');
  document.getElementById('pbody').innerHTML = html;
  panel.style.display = 'block';
}

function drawToday(g, x, height) {
  const now = new Date(); const [a, b] = x.domain();
  if (now < a || now > b) return;
  const t = g.append('g').attr('class', 'today');
  t.append('line').attr('x1', x(now)).attr('x2', x(now)).attr('y1', -6).attr('y2', height);
  t.append('text').attr('x', x(now) + 4).attr('y', -8).text('TODAY');
}

function legend(el, cats, onToggle) {
  const hidden = new Set();
  el.innerHTML = '';
  cats.forEach(c => {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${catColor(c)}"></i>${esc(c)}`;
    if (onToggle) {
      s.style.cursor = 'pointer';
      s.onclick = () => { hidden.has(c) ? hidden.delete(c) : hidden.add(c); s.classList.toggle('off'); onToggle(hidden); };
    }
    el.appendChild(s);
  });
}

function chartWidth() { return Math.max(640, document.getElementById('chart').clientWidth - 48); }
