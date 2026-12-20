// Single-file dashboard export: one HTML file with d3, the dashboard code and the data
// inlined. It opens offline, from disk, on any device, and can be sent to someone as is.

/** JSON that is safe to place inside a <script> element. */
export function scriptSafeJSON(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Make arbitrary JS source safe to inline in a <script> element. */
const inlineScript = src => String(src).replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * sources: { d3: string, dashboardJs: string, dashboardCss: string }  (the files in web/)
 * data:    dashboardData(result)
 */
export function buildDashboardHtml(sources, data, title = "Calendar dashboard") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>${esc(title)}</title>
<style>${String(sources.dashboardCss).replace(/<\/style/gi, "<\\/style")}
html,body{margin:0;background:var(--bg,#0b1120)}</style>
</head>
<body>
<div id="dashboard"></div>
<script>${inlineScript(sources.d3)}</script>
<script>${inlineScript(sources.dashboardJs)}</script>
<script>CalendarDashboard.mount(document.getElementById("dashboard"), ${scriptSafeJSON(data)}, { standalone: true });</script>
</body>
</html>
`;
}
