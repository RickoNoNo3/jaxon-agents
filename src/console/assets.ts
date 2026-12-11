import { CONVERSATION_HISTORY_JS } from "./conversation-history.ts";
import { THINKING_JS } from "./thinking-client.ts";
import { ACTIVITY_JS } from "./activity-client.ts";

export const JAXON_LOGO_URL = "/assets/jaxon-logo.svg";

export const STYLE_CSS = String.raw`
:root{color-scheme:dark;--bg:#0d1117;--panel:#151b23;--panel2:#1c2430;--text:#e6edf3;--muted:#9aa7b5;--line:#303a46;--accent:#6ca8ff;--green:#4ec98b;--red:#ff7b72;--yellow:#e3b341;font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}.topbar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:2rem;padding:.8rem max(1rem,calc((100vw - 1440px)/2));background:#0d1117ee;border-bottom:1px solid var(--line);backdrop-filter:blur(10px)}.brand{font-weight:750;color:var(--text);white-space:nowrap}.topbar nav{display:flex;gap:1.2rem;flex-wrap:wrap}main{max-width:1440px;margin:0 auto;padding:1.5rem}main.login{max-width:720px;padding-top:12vh}footer{max-width:1440px;margin:2rem auto;padding:1rem;color:var(--muted);border-top:1px solid var(--line)}h1{font-size:1.8rem;line-height:1.2;margin:.2rem 0}h2{font-size:1.2rem;margin:.2rem 0 1rem}h3{font-size:1rem;margin:.3rem 0}p{margin:.5rem 0}.page-heading,.section-heading{display:flex;justify-content:space-between;align-items:center;gap:1rem}.page-heading{margin-bottom:1.2rem}.page-heading p,.muted,small{color:var(--muted)}section{margin:1.5rem 0}.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:1.1rem;margin:1rem 0}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1rem}.cards.three{grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}.cards.two{grid-template-columns:repeat(auto-fit,minmax(360px,1fr))}.banner{padding:1rem;border:1px solid var(--yellow);border-radius:8px;background:#e3b34112}.banner.error,.error{border-color:var(--red)}.warning{color:#f0d79a}.badge{display:inline-block;padding:.18rem .5rem;border-radius:999px;background:#303a46;color:var(--text);font-size:.78rem;font-weight:650;white-space:nowrap}.badge.ready,.badge.active,.badge.succeeded,.badge.fulfilled,.badge.completed{background:#174d35;color:#8ff0bc}.badge.open,.badge.running,.badge.starting,.badge.testing,.badge.waiting_input{background:#204779;color:#acd0ff}.badge.expired,.badge.failed,.badge.test_failed,.badge.degraded,.badge.cancelled{background:#5b2528;color:#ffb3ad}.badge.idle,.badge.dismissed,.badge.dormant{background:#3c3420;color:#eed493}dl.details{display:grid;grid-template-columns:minmax(110px,max-content) 1fr;gap:.4rem 1rem}dl.details dt{color:var(--muted)}dl.details dd{margin:0;min-width:0;overflow-wrap:anywhere}code,pre,textarea,input,select{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}code{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#0b1016;border:1px solid var(--line);padding:.75rem;border-radius:6px;max-height:36rem;overflow:auto}form{margin:.65rem 0}label{display:block;margin:.6rem 0;color:var(--muted)}input,textarea,select{display:block;width:100%;margin-top:.25rem;background:#0b1016;border:1px solid #3a4654;border-radius:6px;color:var(--text);padding:.55rem .65rem}input[type=checkbox]{display:inline-block;width:auto;margin-right:.4rem}input[readonly]{opacity:.75}textarea{resize:vertical;min-height:5rem}button{border:1px solid #3478c9;background:#2764aa;color:white;border-radius:6px;padding:.5rem .8rem;cursor:pointer;font-weight:600}button:hover{filter:brightness(1.15)}button:disabled{opacity:.55;cursor:wait}button.secondary{background:#252f3b;border-color:#4a5868}button.danger{background:#702e32;border-color:#a7464b}.actions{display:flex;gap:.45rem;align-items:flex-start;flex-wrap:wrap}.actions form{margin:.2rem 0}.inline-form{display:flex;align-items:end;gap:.6rem;flex-wrap:wrap}.inline-form label{margin:0}.grid-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:.2rem 1rem}.grid-form button{align-self:end;justify-self:start}.filters{display:flex;align-items:end;gap:.8rem;flex-wrap:wrap;background:var(--panel);padding:.8rem;border-radius:8px}.filters label{min-width:160px;margin:0}.table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:8px}table{width:100%;border-collapse:collapse;background:var(--panel)}th,td{text-align:left;vertical-align:top;padding:.65rem;border-bottom:1px solid var(--line)}th{color:var(--muted);font-size:.82rem;background:var(--panel2)}tr:last-child td{border-bottom:0}.empty{color:var(--muted);font-style:italic}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:1rem}.stats div{background:var(--panel);border:1px solid var(--line);padding:1rem;border-radius:8px}.stats strong,.stats span{display:block}.stats strong{font-size:1.7rem}.stats span{color:var(--muted)}.danger-zone{border-color:#643237}.toast{position:fixed;right:1rem;bottom:1rem;z-index:10;max-width:480px;background:#243143;border:1px solid var(--accent);border-radius:8px;padding:.8rem 1rem;box-shadow:0 8px 30px #0008;white-space:pre-wrap}.toast.error{background:#482429;border-color:var(--red)}details{margin:.5rem 0}summary{cursor:pointer}summary h2{display:inline}.file pre{font-size:.82rem}.message{max-width:1100px;margin:1rem 0;padding:1rem;background:var(--panel);border:1px solid var(--line);border-radius:9px}.message.user{border-left:3px solid var(--accent)}.message.assistant{border-left:3px solid var(--green)}.message>header{display:flex;justify-content:space-between;gap:1rem}.message-text{background:transparent;border:0;padding:.2rem;max-height:none}.message img{display:block;max-width:min(100%,900px);max-height:700px;border-radius:6px}.message figcaption{color:var(--muted);font-size:.8rem}.terminal{background:#05080b;color:#b8f3cc;min-height:8rem;max-height:34rem;white-space:pre-wrap}.usage-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1rem}.flow-events{padding-left:1.5rem}.flow-events li{margin:.8rem 0;padding-left:.3rem}.flow-events time{display:block;color:var(--muted);font-size:.8rem}.device-code{font-size:1.5rem;color:#ffe29a}.auth-link{font-size:1.1rem;font-weight:700}.secret-input{-webkit-text-security:disc}.flow-prompt{border-top:1px solid var(--line);padding-top:.7rem}@media(max-width:700px){main{padding:1rem}.topbar{align-items:flex-start;gap:.6rem;flex-direction:column}.topbar nav{gap:.8rem}.cards.two,.cards.three{grid-template-columns:1fr}dl.details{grid-template-columns:1fr}dl.details dd{margin-bottom:.5rem}.page-heading{align-items:flex-start}.table-wrap{font-size:.85rem}}

:root {
  --bg: #10161d; --panel: #18212b; --panel2: #202c38; --line: #303e4b;
  --text: #ecf2f5; --muted: #a3b3c2; --accent: #99dccc; --conn-accent: var(--accent);
  --conn-edge: var(--line); --rail-width: 13rem; --control-height: max(44px, 2.75rem);
  font-family: Inter, "Segoe UI", system-ui, sans-serif;
}
body { min-height: 100vh; }
.skip-link { position: fixed; top: -8rem; left: 1rem; z-index: 12; padding: .7rem; background: var(--panel); }
.skip-link:focus { top: .5rem; }
.rail {
  position: fixed; inset: 0 auto 0 0; width: var(--rail-width); z-index: 5;
  background: #121b24; border-right: 1px solid var(--line); padding: 1.8rem 1rem; overflow-y: auto;
}
.rail .brand { display: flex; align-items: center; gap: .65rem; padding: 0 .45rem; letter-spacing: -.025em; }
.brand-mark { display:block; flex:none; inline-size:32px; block-size:32px; }
.ui-icon { display:inline-block; flex:none; vertical-align:middle; }
.rail nav { display: grid; gap: .3rem; margin-top: 2.65rem; }
.rail nav a { border-radius: 7px; padding: .64rem .9rem; font-size: .94rem; font-weight: 550; color: var(--muted); }
.rail nav a:hover { background: #202c37; color: var(--text); text-decoration: none; }
.rail nav a[aria-current] { background: #233b3a; color: #baf0dd; box-shadow: inset 3px 0 #81ccaf; }
main { margin: 0 0 0 var(--rail-width); max-width: 94rem; padding: clamp(1.4rem, 4vw, 4rem); min-width: 0; }
.back { display: inline-block; margin-bottom: 1.3rem; font-weight: 550; }
.page-heading, .conn-heading { margin: 0 0 1.75rem; }
.page-heading h1, .conn-heading h1 { font-size: clamp(2rem, 3.2vw, 2.9rem); line-height: 1.1; font-weight: 640; letter-spacing: -.05em; overflow-wrap: anywhere; }
.page-heading p { max-width: 68ch; }
.title-row, .session-bar { display: flex; align-items: center; gap: .8rem; flex-wrap: wrap; }
.page-heading .actions { align-items: center; }
.primary-link, .quiet-link { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: .52rem .95rem; border-radius: 8px; font-weight: 620; white-space: nowrap; }
.primary-link, button:not(.danger):not(.secondary) { color: #102720; background: var(--accent); border: 1px solid transparent; }
.quiet-link, button.secondary { border: 1px solid #405261; color: var(--text); background: #1d2833; }
.primary-link:hover, .quiet-link:hover { text-decoration: none; filter: brightness(1.08); }
button { min-height: 36px; border-radius: 7px; font: inherit; font-weight: 600; font-size: .9rem; }
:where(a,summary,button,input,select,textarea):focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.view-nav { display: flex; gap: 1.35rem; border-bottom: 1px solid var(--line); overflow-x: auto; margin: 0 0 1.7rem; }
.view-nav a { color: var(--muted); padding: .75rem .12rem; white-space: nowrap; font-weight: 550; border-bottom: 2px solid transparent; }
.view-nav a:hover { color: var(--text); text-decoration: none; }
.view-nav a[aria-current] { color: var(--accent); border-color: var(--accent); }
.card, .drawer { border-radius: 12px; background: var(--panel); border: 1px solid var(--line); padding: clamp(1.05rem, 2vw, 1.6rem); margin: 1rem 0; }
.drawer { padding-block: .95rem; }
.drawer > summary, .form-advanced > summary { color: var(--text); font-weight: 560; cursor: pointer; }
.drawer[open] > summary { margin-bottom: .85rem; }
.drawer .card { background: transparent; padding: .8rem 0 0; margin: 0; border: 0; }
.drawer .card > h2 { margin-bottom: .6rem; }
.destructive > summary { color: #ecaaa7; }
.resource-content, .editor, #flow-root { max-width: 64rem; }
.resource-content form:not(.inline-form):not(.grid-form), #flow-root .flow-prompt, #compose form { max-width: 44rem; }
.grid-form { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: .3rem 1rem; align-items: start; }
.grid-form :is(.form-advanced, label:has(textarea)) { grid-column: 1/-1; }
.grid-form > button { grid-column: 1/-1; justify-self: start; }
.form-advanced { padding: .75rem 0; margin: .45rem 0; border-block: 1px solid var(--line); }
.card label, .filters label { color: #c8d5df; font-size: .92rem; }
input, select, textarea { font-family: inherit; font-size: 1rem; padding: .6rem .75rem; border-radius: 7px; }
:is(select, input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"], [type="submit"], [type="button"], [type="reset"], [type="image"])) {
  block-size: var(--control-height);
  min-inline-size: 0;
}
:is(select, input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"], [type="submit"], [type="button"], [type="reset"], [type="image"])), .conn-panel textarea {
  margin-top: .4rem; border-radius: 8px; border-color: #455260; padding: .67rem .8rem;
  background: #0f161e; color: #eff5f7; line-height: 1.4; font-weight: 400;
}
select { appearance: auto; cursor: pointer; padding-inline-end: 1.75rem; }
select:disabled { cursor: default; }
.coordination-form > label > :is(input,select) { height: 2.45rem; }
:is(.grid-form, .model-fields) > label:has(> :is(input:not([type="checkbox"], [type="radio"], [type="file"]), select)) { align-self: end; min-width: 0; }
.inline-form > button { min-block-size: var(--control-height); }
textarea[data-json], textarea[data-json-required], .secret-input { font-family: ui-monospace, monospace; font-size: .9rem; }
.stats { gap: .85rem; margin-bottom: 1.8rem; }
.stats > :is(a,div) { display: flex; flex-direction: column; align-items: start; gap: .2rem; padding: 1rem 1.25rem; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
.stats a { color: var(--text); }
.stats a:hover { border-color: #64867d; text-decoration: none; }
.stats strong { font-size: clamp(1.5rem, 3vw, 2.1rem); line-height: 1.25; font-weight: 600; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.section-heading h2 { margin: 0; }
.section-heading { margin-bottom: .75rem; }
.table-wrap { border-radius: 10px; }
th, td { padding: .8rem .95rem; }
th { color: #afc0cd; font-size: .81rem; font-weight: 600; }
td { overflow-wrap: anywhere; }
tbody tr:hover { background: #1c2731; }
td a { font-weight: 550; }
:is(.agent-action-cell,.row-action-cell) { width:1%; text-align:right; white-space:nowrap; }
:is(.agent-row-actions,.row-actions) { display:flex; justify-content:flex-end; align-items:center; gap:.45rem; }
:is(.agent-row-actions,.row-actions) form { margin:0; }
:is(.agent-row-actions,.row-actions) :is(a,button) { display:inline-flex; align-items:center; justify-content:center; min-height:32px; padding:.3rem .7rem; border-radius:6px; font-family:inherit; font-size:.86rem; font-weight:600; line-height:1.35; }
.agent-row-actions .row-delete:is(:hover,:focus-visible) { color:#ffb8b4; background:#43282e; border-color:#d27579; }
.agent-row-actions .row-delete:focus-visible { outline-color:#ffaaa5; }
.agent-row-actions button:disabled { cursor:not-allowed; opacity:.45; }
.resource-list td small { display: block; margin-top: .25rem; max-width: 62ch; }
.resource-list td:last-child { font-size: .86rem; color: var(--muted); }
.collection-toolbar { display:flex; justify-content:flex-start; margin-bottom:1rem; }
.status-group, .tag-list { display:flex; flex-wrap:wrap; gap:.35rem; align-items:center; }
.resource-tag { display:inline-block; overflow-wrap:anywhere; max-width:100%; padding:.13rem .5rem; border-radius:6px; border:1px solid var(--line); background:var(--panel2); color:#cbd9e0; font-size:.79rem; }
.station-list th:nth-child(4) { min-width:9rem; }
.station-heading { align-items:flex-start; flex-wrap:wrap; gap:.8rem 1.2rem; }
.station-heading-copy { flex:1 1 31rem; min-inline-size:0; max-inline-size:100%; overflow-wrap:anywhere; }
.station-heading .station-start { flex:none; gap:.4rem; max-inline-size:100%; white-space:normal; text-align:center; }
[data-station-live] > .resource-content { max-width:none; }
@media (max-width:600px) { .station-heading-copy { flex-basis:auto; } }
.badge.queued, .badge.joining, .badge.leaving, .badge.outsideeffectiveroster, .badge.formermember { background:#493b21; color:#f5d68c; }
.badge.warm { background:#204779; color:#acd0ff; }
.badge.missing { background:#5b2528; color:#ffb3ad; }
.badge.effective, .badge.activeowner { background:#174d35; color:#8ff0bc; }
.station-pending { border-inline-start:3px solid #b49150; }
.station-pending .row-actions { flex-wrap:wrap; }
.station-add-member { margin-block:1rem; }
.station-ask-jaxon { margin-top:1.1rem; border-color:#507f73; background:#233b3a; }
.station-ask-jaxon .actions { align-items:center; margin-top:.75rem; }
.station-board h3 { overflow-wrap:anywhere; }
.pagination { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.6rem 1rem; padding:.7rem 0; font-size:.85rem; }
.pagination-range { color:var(--muted); font-variant-numeric:tabular-nums; }
.pagination-links { display:flex; align-items:center; flex-wrap:wrap; gap:.25rem; }
.pagination-links > :is(a,span,button) { display:inline-flex; justify-content:center; align-items:center; min-width:2rem; min-height:2rem; padding:.2rem .5rem; border:1px solid transparent; border-radius:6px; font:inherit; }
.pagination-links :is(a,button) { border-color:var(--line); background:var(--panel); color:var(--text); }
.pagination-links :is(a,button):hover { text-decoration:none; border-color:#6b8c83; }
.pagination-links [aria-current] { color:var(--accent); border-color:#507f73; background:#233b3a; }
.pagination-links :is([aria-disabled],.pagination-gap) { color:var(--muted); }
.empty { font-style: normal; }
section > .empty, main > .empty { padding: 1rem 1.25rem; background: var(--panel); border: 1px dashed var(--line); border-radius: 9px; }
.details dt { font-size: .9rem; }
.details dd { margin-bottom: .3rem; }
.filter-drawer { margin-bottom: 1rem; container-type: inline-size; }
.filters {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.35fr) auto;
  align-items: end; gap: .8rem; padding: 0;
}
.filters-four { grid-template-columns: repeat(4, minmax(0, 1fr)) auto; }
.filters > label { display: grid; gap: .4rem; min-width: 0; margin: 0; }
.filters > label > :is(input, select) { margin: 0; min-width: 0; }
.filter-actions { display: flex; align-items: center; gap: .45rem; }
.filter-actions :is(a, button) { display: inline-flex; align-items: center; justify-content: center; height: var(--control-height); padding-inline: .85rem; }
@container (max-width: 49rem) {
  .filters-four { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 42rem) {
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 28rem) {
  .filters { grid-template-columns: minmax(0, 1fr); }
}
.session-bar { justify-content: space-between; border-block: 1px solid var(--line); padding: .4rem 0; }
#pending-prompt { border-left: 3px solid var(--accent); }
#compose { scroll-margin-top: 1rem; }
#conversation { margin-block: 1.25rem; }
#conversation .section-heading { min-height: 36px; }
#session-scroll { display: flex; flex-direction: column; height: clamp(17rem, 60vh, 44rem); overflow-y: auto;
  overflow-anchor: none; scrollbar-gutter: stable; overscroll-behavior-y: contain;
  padding: .85rem; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
#session-scroll:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
#session-older { align-self: center; flex-shrink: 0; margin-bottom: .75rem; white-space: nowrap; }
#session-older[aria-disabled="true"] { opacity: .55; cursor: wait; }
#session-history { display: flex; flex-direction: column; flex-shrink: 0; gap: .65rem; margin-top: auto; }
#session-history-empty { text-align: center; }
#session-history .message { align-self: start; max-width: min(92%, 52rem); margin: 0; padding: .7rem .95rem;
  border: 1px solid var(--line); border-radius: 12px 12px 12px 4px; background: var(--panel2); overflow-wrap: anywhere; }
#session-history [data-role="user"] { align-self: end; border-color: #466f65; border-radius: 12px 12px 4px 12px; background: #233b3a; }
#session-history .message:not([data-role="user"], [data-role="assistant"]) { align-self: center; width: 100%; border-radius: 8px; }
#session-history .message header { flex-wrap: wrap; align-items: baseline; gap: .2rem .65rem; margin-bottom: .35rem; }
#session-history .message pre { margin: .25rem 0; }
#session-history .message-text { padding: 0; border: 0; background: transparent; font-family: inherit; line-height: 1.6; white-space: pre-wrap; }
#session-history figure { margin: .65rem 0; }
.tool-call, .tool-result { margin: .35rem 0; border: 1px solid var(--line); border-radius: 7px; background: #131c24; }
.tool-call > summary, .tool-result > summary { display: grid; grid-template-columns: minmax(0, auto) minmax(0, 1fr); align-items: baseline; gap: .3rem .75rem; padding: .55rem .65rem; }
.tool-heading { display: flex; align-items: center; flex-wrap: wrap; gap: .45rem; }
.tool-summary { min-width: 0; color: var(--muted); font-size: .82rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tool-status { color: var(--muted); font-size: .72rem; font-weight: 600; }
.tool-status.completed { color: #8ff0bc; }
.session-thinking .tool-output, .thinking-markdown { color:#b4c3d0; }
.thinking-markdown { max-height:28rem; overflow:auto; overflow-wrap:anywhere; }
.session-thinking-placeholder { display:flex; flex-wrap:wrap; gap:.35rem .75rem; padding:.55rem .65rem; color:var(--muted); }
.tool-status.failed { color: #ffb3ad; }
.tool-call > pre, .tool-detail { margin: 0 .55rem .55rem; }
.tool-output { max-height: 22rem; overflow: auto; font-size: .82rem; line-height: 1.5; }
.key-hint { color: var(--muted); font-size: .78rem; font-weight: 400; }
/* Keep the same geometry before and after a lazy artifact preview loads. */
#session-history figure > a { display: block; width: min(52vw, 30rem); max-width: 100%; height: clamp(8rem, 32vh, 20rem); background: var(--panel); }
#session-history img { display: block; width: 100%; height: 100%; max-height: none; object-fit: contain; }
.banner.error { color: #ffb5ad; }
[data-page="usage"] {
  --usage-input: #5495db; --usage-write: #ab89df; --usage-read: #49ac92; --usage-output: #d69c54;
  --usage-cost: var(--usage-input); --usage-token: var(--usage-output);
}
.usage-range { position: sticky; z-index: 3; top: 0; padding: .7rem .9rem; }
.usage-range-row { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem 1rem; }
.usage-presets { display: inline-flex; flex-wrap: wrap; gap: .16rem; padding: .2rem; border: 1px solid var(--line); border-radius: 8px; }
.usage-presets a { color: var(--text); padding: .3rem .65rem; border-radius: 5px; white-space: nowrap; }
.usage-presets a:is(:hover,[aria-current]) { color: var(--accent); background: var(--panel2); text-decoration: none; }
.usage-presets a[aria-current] { box-shadow: inset 0 -2px var(--accent); }
.usage-custom summary { cursor: pointer; white-space: nowrap; }
.usage-custom[data-current] summary { color: var(--accent); }
.usage-custom-form { position: absolute; inset: calc(100% + .3rem) 0 auto; z-index: 1; display: flex; flex-wrap: wrap; padding: .9rem;
  border: 1px solid var(--line); border-radius: 8px; background: var(--panel); box-shadow: 0 6px 15px #0005; }
.usage-custom-form > label { flex: 1 1 10rem; }
.usage-range-caption { margin-inline-start: auto; text-align: end; font-variant-numeric: tabular-nums; }
.usage-range-caption small, .usage-cache small { display: block; }
.usage-kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); margin-block: 1rem; }
.usage-kpis > div { min-width: 0; overflow-wrap: anywhere; }
.usage-kpis small, .usage-keys, .usage-empty { color: var(--muted); }
.usage-charts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 1rem; margin-bottom: 1rem; }
.usage-charts > .card { margin: 0; min-width: 0; }
.usage-trend h2, .usage-charts h2 { margin: 0 0 .85rem; }
.usage-charts h3 { margin: .85rem 0 .4rem; }
.usage-plot { overflow-x: auto; }
.usage-trend-svg { display: block; width: 100%; min-width: 35rem; }
.usage-axis { font-size: 12px; fill: var(--muted); font-variant-numeric: tabular-nums; }
.usage-axis line { stroke: var(--line); }
.usage-trend-hit { fill: transparent; }
.usage-cost-bar { fill: var(--usage-cost); }
.usage-token-line { pointer-events: none; }
.usage-token-line polyline { fill: none; stroke: var(--usage-token); stroke-width: 2; }
.usage-token-line circle { fill: var(--usage-token); }
.usage-keys { display: flex; flex-wrap: wrap; gap: .3rem 1rem; margin-block: .5rem 0; font-size: .85rem; }
.usage-cost-key { --usage-swatch: var(--usage-cost); }
.usage-token-key { --usage-swatch: var(--usage-token); }
.usage-part-input { --usage-swatch: var(--usage-input); }
.usage-part-cacheWrite { --usage-swatch: var(--usage-write); }
.usage-part-cacheRead { --usage-swatch: var(--usage-read); }
.usage-part-output { --usage-swatch: var(--usage-output); }
.usage-parts li::before, :is(.usage-cost-key,.usage-token-key)::before { content: ""; display: inline-block; width: .7em; height: .7em; margin-inline-end: .35em; border-radius: 2px; background: var(--usage-swatch); }
.usage-parts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(10rem, 100%), 1fr)); gap: .2rem .5rem; padding: 0; list-style: none; font-size: .85rem; }
.usage-composition-bar, .usage-ranks svg { display: block; width: 100%; height: .65rem; border-radius: 4px; }
.usage-composition-bar rect { fill: var(--usage-swatch); }
.usage-track, .usage-composition-bar .usage-track { fill: var(--panel2); }
.usage-cache { display: flex; gap: .85rem; align-items: center; margin-top: 1rem; padding-top: .9rem; border-top: 1px solid var(--line); }
.usage-ring { flex: 0 0 5.5rem; width: 5.5rem; fill: var(--text); font-size: 19px; font-weight: 600; }
.usage-ring circle { fill: none; stroke-width: 9; }
.usage-ring-track { stroke: var(--panel2); }
.usage-ring-fill { stroke: var(--usage-read); }
.usage-ranks { margin: 0; padding: 0; list-style: none; }
.usage-ranks li { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: .22rem .6rem; padding: .25rem 0; font-size: .9rem; }
.usage-ranks a { overflow-wrap: anywhere; }
.usage-ranks svg { grid-column: 1 / -1; height: .42rem; }
.usage-rank-fill { fill: var(--usage-cost); }
.usage-value, .usage-ranks span { white-space: nowrap; font-variant-numeric: tabular-nums; }
#usage-breakdown { scroll-margin-top: 9rem; }
.usage-table th[scope="row"] { text-transform: none; overflow-wrap: anywhere; }
@media (max-width: 980px) { .usage-charts { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 660px) { .stats.usage-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (min-width: 1650px) {
  main { margin-inline: calc(var(--rail-width) + (100vw - var(--rail-width) - 82rem) / 2) auto; max-width: 82rem; }
}
@media (max-width: 820px) {
  .rail { position: static; width: auto; padding: .85rem 1rem 0; border-right: 0; border-bottom: 1px solid var(--line); }
  .rail nav { display: flex; overflow-x: auto; margin-top: .7rem; gap: .15rem; }
  .rail nav a { border-radius: 6px 6px 0 0; padding: .55rem .7rem; }
  .rail nav a[aria-current] { box-shadow: inset 0 -2px #81ccaf; }
  main { margin: 0; padding: 1.4rem 1rem; }
}
@media (max-width: 600px) {
  .page-heading { align-items: flex-start; flex-direction: column; gap: .85rem; }
  .grid-form { grid-template-columns: minmax(0,1fr); }
  .view-nav { gap: .9rem; }
  .stats { grid-template-columns: repeat(auto-fit,minmax(125px,1fr)); }
  .section-heading { align-items: baseline; }
  .details dd { margin: 0 0 .5rem; }
}
.resource-heading, .resource-tools, .skills-location, .asset-list li { display:flex; align-items:center; justify-content:space-between; gap:.75rem; }
.resource-heading { flex-wrap:wrap; }
.resource-tools { justify-content:flex-end; margin-top:1rem; font-size:.85rem; }
.skills-location label { flex:1; min-width:0; }
.skills-location button { align-self:flex-end; margin-bottom:.6rem; }
.asset-list { list-style:none; margin:.5rem 0 1.25rem; padding:0; }
.asset-list li { padding:.75rem 0; border-bottom:1px solid var(--line); }
.asset-list li div { min-width:0; overflow-wrap:anywhere; }
.asset-list li small { display:block; }
.asset-list button, .asset-list .muted { flex:none; }
[data-resource-status]:empty { display:none; }
.mcp-fields { padding: 0; margin: 0; border: 0; min-width: 0; }
.mcp-fields[hidden], .model-fields [hidden] { display: none; }
.mcp-fields label small { display: block; }
.conn-heading { margin: 0 0 1.8rem; }
.conn-heading h1 { font-size: clamp(2rem, 4vw, 3rem); letter-spacing: -.045em; font-weight: 650; }
.conn-heading p, .conn-empty { color: #a9b7c5; }
.conn-layout { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); align-items: start; gap: 1.25rem; }
.conn-panel { margin: 0; min-width: 0; background: #19212a; border: 1px solid var(--conn-edge); border-radius: 16px; padding: clamp(1.1rem, 3vw, 2rem); }
.conn-panel h2 { margin: 0 0 1.25rem; font-size: 1.18rem; letter-spacing: -.02em; }
.conn-list { background: #151c24; }
.conn-list h2 { display: flex; align-items: center; justify-content: space-between; }
.conn-list h2 span { color: #afbfcd; font-size: .84rem; font-variant-numeric: tabular-nums; }
.conn-empty { margin: 0; border-top: 1px solid var(--conn-edge); padding: 1rem 0 0; }
.conn-form, .conn-form fieldset { display: grid; gap: 1rem; margin: 0; }
.conn-form fieldset { border: 0; padding: 0; min-width: 0; }
.conn-form [hidden] { display: none; }
.conn-panel label { color: #d8e3e9; font-size: .92rem; font-weight: 550; margin: 0; }
.conn-form .conn-kind { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .45rem; }
.conn-kind legend { padding: 0; margin-bottom: .4rem; font-size: .92rem; font-weight: 550; }
.conn-kind label { display: flex; align-items: center; justify-content: center; gap: .35rem; min-height: 44px; padding: .35rem; border: 1px solid var(--conn-edge); border-radius: 8px; cursor: pointer; }
.conn-kind label:has(:checked) { border-color: var(--conn-accent); background: #0f161e; }
.conn-kind input { width: auto; margin: 0; accent-color: var(--conn-accent); }
.conn-panel label small { color: #a9b7c5; font-weight: 400; }
.conn-panel input + small { display: block; margin-top: .3rem; }
.conn-panel textarea { min-height: var(--control-height); }
.conn-panel :is(input, textarea)::placeholder { color: #8797a6; }
.conn-panel :is(input, textarea, select, summary, button):focus-visible { outline: 2px solid var(--conn-accent); outline-offset: 3px; }
.conn-panel button { min-height: 40px; border-radius: 8px; padding-inline: 1rem; }
.conn-form .conn-submit { border-top: 1px solid var(--conn-edge); padding-top: 1.1rem; }
.conn-submit button { justify-self: start; background: var(--conn-accent); color: #102721; border-color: transparent; }
.conn-advanced, .conn-item { margin: 0; }
.conn-panel summary { color: #cad9e2; font-size: .92rem; }
.conn-advanced[open] label { margin-top: .7rem; }
.conn-item { border-top: 1px solid var(--conn-edge); }
.conn-item > summary { display: flex; align-items: center; gap: .75rem; padding: 1rem 0; list-style: none; }
.conn-item > summary::-webkit-details-marker { display: none; }
.conn-item > summary::after { content: ""; width: .4rem; height: .4rem; border: solid #a9b7c5; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); flex: none; margin: 0 .25rem; }
.conn-item[open] > summary::after { transform: rotate(225deg); }
.conn-identity { flex: 1; min-width: 0; display: grid; overflow-wrap: anywhere; }
.conn-identity strong { color: #eff5f7; }
.conn-item-body { padding-bottom: .85rem; }
.conn-item-body dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .4rem .85rem; font-size: .88rem; }
.conn-item-body dt { color: #a9b7c5; }
.conn-item-body dd { margin: 0; overflow-wrap: anywhere; }
.conn-item-body form { display: grid; justify-items: start; gap: .65rem; }
.conn-item-body form label { width: 100%; }
@media (max-width: 760px) {
  .conn-layout { grid-template-columns: minmax(0, 1fr); }
  .conn-heading { margin-top: 1rem; }
}

.preset-editor { display: grid; gap: 1.35rem; max-width: 58rem; }
.preset-editor > fieldset, .tool-set { min-width: 0; border: 0; padding: 0; margin: 0; }
.preset-editor > fieldset > legend { padding: 0; margin: 0 0 .55rem; font-weight: 650; }
.preset-editor label { margin: .45rem 0; }
.preset-editor > button { justify-self: start; }
.model-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 1rem; }
.model-fields > label:first-child { grid-column: 1 / -1; }
.tool-set { margin-block: .8rem; }
.tool-set legend { color: var(--muted); font-size: .92rem; }
.tool-set > div { display: grid; grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr)); gap: .4rem; }
.tool-set label, .toggle-tools { display: flex; align-items: center; gap: .5rem; }
.tool-set label { padding: .5rem .65rem; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); margin: 0; }
.tool-set label:has(input:checked) { border-color: #507f73; }
.tool-set label input, .toggle-tools input { margin: 0; accent-color: var(--accent); }
@media (max-width: 650px) { .model-fields { grid-template-columns: minmax(0, 1fr); } }

.connection-result { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:1rem;
  background:var(--panel); border:1px solid var(--line); border-inline-start:4px solid var(--muted); border-radius:10px; padding:1.15rem 1.4rem; }
.connection-result h2 { margin:0 0 .25rem; font-size:1.25rem; }
.connection-result p { margin:0; }
.connection-result.succeeded { border-inline-start-color:#81ccaf; background:#1a302b; }
.connection-result:is(.failed,.timed_out) { border-inline-start-color:#efb77a; }
.conn-item.just-saved > summary, .conn-item:target > summary { color:var(--accent); background:#20332e; padding-inline:.6rem; border-radius:6px; }
#flow-events { list-style:none; padding:0; }
#flow-events:empty { display:none; }

.jaxon-dock {
  --jaxon-dock-right:max(56px,calc(env(safe-area-inset-right) + 1rem));
  --jaxon-dock-bottom:max(54px,env(safe-area-inset-bottom));
  position:fixed; bottom:var(--jaxon-dock-bottom); right:var(--jaxon-dock-right); z-index:8;
  max-width:calc(100% - var(--jaxon-dock-right) - max(1rem,env(safe-area-inset-left)));
}
@keyframes jaxon-attention { 0%, 60%, 100% { transform:translateY(0); } 80% { transform:translateY(-4px); } }
@media (prefers-reduced-motion: no-preference) {
  #jaxon-launch[aria-expanded="false"]:not(:hover,:focus) { animation:jaxon-attention 3s ease-in-out infinite; }
}
.settings-page, .settings-grid { display:grid; gap:1rem; }
.settings-grid { grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr)); }
.settings-page > .card { margin-block:0; }
.settings-page { margin-block-end:1rem; }
.settings-group { border:1px solid var(--line); border-radius:.65rem; padding:.75rem; min-width:0; }
.settings-row { display:flex; flex-wrap:wrap; align-items:flex-start; gap:.6rem; }
.settings-row[hidden] { display:none; }
.settings-row > label { flex:1 1 9rem; min-width:0; margin:0; }
.settings-row > button { flex:0 0 auto; margin-top:1.8rem; }
.settings-row .clerk-custom { flex:2 1 28rem; min-width:0; }
.setting-field { flex:1 1 16rem; min-width:0; }
.setting-field > label { display:grid; gap:.4rem; min-width:0; margin:0; }
.setting-field select { width:100%; min-width:0; }
.setting-description { display:block; margin-top:.35rem; color:var(--muted); font-size:.8rem; font-weight:400; }
.clerk-inherited .details { margin:0; }
.settings-row :is(select, input:not([type=checkbox]), button) { box-sizing:border-box; height:2.5rem; min-height:2.5rem; margin:0; border-radius:.55rem; }
.settings-row > button { margin-top:1.8rem; }
.blocked-terms-editor { min-width:0; margin:.75rem 0 1rem; padding:.85rem; border:1px solid var(--line); border-radius:.65rem; }
.grid-form > .blocked-terms-editor { grid-column:1/-1; }
.blocked-terms-editor > legend { padding:0 .3rem; font-size:1.05rem; font-weight:650; }
.blocked-terms-editor > .muted { margin-top:.25rem; }
.blocked-term-add > label { flex:1 1 16rem; }
.blocked-term-status { margin:.55rem 0 0; color:var(--muted); }
.blocked-term-status:empty { display:none; }
.blocked-term-status.warning { color:var(--yellow); }
.blocked-term-list { margin-bottom:0; }
.blocked-term-list code { min-width:0; overflow-wrap:anywhere; }
label.settings-check { display:flex; align-items:center; gap:.55rem; }
.settings-check input { width:auto; margin:0; }
.session-queue-row { display:flex; flex-wrap:wrap; align-items:center; gap:.4rem; }
.session-queue-row > code.muted { margin-inline-end:auto; font-size:.85em; }
.session-queue-rows { padding:0; list-style:none; display:grid; gap:.65rem; margin:.25rem 0; }
.session-queue-rows > li { min-width:0; }
.session-queue-preview,.session-queue-full { white-space:pre-wrap; overflow-wrap:anywhere; }
.session-queue-rows > li:has(> details[open]) > .session-queue-preview { display:none; }
.session-queue-drawer > summary { cursor:pointer; }
.session-queue-body { max-height:min(35dvh,12rem); overflow:auto; overscroll-behavior:contain; }
.session-queue-sender { flex:none; }
.jaxon-chat-queue .session-queue-row button { min-height:1.8rem; padding:.2rem .55rem; }
#jaxon-launch { display:flex; align-items:center; gap:.5rem; border-radius:2rem; padding:.75rem 1.15rem; box-shadow:0 4px 18px #0005; }
.jaxon-dock [hidden] { display:none !important; }

.jaxon-markdown > :first-child { margin-top:0; }
.jaxon-markdown > :last-child { margin-bottom:0; }
.jaxon-markdown p { margin:.55rem 0; }
.jaxon-markdown :is(h1,h2,h3,h4,h5,h6) { margin:.85rem 0 .4rem; font-size:1rem; line-height:1.35; }
.jaxon-markdown :is(ul,ol,blockquote) { margin:.55rem 0; padding-left:1.35rem; }
.jaxon-markdown blockquote { border-left:3px solid #507f73; color:#c8d5df; }
.jaxon-markdown pre { max-height:15rem; margin:.55rem 0; padding:.6rem; font-size:.8rem; }
.jaxon-markdown code { font-size:.88em; }
.jaxon-markdown table { display:block; max-width:100%; overflow-x:auto; margin:.55rem 0; font-size:.82rem; }
.jaxon-markdown th, .jaxon-markdown td { padding:.35rem .5rem; }
.jaxon-chat-question { flex:none; margin:.55rem 0 0; padding:.65rem; border:1px solid var(--accent); border-radius:.6rem; }
.jaxon-chat-question pre { max-height:9rem; }
body:has(.jaxon-dock) main { padding-bottom:7rem; }
body:has(#jaxon-launch:not([hidden])) .toast { bottom:calc(max(54px,env(safe-area-inset-bottom)) + 3.25rem); }

.activity-panel {
  position:relative; margin:0 0 1.5rem; padding:clamp(.9rem,2vw,1.5rem); border:1px solid #2b3946;
  border-radius:16px; background:radial-gradient(ellipse at 0 0,#17232d,transparent 62%),#0f171f;
}
.activity-panel [hidden] { display:none !important; }
.activity-header,.activity-meta,.activity-tools { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; }
.activity-header { align-items:end; }
.activity-heading { min-width:0; }
.activity-heading h2 { margin:.15rem 0 0; font-size:clamp(1.2rem,2vw,1.7rem); letter-spacing:-.025em; overflow-wrap:anywhere; }
.activity-heading h2 a { color:inherit; }
.activity-kicker { display:flex; gap:.45rem; align-items:center; color:#9ab3bc; font-size:.69rem; font-weight:650; letter-spacing:.15em; text-transform:uppercase; }
.activity-kicker span { width:.42rem; height:.42rem; background:#91e2cd; border-radius:1px; rotate:45deg; box-shadow:0 0 11px #72ccb18c; }
.activity-all { font-size:.81rem; margin-inline-end:.35rem; }
.activity-window { display:flex; padding:3px; gap:3px; border:1px solid #34434f; border-radius:10px; background:#0d151c; }
.activity-window button { min-height:29px; min-width:2.4rem; padding:.15rem .45rem; border:1px solid transparent; border-radius:7px; color:#a9bac8; background:transparent; font-size:.75rem; font-variant-numeric:tabular-nums; }
.activity-window button:hover { color:#e4ffff; background:#1b2934; }
.activity-window button[aria-pressed="true"] { border-color:#41605e; color:#c5fff0; background:#1d3437; }
.activity-meta { margin:.85rem 0 .48rem; min-height:1.1rem; font-size:.72rem; }
.activity-legend { display:flex; gap:.9rem; flex-wrap:wrap; color:#adbdcc; }
.activity-legend span { display:flex; align-items:center; gap:.35rem; }
.activity-legend span::before { content:""; display:block; width:17px; border-top:3px solid #ffc981; }
.activity-legend [data-link="cue"]::before { border-color:#cbafff; border-top-style:dashed; border-top-width:2px; }
.activity-batch { color:#a6bdc9; }
.activity-offline .activity-batch { color:#f2c484; }
.activity-empty { margin:.65rem 0; padding:.6rem .8rem; border:1px solid #293845; border-radius:8px; color:#bdcbd5; font-size:.82rem; }
.activity-map-note { margin:.55rem 0 0; color:#adbdcc; font-size:.76rem; overflow-wrap:anywhere; }
.activity-scene { position:relative; overflow:clip; border-radius:12px; container-type:inline-size; }
.activity-stage {
  position:relative; isolation:isolate; border-radius:12px;
  background:radial-gradient(circle,#6a97b128 .8px,transparent 1.15px) 0 0/18px 18px,#0c131a;
  box-shadow:inset 0 0 0 1px #2b3c4b;
}
.activity-outgoing { position:absolute; z-index:3; inset:0 0 auto; overflow:hidden; pointer-events:none; }
.activity-nodes {
  position:relative; z-index:1; display:grid; align-items:start;
  grid-template-columns:minmax(0,1fr) clamp(7.5rem,17cqi,9rem) minmax(0,1fr);
  gap:clamp(1rem,2.7cqi,1.8rem); padding:.85rem clamp(1.55rem,3.3cqi,2.2rem);
}
.activity-agent-lanes { display:contents; }
.activity-hub { grid-area:1 / 2; }
.activity-lane { display:flex; flex-direction:column; gap:.55rem; min-width:0; }
.activity-lane:first-child { grid-area:1 / 1; }
.activity-lane:last-child { grid-area:1 / 3; }
.activity-node {
  --role:hsl(var(--role-hue) 75% 77%);
  --card-opacity:.83;
  position:relative; isolation:isolate; min-width:0; contain:layout;
  padding:.43rem .5rem; border:1px solid color-mix(in srgb,var(--role) 25%,#2a3b49);
  border-radius:10px; background:#14202a;
  opacity:var(--card-opacity); transition:opacity 500ms ease;
}
.activity-node:is(.master,.active,:hover,:focus-within) { --card-opacity:1; }
.activity-node.master {
  border-color:#8f7448; background:#211f1a;
  box-shadow:0 0 14px #ffc98116;
}
.activity-light { position:absolute; inset:-1px; z-index:-1; pointer-events:none; border-radius:inherit; opacity:var(--heat,0); transition:opacity 550ms linear;
  border:1px solid color-mix(in srgb,var(--role) 58%,#354858);
  background:linear-gradient(130deg,color-mix(in srgb,var(--role) 12%,transparent),transparent 72%);
  box-shadow:0 0 17px color-mix(in srgb,var(--role) 14%,transparent);
}
.activity-node-head { display:flex; align-items:center; gap:.38rem; min-height:1.7rem; }
.activity-emblem { position:relative; isolation:isolate; display:grid; place-items:center; flex:0 0 1.6rem; height:1.6rem;
  margin:0; border:1px solid color-mix(in srgb,var(--role) 55%,#334352); border-radius:50%;
  background:#0d1721; color:var(--role); font:600 .82rem/1 ui-monospace,monospace;
}
.master .activity-emblem { color:#ecd493; border-color:#998451; background:#191f1e; }
.activity-emblem::before { content:""; position:absolute; z-index:-1; inset:-5px; border-radius:inherit;
  background:var(--role); opacity:0; pointer-events:none;
}
.activity-node.active .activity-emblem::before { animation:activity-glow 3.4s ease-in-out infinite; }
.activity-identity { flex:1; min-width:0; }
.activity-name { margin:0; min-width:0; color:var(--role); font-size:.88rem; line-height:1.2; }
.activity-name > :is(a,span) { display:block; max-width:100%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:inherit; }
.activity-name-chat { width:fit-content; text-decoration:underline; text-decoration-color:color-mix(in srgb,currentColor 55%,transparent); text-underline-offset:3px; }
.activity-name-chat:is(:hover,:focus-visible) { text-decoration-color:currentColor; }
.activity-count { display:block; margin-top:1px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:#c0cfda; font-size:.65rem; line-height:1.12; font-variant-numeric:tabular-nums; }
.master .activity-count { white-space:normal; }
.activity-gear { display:grid; place-items:center; flex:0 0 1.55rem; height:1.55rem; border-radius:6px; color:#aebfcd; }
.activity-gear .ui-icon { width:.9rem; height:.9rem; }
.activity-gear:hover,.activity-gear:focus-visible { color:#eafaff; background:#263846; }
.activity-sessions { max-height:5.6rem; overflow:auto; scrollbar-width:thin; scrollbar-color:#4a6070 transparent; scrollbar-gutter:stable; }
.activity-session-stack { display:flex; flex-direction:column; gap:.2rem; }
.activity-session-stack:has(.activity-session-row,.activity-more:not([hidden])) { padding-top:.35rem; }
.activity-session-row {
  display:flex; align-items:center; gap:.3rem; flex:none;
  min-width:0; min-height:1.55rem; padding:0 .15rem 0 0; padding-block-start:1px; overflow:hidden;
  color:#bdcbd5; font-size:.76rem; font-weight:500; line-height:1.3; text-align:start;
}
.activity-session-row > button.activity-session { all:unset; display:flex; align-items:center; gap:.3rem; align-self:stretch; flex:1; min-width:0; padding:.1rem 0 .1rem .4rem; cursor:pointer; }
.activity-session-row > button.activity-session:is(:hover,:focus-visible) { background:#ffffff30; }
.activity-session-details { display:grid; place-items:center; flex:0 0 1.5rem; align-self:stretch; border-radius:5px; color:#aebfcd; }
.activity-session-details .ui-icon { width:.9rem; height:.9rem; }
.activity-session-details:is(:hover,:focus-visible) { color:#fff; background:#203341; text-decoration:none; }
.activity-session-row > :is(a,button):focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.activity-session-row.activity-start-pending { opacity:0; }
.activity-more { padding:.14rem .35rem; color:#bdd0de; font-size:.7rem; }
.activity-cue-origin { flex:none; color:#ddbcff; }
.activity-cue-origin .ui-icon { display:block; width:.73rem; height:.73rem; }
.activity-state-dot { flex:none; width:.43rem; height:.43rem; border-radius:50%; color:#8195a7; background:currentColor; }
.activity-state-dot[data-state="running"] { color:#8fe1b8; box-shadow:0 0 7px #8fe1b8a0; }
.activity-state-dot[data-state="waiting_input"] { color:#ffcc83; border-radius:1px; rotate:45deg; }
.activity-state-dot[data-state="queued"] { color:#8bbaff; box-shadow:inset 0 0 0 1px currentColor; background:transparent; }
.activity-state-dot[data-state="failed"] { color:#ff9594; border-radius:1px; }
.activity-topic-viewport { flex:1; min-width:0; overflow:hidden; white-space:nowrap; }
.activity-topic-viewport.overflowing { mask-image:linear-gradient(to right,#000 calc(100% - 6px),transparent); }
.activity-topic-track { display:block; width:max-content; }
.activity-tooltip { position:absolute; max-width:min(25rem,calc(100% - 20px)); z-index:4; padding:.48rem .65rem; border:1px solid #557182;
  border-radius:8px; background:#1e303d; color:#eef8ff; box-shadow:0 10px 18px #0006; pointer-events:none; font-size:.76rem; overflow-wrap:anywhere;
}
.activity-edges { position:absolute; inset:0; z-index:0; width:100%; height:100%; overflow:hidden; pointer-events:none; }
.activity-edge {
  fill:none; stroke-width:2.85; stroke-linecap:round; stroke:#ffc981;
  stroke-opacity:calc(.23 + .77 * var(--heat,0)); transition:stroke-opacity 550ms linear;
}
.activity-edge.observe_return { stroke:#9af5c8; stroke-width:2.2; stroke-dasharray:8 3 1 3; }
.activity-edge.cue { stroke:#cbafff; stroke-width:2.35; stroke-dasharray:2 5; }
.activity-pulse { fill:#fff0d6; filter:drop-shadow(0 0 4px #ffc981); }
.activity-pulse.observe_return { fill:#e0ffef; filter:drop-shadow(0 0 6px #74f2b6); }
.activity-pulse.cue { fill:#f0e1ff; filter:drop-shadow(0 0 5px #cbafff); }
.activity-pulse.steer { fill:#ffe9c2; filter:drop-shadow(0 0 5px #ffad65); }
.activity-secondary > summary { color:var(--muted); }
@keyframes activity-glow { 0%,100% { opacity:.06; transform:scale(.96); } 50% { opacity:.16; transform:scale(1.03); } }
@container (max-width:41rem) {
  .activity-nodes { grid-template-columns:6.8rem minmax(0,1fr); }
  .activity-hub { grid-area:1 / 1; }
  .activity-agent-lanes { grid-area:1 / 2; display:flex; flex-direction:column; gap:.55rem; }
  .activity-lane:empty { display:none; }
}
@container (max-width:27rem) {
  .activity-nodes { grid-template-columns:minmax(0,1fr); gap:.72rem; padding-left:1.6rem; }
  .activity-agent-lanes { grid-area:2 / 1; }
  .activity-node.master { max-width:8rem; }
}
@media(prefers-reduced-motion:reduce) {
  .activity-panel *,.activity-panel *::before { animation:none !important; transition:none !important; }
  .activity-topic-viewport.overflowing { mask-image:none; text-overflow:ellipsis; }
  .activity-topic-viewport.overflowing .activity-topic-track { display:inline; }
}
.jaxon-chat-root { position:fixed; inset:0; z-index:900; pointer-events:none; }
.jaxon-conversation {
  --chat-shell:#18242e; --chat-deck:#101921; --chat-line:#2e404c; --chat-muted:#a5b9c8;
  display:flex; flex-direction:column; margin:0; pointer-events:auto; container-type:inline-size;
  overflow:hidden; overscroll-behavior:none;
  background:var(--chat-deck); border:1px solid #415762; border-radius:15px; box-shadow:0 16px 48px #0009,0 2px 8px #0005;
}
.jaxon-chat-window {
  position:fixed; resize:both;
  min-width:min(18rem,calc(100% - 1rem)); min-height:min(16rem,calc(100% - 1rem));
  max-width:calc(100% - 1rem); max-height:calc(100dvh - 1rem);
}
#jaxon-panel { width:456px; max-width:100%; height:min(568px,calc(100dvh - var(--jaxon-dock-bottom) - 1rem)); }
.jaxon-conversation [hidden] { display:none !important; }
.jaxon-conversation:focus-within { border-color:#56746f; }
.jaxon-chat-head { display:flex; flex:none; align-items:center; gap:.6rem; padding:.65rem .75rem;
  background:linear-gradient(110deg,#1b2d37,var(--chat-shell) 65%); border-bottom:1px solid var(--chat-line); }
.jaxon-chat-head, .jaxon-chat-head * { -webkit-user-select:none; user-select:none; }
.jaxon-chat-window .jaxon-chat-head { flex-wrap:wrap; row-gap:.18rem; }
.jaxon-chat-window .jaxon-chat-head .jaxon-chat-id { flex:0 0 100%; min-width:0; overflow-wrap:anywhere;
  -webkit-user-select:text; user-select:text; cursor:text; font-size:.72rem; color:var(--chat-muted); }
.jaxon-chat-topic { flex:none; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3;
  overflow:hidden; overflow-wrap:anywhere; margin:0 .75rem; font-size:.83rem; line-height:1.35; color:var(--chat-muted); }

.jaxon-chat-window .jaxon-chat-head { cursor:grab; }
.jaxon-chat-window .jaxon-chat-head:active { cursor:grabbing; }
.jaxon-chat-emblem { display:grid; place-items:center; flex:none; width:2rem; height:2rem; border-radius:9px;
  color:#b3e4d6; background:#213d3c; border:1px solid #426864; }
.jaxon-chat-emblem .ui-icon { width:1.1rem; height:1.1rem; }
.jaxon-chat-identity { display:grid; flex:1; gap:.12rem; min-width:0; line-height:1.25; }
.jaxon-chat-identity strong { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:.94rem; font-weight:650; }
.jaxon-chat-meta { display:flex; flex-wrap:wrap; align-items:baseline; column-gap:.4rem; color:var(--chat-muted); }
.jaxon-chat-meta small { color:inherit; font-size:.7rem; }
.jaxon-chat-meta small::before { content:"·"; margin-inline-end:.4rem; }
.jaxon-chat-status { display:inline-flex; align-items:center; gap:.3rem; font-size:.72rem; font-weight:600; }
.jaxon-chat-status::before { content:""; width:.38rem; height:.38rem; border-radius:50%; background:currentColor; }
.jaxon-chat-status:is([data-status="running"],[data-status="starting"],[data-status="stopping"]) { color:#a4e3c9; }
.jaxon-chat-status[data-status="waiting_input"] { color:#eac98c; }
.jaxon-chat-status[data-status="failed"] { color:#ffb3ad; }
.jaxon-chat-tools { display:flex; flex:none; align-items:center; gap:.16rem; }
.jaxon-chat-open { display:inline-flex; align-items:center; gap:.25rem; min-height:1.9rem; margin-inline-end:.18rem; padding:0 .35rem;
  border-radius:6px; font-size:.73rem; font-weight:600; white-space:nowrap; color:#b5dbd2; }
.jaxon-chat-open .ui-icon { width:.8rem; height:.8rem; }
button.jaxon-chat-icon { flex:none; display:grid; place-items:center; width:1.9rem; min-height:1.9rem; padding:0;
  border-radius:6px; color:#b9c9d4; background:transparent; border-color:transparent; }
.jaxon-chat-open:hover,button.jaxon-chat-icon:hover { background:#273943; color:var(--text); text-decoration:none; }
button.jaxon-chat-close:hover { background:#482e36; color:#ffd4cc; }
.jaxon-chat-scroll { display:flex; flex:1 1 auto; flex-direction:column; overflow:auto; overscroll-behavior:contain;
  min-height:0; padding:.75rem; scrollbar-gutter:stable; scrollbar-width:thin; scrollbar-color:#4b6270 transparent; overflow-anchor:none; }
.jaxon-chat-scroll:focus-visible { outline:2px solid var(--accent); outline-offset:-3px; }
.jaxon-chat-empty { margin:auto; padding:.9rem; color:var(--chat-muted); text-align:center; font-size:.87rem; }
.jaxon-chat-history { display:flex; flex:none; flex-direction:column; gap:.55rem; margin-top:auto; min-width:0; }
.jaxon-chat-history:empty { display:none; }
.jaxon-chat-history .message { align-self:start; max-width:94%; margin:0; padding:.55rem .7rem; overflow-wrap:anywhere;
  font-size:.86rem; line-height:1.55; border:1px solid var(--chat-line); border-radius:11px 11px 11px 4px; background:#182630; }
.jaxon-chat-history .message[data-role="user"] { align-self:end; border-color:#365b56; border-radius:11px 11px 4px 11px; background:#203a38; }
.jaxon-chat-history .message:not([data-role="user"],[data-role="assistant"]) { width:100%; max-width:100%; border-radius:8px; background:#141f28; }
.jaxon-chat-history .message > header { display:flex; flex-wrap:wrap; align-items:baseline; gap:.1rem .55rem; margin-bottom:.28rem; }
.jaxon-chat-history .message > header strong { font-size:.72rem; color:#d5e5e8; }
.jaxon-chat-history .message > header small { font-size:.67rem; color:var(--chat-muted); }
.jaxon-chat-history .message-text { margin:0; padding:0; font:inherit; max-height:none; }
.jaxon-chat-history :is(pre, .tool-output) { scrollbar-width:thin; }
.jaxon-chat-history figure { margin:.4rem 0; }
.jaxon-chat-history img { max-width:100%; object-fit:contain; }
button.jaxon-chat-older { flex:none; align-self:center; margin:0 0 .65rem; min-height:1.9rem; padding:.22rem .6rem;
  border-radius:999px; border-color:var(--chat-line); background:var(--chat-shell); font-size:.73rem; color:var(--chat-muted); }
.jaxon-chat-footer { flex:none; margin:0; padding:.65rem .75rem .7rem; background:var(--chat-shell); border:0; border-top:1px solid var(--chat-line); }
.jaxon-chat-queue,.jaxon-chat-error,.jaxon-chat-notice { margin:0 0 .5rem; padding:.3rem .5rem; border-radius:6px; font-size:.74rem; overflow-wrap:anywhere; }
.jaxon-chat-queue { color:#ebce97; background:#393125; }
.jaxon-chat-error { color:#ffc2b8; background:#402b33; }
.jaxon-chat-notice:not([hidden]) { display:flex; align-items:center; gap:.45rem; }
.jaxon-chat-notice > button { margin-inline-start:auto; padding:0 .45rem; }
.jaxon-chat-notice .ui-icon { flex:none; }
.jaxon-chat-notice[data-kind="steer"] { color:#b5dbd2; background:#203a38; }
.jaxon-chat-notice[data-kind="stopped"] { color:#ebce97; background:#393125; }
.jaxon-chat-error:not([hidden]) { display:flex; justify-content:space-between; align-items:center; gap:.5rem; }
.jaxon-chat-error > button { padding:0 .45rem; }
.jaxon-chat-composer { display:flex; align-items:stretch; gap:.3rem; padding:.28rem; border:1px solid #354953; border-radius:10px; background:#0e171f; }
.jaxon-chat-composer:focus-within { border-color:#69958a; }
.jaxon-chat-composer > * { box-sizing:border-box; height:var(--composer-height,2.35rem); min-height:2.35rem; }
.jaxon-chat-composer textarea { flex:1; margin:0; min-width:0;
  background:transparent; border:0; outline:none; padding:.52rem .45rem; resize:none; font-size:.87rem; line-height:1.4; }
.jaxon-chat-composer textarea::placeholder { color:#93a8b9; }
.jaxon-chat-composer button { flex:none; padding-inline:.65rem; font-size:.78rem; }
.jaxon-chat-composer button:disabled { cursor:not-allowed; }
button.jaxon-chat-stop { background:transparent; color:#e3b8ac; border-color:#664c4c; }
button.jaxon-chat-stop:disabled { color:var(--chat-muted); border-color:transparent; }
.jaxon-chat-note { margin:.4rem 0 0; color:var(--chat-muted); font-size:.71rem; line-height:1.4; }
.jaxon-conversation.closed .jaxon-chat-note { color:#ccd5de; }
.jaxon-chat-window.minimized { height:auto !important; min-height:0; resize:none; }
.jaxon-chat-window.minimized .jaxon-chat-head { border-bottom:0; }
.jaxon-chat-window.minimized :is(.jaxon-chat-topic,.jaxon-chat-scroll,.jaxon-chat-footer) { display:none; }
.jaxon-chat-window.drawer { left:0 !important; right:0 !important; bottom:0 !important; top:auto !important; width:100% !important;
  max-width:100%; height:min(78dvh,40rem) !important; border-radius:15px 15px 0 0; resize:none; }
.jaxon-chat-window.drawer.minimized { height:auto !important; }
.jaxon-chat-window.drawer .jaxon-chat-head { cursor:default; }
button.jaxon-chat-new { min-height:1.9rem; padding:0 .45rem; font-size:.73rem; white-space:nowrap; }
@container (max-width:21rem) {
  .jaxon-chat-emblem { display:none; }
  .jaxon-chat-head,.jaxon-chat-footer { padding-inline:.55rem; }
  .jaxon-chat-composer button { padding-inline:.45rem; }
}
.preset-picker { border:1px solid var(--line); border-radius:8px; padding:.6rem .75rem; margin:.6rem 0; min-width:0; }
.preset-picker legend { padding:0 .35rem; color:var(--muted); }
.preset-options { display:grid; grid-template-columns:repeat(auto-fill,minmax(170px,1fr)); gap:.25rem .8rem; }
label.preset-option { display:flex; align-items:center; gap:.4rem; margin:0; color:var(--text); cursor:pointer; }
label.preset-option input[type=checkbox] { width:auto; margin:0; }
.preset-picker [data-preset-summary] { margin:0 0 .4rem; font-size:.78rem; }
.station-board { padding:0; overflow:hidden; }
.station-board > summary { display:flex; align-items:center; gap:.65rem; padding:.7rem .9rem; cursor:pointer; list-style:none; }
.station-board > summary::-webkit-details-marker { display:none; }
.station-board > summary::after { content:"▸"; color:var(--muted); }
.station-board[open] > summary::after { content:"▾"; }
.station-board[open] > summary { border-bottom:1px solid var(--line); }
.station-board > summary .section-heading { flex:1 1 auto; margin:0; }
.board-version { white-space:nowrap; font-size:.75rem; }
.board-detail { padding:.75rem .9rem .9rem; }
.board-detail [data-board-content] { max-height:24rem; overflow:auto; overflow-wrap:anywhere; }
.board-layout { display:grid; grid-template-columns:minmax(10rem, 1fr) minmax(0, 3fr); grid-template-rows:auto 1fr; grid-template-areas:"tabs detail" "pages detail"; align-items:start; gap:.65rem; }
.board-tabs { grid-area:tabs; display:grid; align-content:start; gap:.3rem; }
.board-selected { grid-area:detail; min-width:0; }
.board-selected > .station-board { margin-top:0; }
.board-tabs button { white-space:normal; overflow-wrap:anywhere; text-align:left; }
.board-tabs button[aria-selected="true"] { outline:2px solid var(--accent); }
.board-select { display:none; }
.board-session-pages { grid-area:pages; display:flex; gap:.4rem; margin-block:.35rem; }
.board-session-pages:empty { display:none; }
.board-dirty > summary::after { content:" *"; color:var(--accent); }
@media (max-width:767px), (pointer:coarse) {
  .board-layout { display:flex; flex-direction:column; }
  .board-tabs { display:none; }
  .board-select { display:block; order:-2; width:100%; min-width:0; }
  .board-session-pages { order:-1; }
}
`;

export const APP_JS = String.raw`
"use strict";
const toast = (message, isError = false) => {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = String(message);
  el.classList.toggle("error", isError);
  el.hidden = false;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.hidden = true; }, isError ? 9000 : 4000);
};
const stationPublishNotice = "station-publish:" + window.location.pathname;
try {
  const notice = sessionStorage.getItem(stationPublishNotice);
  if (notice) { sessionStorage.removeItem(stationPublishNotice); toast(notice); }
} catch { /* Storage may be disabled. */ }
async function api(name, params) {
  const response = await fetch("/api/op", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({name, params})
  });
  let body;
  try { body = await response.json(); } catch { throw new Error("Console returned an invalid response"); }
  if (!response.ok || !body.ok) {
    const error = body.error || {};
    const e = new Error(error.message || ("Request failed: " + response.status));
    e.code = error.code;
    e.details = error;
    throw e;
  }
  return body.result;
}
function resultValue(result, key) {
  if (result && result[key] !== undefined) return result[key];
  for (const parent of ["flow", "session", "agent", "connection"]) {
    if (result?.[parent]?.[key] !== undefined) return result[parent][key];
  }
  return undefined;
}
function redirectFor(form, result) {
  const template = form.dataset.redirect;
  if (!template) return null;
  const path = template.replace(/\{([A-Za-z0-9_]+)\}/g, (_, key) => {
    const value = resultValue(result, key);
    return value === undefined ? "" : encodeURIComponent(String(value));
  });
  return path.includes("//") || /\/$/.test(path) ? null : path;
}
for (const form of document.querySelectorAll("[data-clerk-config]")) {
  const { same_as_jaxon: inherit, connection, model } = form.elements;
  const catalog = JSON.parse(form.dataset.models);
  const refresh = () => {
    form.querySelector(".clerk-inherited").hidden = !inherit.checked;
    form.querySelector(".clerk-custom").hidden = inherit.checked;
    connection.disabled = model.disabled = inherit.checked;
  };
  inherit.addEventListener("change", refresh);
  connection.addEventListener("change", () => {
    const prior = model.value;
    model.replaceChildren(new Option("Select a model", ""), ...(catalog[connection.value] ?? []).map(id => new Option(id, id)));
    if ((catalog[connection.value] ?? []).includes(prior)) model.value = prior;
  });
  refresh();
}
for (const select of document.querySelectorAll("[data-setting-choice]")) {
  const target = select.closest(".setting-field")?.querySelector("[data-setting-description]");
  let descriptions = {};
  try { descriptions = JSON.parse(select.dataset.descriptions || "{}"); } catch { /* Server-rendered description remains. */ }
  const update = () => {
    if (target) target.textContent = select.disabled && descriptions.disabled ? descriptions.disabled : (descriptions[select.value] || "");
  };
  select.addEventListener("change", update);
  update();
}
for (const form of document.querySelectorAll("[data-activity-settings]")) {
  const topics = form.elements.topics;
  const background = form.elements.background;
  const sync = () => {
    background.disabled = topics.value === "off";
    background.dispatchEvent(new Event("change"));
  };
  topics.addEventListener("change", sync);
  sync();
}
for (const editor of document.querySelectorAll("[data-blocked-terms]")) {
  const value = editor.querySelector("[data-blocked-terms-value]");
  const input = editor.querySelector("[data-blocked-term-input]");
  const addButton = editor.querySelector("[data-blocked-term-add]");
  const list = editor.querySelector("[data-blocked-term-list]");
  const empty = editor.querySelector("[data-blocked-terms-empty]");
  const nav = editor.querySelector("[data-blocked-terms-pagination]");
  const status = editor.querySelector("[data-blocked-terms-status]");
  let terms = [];
  try {
    const parsed = JSON.parse(value.value);
    if (Array.isArray(parsed)) terms = parsed.filter(term => typeof term === "string");
  } catch { /* The server always supplies a JSON array. */ }
  const size = Number(editor.dataset.pageSize) || 10;
  let page = Number(editor.dataset.page) || 1;
  const clean = text => text.normalize("NFKC").replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, "").trim().replace(/\s+/gu, " ");
  const key = text => clean(text).toLowerCase();
  const note = (message, isError = false) => {
    status.textContent = message;
    status.classList.toggle("warning", isError);
  };
  const pageButton = (number, text, label = "") => {
    const button = el("button", {className:"secondary", text, attrs:{type:"button", "data-blocked-terms-page":number}});
    if (label) button.setAttribute("aria-label", label);
    return button;
  };
  const render = () => {
    const count = Math.max(1, Math.ceil(terms.length / size));
    page = Math.min(Math.max(1, page), count);
    const start = (page - 1) * size;
    const rows = terms.slice(start, start + size);
    value.value = JSON.stringify(terms);
    editor.dataset.page = String(page);
    list.replaceChildren(...rows.map((term, offset) => {
      const index = start + offset;
      const remove = el("button", {className:"secondary", text:"Remove", attrs:{type:"button", "data-blocked-term-remove":index, "aria-label":"Remove " + term}});
      return el("li", {}, [el("code", {text:term}), remove]);
    }));
    list.hidden = !terms.length;
    empty.hidden = terms.length > 0;
    const range = el("span", {className:"pagination-range", text:terms.length ? (start + 1) + "–" + (start + rows.length) + " of " + terms.length : "0 items"});
    nav.replaceChildren(range);
    if (count > 1) {
      const links = el("div", {className:"pagination-links"});
      const disabled = text => el("span", {text, attrs:{"aria-disabled":"true"}});
      links.append(page > 1 ? pageButton(page - 1, "Previous") : disabled("Previous"));
      const numbers = [...new Set([1, ...[page - 1, page, page + 1].filter(n => n > 0 && n <= count), count])].sort((a, b) => a - b);
      numbers.forEach((number, index) => {
        if (index > 0 && number > numbers[index - 1] + 1) links.append(el("span", {className:"pagination-gap", text:"…", attrs:{"aria-hidden":"true"}}));
        links.append(number === page ? el("span", {text:number, attrs:{"aria-current":"page", "aria-label":"Page " + number}}) : pageButton(number, String(number), "Page " + number));
      });
      links.append(page < count ? pageButton(page + 1, "Next") : disabled("Next"));
      nav.append(links);
    }
  };
  const add = () => {
    const term = clean(input.value);
    if (!term) { note("Enter a nonempty blocked term.", true); input.focus(); return; }
    if ([...term].length > 120) { note("A blocked term can contain at most 120 Unicode characters.", true); input.focus(); return; }
    if (terms.some(existing => key(existing) === key(term))) { note("This blocked term is already configured.", true); input.focus(); return; }
    if (terms.length >= 200) { note("At most 200 blocked terms can be configured in one scope.", true); return; }
    terms.push(term);
    page = Math.ceil(terms.length / size);
    input.value = "";
    note("Added. Save blocked terms to apply this change.");
    render();
    input.focus();
  };
  addButton.addEventListener("click", add);
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    add();
  });
  editor.addEventListener("click", event => {
    const remove = event.target.closest("[data-blocked-term-remove]");
    if (remove && editor.contains(remove)) {
      const index = Number(remove.dataset.blockedTermRemove);
      if (!Number.isInteger(index) || index < 0 || index >= terms.length) return;
      terms.splice(index, 1);
      note("Removed. Save blocked terms to apply this change.");
      render();
      return;
    }
    const target = event.target.closest("[data-blocked-terms-page]");
    if (!target || !editor.contains(target)) return;
    page = Number(target.dataset.blockedTermsPage) || 1;
    note("");
    render();
  });
  render();
}

const agentSettingsDefaults = new WeakMap();
const chatRequests = new WeakMap();
function paramsFor(form) {
  const params = {};
  // Checkboxes that share a name form a multi-select group (e.g. the preset picker).
  const checkboxCounts = new Map();
  for (const el of form.elements) if (el.name && el.type === "checkbox") checkboxCounts.set(el.name, (checkboxCounts.get(el.name) || 0) + 1);
  const checkboxGroups = new Set([...checkboxCounts].filter(([, count]) => count > 1).map(([name]) => name));
  for (const el of form.elements) {
    if (!el.name || el.matches(":disabled") || el.type === "submit" || el.type === "button") continue;
    if (el.hasAttribute("data-native-models") && el.selectedOptions[0]?.disabled) continue;
    if (["resolve_unknown", "unknown_turn_id"].includes(el.name)) continue;
    if ((el.type === "checkbox" || el.type === "radio") && !el.checked) continue;
    let value = el.value;
    if ((el.hasAttribute("data-json") || el.hasAttribute("data-json-required")) && value.trim()) {
      try { value = JSON.parse(value); } catch { throw new Error(el.name + " must be valid JSON"); }
    } else if (el.hasAttribute("data-number") && value !== "") value = Number(value);
    else if (el.hasAttribute("data-comma")) value = value.split(",").map(s => s.trim()).filter(Boolean);
    if (checkboxGroups.has(el.name)) {
      if (!Array.isArray(params[el.name])) params[el.name] = [];
      params[el.name].push(value);
      continue;
    }
    if (el.hasAttribute("data-null-empty") && value === "") value = null;
    if (value === "" && !el.hasAttribute("data-null-empty") && !el.hasAttribute("data-keep-empty")) continue;
    params[el.name] = value;
  }
  const picker = form.querySelector("[data-preset-picker]");
  if (picker && !picker.querySelector('input[name="agents"]:checked')) throw new Error("Select at least one member preset.");
  if (picker && params.agents === undefined) params.agents = [];
  const tools = form.querySelector("[data-tool-set]");
  const override = form.querySelector("[data-override-tools]");
  if (tools && (!override || override.checked)) {
    const checked = [...tools.querySelectorAll("[data-tool]:checked")].map((input) => input.value);
    const extra = tools.querySelector("[data-extra-tools]").value.split(",").map(id => id.trim()).filter(Boolean);
    params.tools = [...new Set([...checked, ...extra])];
  }
  if (form.matches("[data-clerk-config]")) params.same_as_jaxon = form.elements.same_as_jaxon.checked;
  if (form.dataset.kind === "mcp-server") {
    params.enabled = form.elements.enabled.checked;
    if (params.transport === "stdio") {
      const input = form.elements.args;
      if (params.action === "add" || input.value !== input.defaultValue) {
        params.args = input.value === "" ? [] : input.value.split("\n");
      } else delete params.args;
    }
  }
  if (form.dataset.kind === "agent-settings") {
    if (form.elements.connection.value === form.elements.connection.dataset.original) delete params.connection;
    const policy = form.elements.namedItem("session_switch");
    if (policy && policy.value !== policy.dataset.original) params.session_switch = policy.value || null;
    else delete params.session_switch;
    let settings;
    try { settings = JSON.parse(form.dataset.settings || "{}"); } catch { settings = {}; }
    const setOrDelete = (key, value) => { if (value) settings[key] = value; else delete settings[key]; };
    setOrDelete("defaultProvider", params.provider);
    setOrDelete("defaultModel", params.model);
    setOrDelete("defaultThinkingLevel", params.thinking);
    settings.defaultTools = params.tools;
    const compactionFields = {
      compaction_reserve: ["reserveTokens", "Context reserve"],
      compaction_keep_recent: ["keepRecentTokens", "Recent history to keep"],
    };
    if (form.elements.namedItem("compaction_enabled")) {
      const compaction = {...settings.compaction};
      if (params.compaction_enabled === undefined) delete compaction.enabled;
      else if (params.compaction_enabled === "true" || params.compaction_enabled === "false")
        compaction.enabled = params.compaction_enabled === "true";
      else throw new Error("Choose a valid automatic compaction setting.");
      delete params.compaction_enabled;
      for (const [field, [key, label]] of Object.entries(compactionFields)) {
        const raw = params[field];
        if (raw === undefined) delete compaction[key];
        else {
          const value = Number(raw);
          if (!Number.isSafeInteger(value) || value < 0) throw new Error(label + " must be a non-negative safe integer.");
          compaction[key] = value;
        }
        delete params[field];
      }
      if (Object.keys(compaction).length) settings.compaction = compaction;
      else delete settings.compaction;
    }
    params.patch = {"settings.json": JSON.stringify(settings, null, 2) + "\n"};
    for (const key of ["provider", "model", "thinking", "tools"]) delete params[key];
    if (Object.hasOwn(params, "session_switch")) {
      const { session_switch, ...rest } = params;
      if (agentSettingsDefaults.get(form) === JSON.stringify(rest))
        return { name: params.name, expected_rev: params.expected_rev, session_switch };
    }
  } else if (form.dataset.kind === "agent-instructions") {
    params.patch = {"APPEND_SYSTEM.md": String(params.instructions || "")};
    delete params.instructions;
  } else if (form.dataset.kind === "station-add-member") {
    if (!params.member_preset) throw new Error("Choose an installed member preset");
    params.agents.push(params.member_preset);
    delete params.member_preset;
  } else if (form.dataset.kind === "reply-confirm") {
    params.answer = {confirm: form.dataset.answer === "true"};
  } else if (form.dataset.kind === "reply-select") {
    params.answer = {select_index: Number(params.select_index)};
    delete params.select_index;
  } else if (form.dataset.kind === "reply-text") {
    params.answer = {text: params.text};
    delete params.text;
  } else if (form.dataset.kind === "flow-response") {
    params.answer = String(params.answer ?? "");
  } else if (form.dataset.op === "session_send") {
    const resolve = form.elements.resolve_unknown;
    if (resolve?.checked) {
      const turn = form.elements.unknown_turn_id?.value;
      if (turn) params.resolve_unknown_turn = {turn_id: turn, action: "retry"};
    }
  }
  if (form.dataset.op === "connection_create") {
    const type = params.connection_kind;
    delete params.connection_kind;
    if (type === "native") {
      const { harness, ...native } = params;
      return { ...native, kind: harness };
    }
    const [kind, id] = form.querySelector("[data-provider-picker]:enabled").value.split(":");
    params.method = kind === "oauth" ? "oauth" : "api_key";
    if (kind === "custom") {
      params.custom = true;
      params.protocol = id;
    } else {
      params.provider = id;
    }
  }
  return params;
}
for (const picker of document.querySelectorAll("[data-preset-picker]")) {
  const boxes = [...picker.querySelectorAll('input[name="agents"]')];
  const summary = picker.querySelector("[data-preset-summary]");
  const update = () => {
    const chosen = boxes.filter(box => box.checked).map(box => box.value);
    if (summary) summary.textContent = chosen.length ? chosen.length + " selected: " + chosen.join(", ") : "No presets selected";
  };
  picker.addEventListener("change", update);
  update();
}
for (const block of document.querySelectorAll("[data-model-fields]")) {
  const catalog = JSON.parse(block.dataset.catalog);
  const form = block.closest("form");
  const { connection, provider, model } = form.elements;
  const choices = block.querySelector("[data-model-picker]");
  const modelField = block.querySelector("[data-manual-model]");
  const modelInput = block.querySelector("[data-model-input]");
  const picker = block.querySelector("[data-preset-provider]");
  const custom = block.querySelector("[data-manual-provider]");
  function suggestModels() {
    const ids = Object.hasOwn(catalog, provider.value) ? catalog[provider.value] : [];
    const manual = model.value !== "" && !ids.includes(model.value);
    // Option indices distinguish the custom action from every possible model ID.
    choices.replaceChildren(new Option("Use default model", ""), ...ids.map(id => new Option(id, id)), new Option("Enter custom model ID…", ""));
    if (manual) choices.selectedIndex = choices.options.length - 1;
    else choices.value = model.value;
    modelField.hidden = !manual;
    modelInput.value = manual ? model.value : "";
    modelInput.required = manual;
  }
  choices.addEventListener("change", () => {
    const manual = choices.selectedIndex === choices.options.length - 1;
    modelField.hidden = !manual;
    modelInput.required = manual;
    model.value = manual ? modelInput.value.trim() : choices.value;
    if (manual) modelInput.focus();
  });
  modelInput.addEventListener("input", () => { model.value = modelInput.value.trim(); });
  function chooseConnection() {
    const selected = connection.selectedOptions[0];
    const id = selected?.dataset.provider;
    const native = selected?.hasAttribute("data-native");
    picker.disabled = Boolean(id);
    picker.closest("label").hidden = native;
    if (id) {
      if (id !== provider.value) model.value = selected.dataset.model || "";
      else if (!model.value) model.value = selected.dataset.model || "";
      picker.value = id;
      provider.value = id;
    }
    custom.hidden = native || picker.value !== ":custom";
    suggestModels();
  }
  connection.addEventListener("change", chooseConnection);
  picker.addEventListener("change", () => {
    custom.hidden = picker.value !== ":custom";
    provider.value = custom.hidden ? picker.value : "";
    model.value = "";
    suggestModels();
    if (!custom.hidden) provider.focus();
  });
  provider.addEventListener("input", suggestModels);
  chooseConnection();
}
for (const form of document.querySelectorAll('form[data-kind="agent-settings"]')) {
  // A policy-only edit must not pin model or tool defaults populated by the editor.
  try {
    const { session_switch, ...rest } = paramsFor(form);
    agentSettingsDefaults.set(form, JSON.stringify(rest));
  } catch { /* Invalid fields will be reported on submit. */ }
}
for (const form of document.querySelectorAll('form[data-kind="mcp-server"]')) {
  const transport = form.elements.transport;
  function showTransport() {
    for (const fields of form.querySelectorAll("[data-transport]")) {
      fields.hidden = fields.disabled = fields.dataset.transport !== transport.value;
    }
  }
  transport.addEventListener("change", showTransport);
  showTransport();
  window.addEventListener("pageshow", showTransport);
}
for (const toggle of document.querySelectorAll("[data-override-tools]")) {
  const panel = toggle.form.querySelector("[data-duplicate-tools]");
  const update = () => { panel.hidden = !toggle.checked; };
  toggle.addEventListener("change", update);
  update();
}
for (const form of document.querySelectorAll('form[data-op="connection_create"]')) {
  const output = form.querySelector("[data-native-status]");
  const states = JSON.parse(output.dataset.states);
  const path = form.elements.executable_path;
  const harness = form.querySelector("[data-native-harness]");
  const model = form.querySelector("[data-native-models]");
  const refresh = form.querySelector("[data-native-refresh]");
  const catalogStatus = form.querySelector("[data-native-catalog-status]");
  let models = JSON.parse(form.querySelector("[data-native-catalog]").dataset.nativeCatalog);
  let detectAttempt = 0;
  const refreshError = "Model list refresh failed. Using the last available list.";
  function setModels(select, reset = false) {
    const kind = select === model ? harness.value : select.dataset.nativeModels;
    const rows = models?.[kind];
    if (!rows) return;
    const selected = reset ? "" : select.value;
    select.replaceChildren(new Option("Use harness default", ""));
    for (const row of rows) {
      const candidate = row.selectability !== "executable";
      const option = new Option(row.name + (candidate ? " — Not selectable by this harness path" : ""), row.id);
      option.disabled = candidate;
      select.add(option);
    }
    if (selected && !rows.some(row => row.id === selected)) {
      const unavailable = new Option(selected + " — Unavailable in current list", selected);
      unavailable.disabled = true;
      select.add(unavailable);
    }
    select.value = selected;
  }
  function adoptCatalog(result) {
    models = result.harnesses;
    for (const select of document.querySelectorAll("[data-native-models]")) setModels(select);
    catalogStatus.textContent = result.status.last_error ? refreshError : "";
  }
  function showProviderFields() {
    const kind = form.elements.connection_kind.value;
    for (const group of form.querySelectorAll("[data-connection-kind]")) {
      group.disabled = group.hidden = group.dataset.connectionKind !== kind;
    }
    const selected = form.querySelector("[data-provider-picker]:enabled")?.value;
    for (const group of form.querySelectorAll("fieldset[data-for]")) {
      const active = (kind === "native" || Boolean(selected)) && group.dataset.for.split(" ").includes(kind) &&
        (!group.dataset.providerFields || group.dataset.providerFields === selected);
      group.disabled = group.hidden = !active;
      if (group.dataset.providerFields) for (const input of group.querySelectorAll("input")) input.disabled = !active;
    }
    form.querySelector('fieldset[data-for="oauth api custom"].conn-submit button').textContent =
      kind === "oauth" ? "Continue to sign in" : "Verify and save";
  }
  async function detect() {
    if (form.elements.connection_kind.value !== "native") return;
    const kind = harness.value;
    const attempt = ++detectAttempt;
    output.textContent = states.checking;
    try {
      const result = await api("connection_detect", { kind, executable_path: path.value || null });
      if (attempt === detectAttempt) output.textContent = states[result.check_state] ?? states.unavailable;
    } catch (error) {
      if (attempt === detectAttempt) { output.textContent = states.unavailable; toast(error.message, true); }
    }
  }
  path.addEventListener("input", () => { detectAttempt++; output.textContent = states.never_checked; });
  form.querySelector("[data-native-detect]").addEventListener("click", detect);
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try { adoptCatalog(await api("native_model_catalog_refresh", {})); }
    catch { catalogStatus.textContent = refreshError; }
    finally { refresh.disabled = false; }
  });
  harness.addEventListener("change", () => {
    path.value = "";
    detectAttempt++;
    output.textContent = states.never_checked;
    setModels(model, true);
    void detect();
  });
  form.addEventListener("change", event => {
    if (!event.target.matches('[name="connection_kind"], [data-provider-picker]')) return;
    for (const input of form.querySelectorAll("[data-for] input, [data-for] textarea")) input.value = "";
    detectAttempt++;
    output.textContent = states.never_checked;
    showProviderFields();
    if (!path.value && event.target.matches('[name="connection_kind"]')) void detect();
  });
  showProviderFields();
  fetch("/api/native-model-catalog").then(response => {
    if (!response.ok) throw new Error("Unable to read model catalog");
    return response.json();
  }).then(adoptCatalog).catch(() => {});
  window.addEventListener("pageshow", showProviderFields);
}
for (const button of document.querySelectorAll("[data-terms-open], [data-terms-close]")) {
  button.addEventListener("click", () => {
    const dialog = button.closest("[data-native-connection]").querySelector("dialog");
    if (button.hasAttribute("data-terms-open")) dialog.showModal();
    else dialog.close();
  });
}
for (const input of document.querySelectorAll('form[data-op="session_send"] textarea[name="prompt"]')) {
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey) {
      event.preventDefault();
      if (!input.readOnly) {
        input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
        input.dispatchEvent(new Event("input", {bubbles:true}));
      }
      return;
    }
    if (event.shiftKey) return;
    event.preventDefault();
    const submit = input.form.querySelector('button[type="submit"]');
    if (submit && !submit.disabled) input.form.requestSubmit(submit);
  });
}

for (const form of document.querySelectorAll('form[data-kind="agent-source-apply"]')) {
  const panel = form.closest("#agent-sessions");
  const selectAll = panel?.querySelector("[data-source-select-all]");
  const boxes = [...(panel?.querySelectorAll('input[name="apply_to_sessions"]') ?? [])];
  const sync = () => {
    if (!selectAll) return;
    const selected = boxes.filter(box => box.checked).length;
    selectAll.checked = boxes.length > 0 && selected === boxes.length;
    selectAll.indeterminate = selected > 0 && selected < boxes.length;
  };
  selectAll?.addEventListener("change", () => { for (const box of boxes) box.checked = selectAll.checked; sync(); });
  for (const box of boxes) box.addEventListener("change", sync);
  sync();
}

function showSourceApplyResults(form, result) {
  const panel = form.closest("#agent-sessions");
  const change = result?.switch;
  if (!panel || !change) return;
  for (const cell of panel.querySelectorAll("[data-source-result]")) cell.replaceChildren();
  for (const outcome of change.results ?? []) {
    const cell = panel.querySelector('[data-source-result="' + outcome.session_id + '"]');
    if (!cell) continue;
    const detail = [outcome.path, outcome.reason, outcome.error_code].filter(Boolean).join(" · ");
    const state = el("span", {className: "badge " + outcome.state, text: outcome.state});
    cell.classList.toggle("warning", outcome.state === "rejected");
    cell.replaceChildren(state, document.createTextNode(detail ? " " + detail : ""));
    if (outcome.console_url) {
      const link = el("a", {text: "Open Connections", attrs: {href: outcome.console_url}});
      cell.append(document.createTextNode(" · "), link);
    }
  }
  const counts = Object.entries(change.summary ?? {}).filter(([, count]) => count).map(([state, count]) => count + " " + state).join(" · ");
  toast("Source " + change.target.preset_revision + ": " + (counts || "no sessions selected") + (change.truncated ? " · additional results omitted" : ""), (change.summary?.rejected ?? 0) > 0);
}

for (const picker of document.querySelectorAll("[data-coordination-mode]")) {
  const sync = () => {
    for (const preview of picker.form.querySelectorAll("[data-coordination-for]"))
      preview.hidden = preview.dataset.coordinationFor !== picker.value;
  };
  picker.addEventListener("change", sync);
  window.addEventListener("pageshow", sync);
  sync();
}

document.addEventListener("submit", async event => {
  const form = event.target.closest("form[data-op]");
  if (!form) return;
  event.preventDefault();
  if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) return;
  const operation = form.dataset.op;
  const buttons = [...form.querySelectorAll('button[type="submit"]')];
  let params;
  try { params = paramsFor(form); } catch (e) { toast(e.message, true); return; }
  if (form.dataset.kind === "station-coordination") {
    const { station, expected_rev, ...coordination } = params;
    params = { station, expected_rev, coordination };
  } else if (form.dataset.kind === "station-prompt-review") {
    const { station, expected_rev, enabled } = params;
    params = { station, expected_rev, prompt_review: { enabled: enabled === "on" } };
  }
  if (operation === "station_duplicate") {
    const mappings = [...form.querySelectorAll("[data-agent-map-source]")].map(select => [select.dataset.agentMapSource, select.value]).filter(([, value]) => value);
    if (mappings.length) params.agent_map = Object.fromEntries(mappings);
    else delete params.agent_map;
  }
  if (form.dataset.kind === "agent-source-apply") {
    if (params.apply_scope === "selected") {
      const selected = [...(form.closest("#agent-sessions")?.querySelectorAll('input[name="apply_to_sessions"]:checked') ?? [])].map(input => input.value);
      if (!selected.length) { toast("Select at least one session on this page.", true); return; }
      params.apply_to_sessions = selected;
    } else params.apply_to_sessions = "all";
    delete params.apply_scope;
  }
  const requestError = form.matches("[data-session-chat]") ? document.getElementById("session-request-error") : null;
  if (requestError) {
    requestError.hidden = true;
    const key = JSON.stringify(params);
    let retry = chatRequests.get(form);
    if (retry?.key !== key) { retry = { key, id: crypto.randomUUID() }; chatRequests.set(form, retry); }
    params.client_request_id = retry.id;
  }
  buttons.forEach(b => { b.disabled = true; });
  if (operation === "mcp_auth_set" || form.dataset.kind === "flow-response") {
    for (const el of form.elements) if (el.name === "answer" || el.name === "content" || el.name === "json") el.value = "";
  }
  try {
    const result = await api(operation, params);
    if (operation === "connection_confirm_terms" && !result.enabled) {
      await api("connection_update", { connection_id: params.connection_id, enabled: true });
    }
    if (operation === "connection_create" && params.kind && result.connection_id) {
      const id = encodeURIComponent(result.connection_id);
      window.location.assign("/connections?connection=" + id + "#" + id);
      return;
    }
    if (form.dataset.kind === "agent-source-apply") { showSourceApplyResults(form, result); return; }
    if (operation === "connection_create" || operation === "connection_relogin") {
      const id = resultValue(result, "flow_id");
      if (id) {
        const apiKey = (resultValue(result, "method") || params.method) === "api_key";
        window.location.assign((apiKey ? "/connections?result=" : "/flows/") + encodeURIComponent(id));
        return;
      }
    }
    const publishMessage = operation === "station_update" ? ({
      now: "Published; next activation will use this revision",
      switched: "Published and switched the active revision",
      queued: "Published; changes queued until the Station can switch",
      no_change: "Published; no changes from the effective revision",
    })[result?.takes_effect] : undefined;
    if (form.dataset.kind === "flow-response") toast("Response submitted");
    else if (operation === "board_write" && result.warning?.code === "BOARD_SOFT_LIMIT") toast(result.warning.message);
    else toast(publishMessage || "Operation completed");
    if (operation === "board_write") form.dispatchEvent(new CustomEvent("board-saved", { detail: { content: params.content, version: result.version, expected: params.expected_version } }));
    const redirect = redirectFor(form, result);
    if (redirect) { window.location.assign(redirect); return; }
    if (form.dataset.success !== "none" && form.dataset.kind !== "flow-response") {
      if (publishMessage) try { sessionStorage.setItem(stationPublishNotice, publishMessage); } catch {}
      window.location.reload();
    }
    chatRequests.delete(form);
    if (form.dataset.reset) {
      for (const name of form.dataset.reset.split(/\s+/)) {
        const el = form.elements[name];
        if (el) el.value = "";
      }
    }
    document.dispatchEvent(new CustomEvent("console-operation", {detail: {operation, result, sessionId: params.session_id}}));
  } catch (e) {
    if (requestError && window.JaxonChat) {
      window.JaxonChat.paintError(requestError, e.code);
      return;
    }
    if (operation === "board_write" && e.code === "BOARD_VERSION_CONFLICT") {
      form.dispatchEvent(new CustomEvent("board-conflict", { detail: { expected: params.expected_version } }));
      return;
    }
    toast((e.code ? e.code + ": " : "") + e.message, true);
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
});

function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = String(options.text);
  for (const [key, value] of Object.entries(options.attrs || {})) node.setAttribute(key, String(value));
  for (const child of children) node.append(child);
  return node;
}
for (const panel of document.querySelectorAll("[data-resources]")) {
  const name = panel.dataset.resources;
  const status = panel.querySelector("[data-resource-status]");
  const sourceControl = panel.querySelector("[data-source]");
  const source = panel.dataset.cloneSource;
  const directory = panel.querySelector("[data-skill-directory]");
  let pending = false;
  let saving = false;
  let inventory = { revision: panel.dataset.revision, source_revision: panel.dataset.sourceRevision };

  async function refresh() {
    if (pending || (!directory && !source)) return;
    pending = true;
    try {
      const response = await fetch("/agents/" + encodeURIComponent(name) + "/resources" + window.location.search);
      if (!response.ok) throw new Error("Could not refresh resources (" + response.status + ")");
      const data = await response.json();
      inventory = data;
      if (status.dataset.error) { status.textContent = ""; delete status.dataset.error; }
      if (directory) directory.value = data.directory;
      for (const [id, html] of Object.entries(data.regions)) replaceLiveRegion(document.getElementById(id), html);
    } catch (error) {
      status.textContent = error.message; status.dataset.error = "1";
    } finally { pending = false; }
  }
  panel.querySelector("[data-refresh]")?.addEventListener("click", refresh);
  panel.querySelector("[data-copy-location]")?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(directory.value); status.textContent = "Directory path copied."; }
    catch { directory.focus(); directory.select(); status.textContent = "Path selected. Press Ctrl+C to copy."; }
  });
  panel.addEventListener("click", async event => {
    const button = event.target.closest("button[data-kind]");
    if (!button || !source || !inventory.source_revision || saving || pending) return;
    saving = true; sourceControl.disabled = true; button.disabled = true;
    const item = button.dataset.item;
    try {
      const result = await api("agent_resource_clone", {name, source, kind:button.dataset.kind, item,
        source_revision:inventory.source_revision, expected_rev:inventory.revision});
      status.textContent = result.status === "exists" ? item + " · Already exists" : item + " cloned to " + name + ".";
      delete status.dataset.error;
    } catch (error) { status.textContent = error.message; }
    finally { await refresh(); sourceControl.disabled = false; button.disabled = false; saving = false; }
  });
  if (source || directory) window.setInterval(() => { if (!saving) void refresh(); }, 10000);
}

function hiddenInput(name, value) {
  return el("input", {attrs: {type: "hidden", name, value: value ?? ""}});
}
function badgeNode(status) {
  return el("span", {className: "badge " + String(status || "unknown").toLowerCase().replace(/[^a-z0-9_-]/g, ""), text: status || "unknown"});
}
function emptyNode(text) { return el("p", {className: "empty", text}); }

function fragment(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}
const regionSnapshots = new WeakMap();
function replaceLiveRegion(target, html) {
  if (!target || regionSnapshots.get(target) === html) return;
  regionSnapshots.set(target, html);
  const next = fragment(html);
  if (next.childNodes.length === target.childNodes.length && [...next.childNodes].every((node, i) => node.isEqualNode(target.childNodes[i]))) return;
  const active = document.activeElement;
  const href = active?.matches("a") && target.contains(active) && active.getAttribute("href");
  const previousSummaries = [...target.querySelectorAll("details > summary")];
  [...next.querySelectorAll("details > summary")].forEach((summary, i) => {
    const previous = previousSummaries[i];
    if (previous?.parentElement.open && previous.textContent === summary.textContent) summary.parentElement.open = true;
  });
  let focus = href && [...next.querySelectorAll("a")].find(node => node.getAttribute("href") === href);
  // Keep unanswered login forms in place across updates to other prompts.
  const forms = [...target.querySelectorAll(".flow-prompt")];
  for (const form of next.querySelectorAll(".flow-prompt")) {
    const previous = forms.find(node => node.isEqualNode(form));
    if (!previous) continue;
    if (previous.contains(active)) focus = active;
    form.replaceWith(previous);
  }
  target.replaceChildren(next);
  focus?.focus?.({preventScroll:true});
}

const liveStation = document.querySelector("[data-station-live]");
if (liveStation) {
  const id = liveStation.dataset.stationLive;
  const connection = liveStation.querySelector("[data-station-connection]");
  const boards = document.getElementById("station-board-content");
  const boardDraftKey = id => "jaxon-board-draft:" + id;
  const selectedKey = owner => "jaxon-board-selected:" + id + ":" + owner;
  const storageGet = key => { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } };
  const storageSet = (key, value) => { try {
    if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {} };
  const editorFields = node => ({ area: node.querySelector("textarea"), version: node.querySelector("[name=expected_version]") });
  function bindBoard(node) {
    const {area, version} = editorFields(node);
    const key = boardDraftKey(node.dataset.board === "master" ? id + ":master" : node.dataset.board);
    const content = node.querySelector("[data-board-content]");
    const draw = () => content.replaceChildren(renderMarkdown(area.defaultValue || "No board content yet."));
    draw();
    const stored = storageGet(key);
    if (stored) { area.value = stored.content; version.value = stored.version; }
    const stale = node.querySelector("[data-board-stale]");
    const conflict = node.querySelector("[data-board-conflict]");
    conflict.hidden = !stored?.conflict;
    const unsaved = node.querySelector("[data-board-unsaved]");
    const save = () => {
      const dirty = area.value !== area.defaultValue || Number(version.value) < Number(node.dataset.version);
      stale.hidden = Number(version.value) >= Number(node.dataset.version);
      unsaved.hidden = !dirty;
      area.closest("details").classList.toggle("board-dirty", dirty);
      storageSet(key, dirty ? { content: area.value, version: Number(version.value), conflict: !conflict.hidden } : null);
    };
    if (stored) area.closest("details").open = true;
    save();
    area.addEventListener("input", save);
    node.querySelector("[data-board-load]").onclick = () => {
      area.value = area.defaultValue;
      version.value = node.dataset.version;
      conflict.hidden = true;
      save();
    };
    const activeBoard = () => boards.querySelector('[data-board="' + CSS.escape(node.dataset.board) + '"]');
    const boardForm = node.querySelector('[data-op="board_write"]');
    boardForm.addEventListener("board-conflict", event => {
      const current = storageGet(key);
      if (!current || current.version !== event.detail.expected) return;
      const active = activeBoard();
      if (active && active !== node) {
        active.querySelector('[data-op="board_write"]').dispatchEvent(new CustomEvent("board-conflict", { detail:event.detail }));
      } else if (active) {
        conflict.hidden = false;
        save();
      } else storageSet(key, { ...current, conflict: true });
    });
    boardForm.addEventListener("board-saved", event => {
      const { version: saved, content: text, expected } = event.detail;
      const active = activeBoard();
      if (active && active !== node) {
        active.querySelector('[data-op="board_write"]').dispatchEvent(new CustomEvent("board-saved", { detail:event.detail }));
        return;
      }
      const current = storageGet(key);
      if (current && current.version !== expected) return;
      const committed = text.replace(/\r\n?/g, "\n");
      const draft = current?.content ?? committed;
      if (!active) {
        storageSet(key, draft === committed ? null : {content:draft, version:saved});
        return;
      }
      if (saved >= Number(node.dataset.version)) {
        area.defaultValue = committed;
        node.dataset.version = saved;
        draw();
      }
      area.value = draft === committed ? area.defaultValue : draft;
      version.value = draft === committed ? node.dataset.version : saved;
      conflict.hidden = true;
      save();
    });
  }
  const boardMeasure = boards ? document.createElement("canvas").getContext("2d") : null;
  function fitBoardSelect(select) {
    if (!select.offsetWidth || !boardMeasure) return;
    const style = getComputedStyle(select);
    boardMeasure.font = style.font || style.fontSize + " " + style.fontFamily;
    const budget = select.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) - 28;
    for (const option of select.options) {
      const {topic, suffix} = option.dataset;
      const points = Array.from(topic);
      let label = topic + suffix;
      while (points.length && boardMeasure.measureText(label).width > budget) {
        points.pop();
        label = points.length ? points.join("").trimEnd() + "…" + suffix : suffix.trim();
      }
      if (option.textContent !== label) option.textContent = label;
    }
  }
  if (boards && window.ResizeObserver) {
    new ResizeObserver(() => boards.querySelectorAll(".board-select").forEach(fitBoardSelect)).observe(boards);
  }
  function setupRole(role) {
    const options = [...role.querySelectorAll("template[data-board-option]")];
    if (!options.length) return;
    const key = selectedKey(role.dataset.boardRole), nav = role.querySelector(".board-tabs");
    const target = role.querySelector(".board-selected");
    const select = el("select", { attrs:{"aria-label":"Session board"} });
    const pageSize = 8;
    let index = Math.max(0, options.findIndex(item => item.dataset.boardOption === storageGet(key)));
    const hash = options.findIndex(item => "#board-" + item.dataset.boardOption === location.hash);
    if (!storageGet(key) && hash >= 0) index = hash;
    function paint(i) {
      index = i;
      const item = options[i], start = Math.floor(i / pageSize) * pageSize;
      storageSet(key, item.dataset.boardOption);
      const view = item.content.cloneNode(true);
      const node = view.querySelector("[data-board]");
      node.open = true;
      target.setAttribute("role", "tabpanel");
      target.setAttribute("aria-labelledby", "board-tab-" + item.dataset.boardOption);
      target.replaceChildren(view);
      bindBoard(node);
      nav.replaceChildren();
      select.replaceChildren();
      for (let j = start; j < Math.min(start + pageSize, options.length); j++) {
        const row = options[j];
        const suffix = " (" + row.dataset.shortId + ")";
        const label = row.dataset.topic + suffix;
        const button = el("button", {text:label, attrs:{type:"button", role:"tab", "aria-selected":j === i, tabindex:j === i ? 0 : -1,
          id:"board-tab-" + row.dataset.boardOption, "aria-controls":"board-" + row.dataset.boardOption}});
        button.onclick = () => choose(j);
        nav.append(button);
        const option = el("option", {text:label, attrs:{value:j, title:label}});
        option.dataset.topic = row.dataset.topic;
        option.dataset.suffix = suffix;
        select.append(option);
      }
      select.value = String(i);
      const pager = el("div", {className:"board-session-pages"});
      if (start > 0) pager.append(pageButton("Previous", start - pageSize));
      if (start + pageSize < options.length) pager.append(pageButton("Next", start + pageSize));
      nav.after(select, pager);
      fitBoardSelect(select);
      role.querySelectorAll(".board-session-pages").forEach(node => { if (node !== pager) node.remove(); });
    }
    function choose(i) {
      paint(i);
      (select.offsetWidth ? select : nav.querySelector('[aria-selected="true"]')).focus();
    }
    nav.onkeydown = event => {
      const i = ({ArrowDown:Math.min(options.length - 1, index + 1), ArrowUp:Math.max(0, index - 1), Home:0, End:options.length - 1})[event.key];
      if (!Number.isInteger(i)) return;
      event.preventDefault(); choose(i);
    };
    function pageButton(label, i) {
      const button = el("button", {text:label, attrs:{type:"button"}});
      button.onclick = () => choose(i);
      return button;
    }
    select.className = "board-select";
    select.onchange = () => paint(Number(select.value));
    paint(index);
  }
  function mountBoards() {
    boards?.querySelectorAll("[data-board-list] > [data-board]").forEach(bindBoard);
    boards?.querySelectorAll("[data-board-role]").forEach(setupRole);
  }
  function refreshBoards(html) {
    if (!boards || regionSnapshots.get(boards) === html) return;
    regionSnapshots.set(boards, html);
    const next = fragment(html);
    const list = boards.querySelector("[data-board-list]");
    const newList = next.querySelector("[data-board-list]");
    const visible = new Map([...list.children].map(node => [node.dataset.boardRole ?? node.dataset.board, node]));
    const snapshots = new Map();
    Array.from(newList.children).forEach((node, i) => {
      const key = node.dataset.boardRole ?? node.dataset.board;
      const old = visible.get(key);
      snapshots.set(key, node.outerHTML);
      visible.delete(key);
      if (old && boardSnapshots.get(key) === node.outerHTML) {
        if (list.children[i] !== old) list.insertBefore(old, list.children[i] || null);
        return;
      }
      const focused = old?.contains(document.activeElement) ? document.activeElement : null;
      const sel = focused?.tagName === "TEXTAREA" ? [focused.selectionStart, focused.selectionEnd] : null;
      if (old) old.remove();
      list.insertBefore(node, list.children[i] || null);
      if (node.matches("[data-board-role]")) setupRole(node);
      else if (node.matches("[data-board]")) { node.open = old?.open || false; bindBoard(node); }
      if (sel) {
        const oldBoard = focused.closest("[data-board]");
        const area = node.querySelector('[data-board="' + CSS.escape(oldBoard.dataset.board) + '"] textarea') ??
          (node.dataset.board === oldBoard.dataset.board ? node.querySelector("textarea") : null);
        if (area) { area.closest("details").open = true; area.focus({preventScroll:true}); area.setSelectionRange(...sel); }
      }
    });
    for (const node of visible.values()) node.remove();
    boardSnapshots = snapshots;
    const nav = boards.querySelector(":scope > .pagination"), nextNav = next.querySelector(".pagination");
    if (nav && nextNav && !nav.isEqualNode(nextNav)) nav.replaceWith(nextNav);
  }
  let boardSnapshots = new Map([...(boards?.querySelector("[data-board-list]")?.children ?? [])]
    .map(node => [node.dataset.boardRole ?? node.dataset.board, node.outerHTML]));
  mountBoards();
  const source = new EventSource("/stations/" + encodeURIComponent(id) + "/events" + window.location.search);
  source.addEventListener("station", event => {
    const regions = JSON.parse(event.data);
    if (connection.textContent !== "Live updates connected.") connection.textContent = "Live updates connected.";
    for (const [id, html] of Object.entries(regions)) {
      if (id === "station-board-content") refreshBoards(html);
      else replaceLiveRegion(document.getElementById(id), html);
    }
  });
  source.onerror = () => { connection.textContent = "Live updates disconnected; reconnecting…"; };
  source.addEventListener("console_error", e => { connection.textContent = JSON.parse(e.data).message; });
}

if (document.body.dataset.page === "dashboard") {
  const source = new EventSource("/events" + window.location.search);
  const state = document.getElementById("sse-state");
  const target = document.getElementById("dashboard-content");
  source.addEventListener("snapshot", event => {
    const { content } = JSON.parse(event.data);
    state.textContent = "Live · updated " + new Date().toLocaleTimeString();
    replaceLiveRegion(target, content);
  });
  source.onerror = () => { state.textContent = "Live updates reconnecting…"; };
}

const flowRoot = document.getElementById("flow-root");
function openLinkedDetails() {
  const card = document.getElementById(window.location.hash.slice(1));
  if (card?.matches("details")) {
    card.open = true;
    card.querySelector("[data-connection-primary]")?.focus();
  }
}
openLinkedDetails();
window.addEventListener("hashchange", openLinkedDetails);
const pendingFlow = document.querySelector("[data-pending-flow]");
if (flowRoot || pendingFlow) {
  const id = flowRoot?.dataset.flowId || pendingFlow.dataset.pendingFlow;
  const resultUrl = "/connections?result=" + encodeURIComponent(id);
  const flowUrl = "/flows/" + encodeURIComponent(id);
  const source = new EventSource(flowUrl + "/events" + (flowRoot ? window.location.search : ""));
  const navigate = url => { source.close(); window.location.replace(url); };
  source.addEventListener("flow", event => {
    let flow; try { flow = JSON.parse(event.data); } catch { return; }
    if (flow.status !== "running") { navigate(resultUrl); return; }
    if (pendingFlow) {
      if (flow.hasPrompts) navigate(flowUrl);
      return;
    }
    for (const [id, html] of Object.entries(flow.regions)) replaceLiveRegion(document.getElementById(id), html);
  });
  source.addEventListener("console_error", event => {
    let error; try { error = JSON.parse(event.data); } catch { return; }
    if (error.code === "LOGIN_FLOW_NOT_FOUND") navigate(resultUrl);
  });
}

function renderPending(pending, session, target) {
  const signature = JSON.stringify(pending || null);
  if (target.dataset.signature === signature) return;
  target.dataset.signature = signature;
  target.replaceChildren();
  if (!pending) { target.append(emptyNode("No blocking prompt.")); return; }
  const base = form => { form.append(hiddenInput("session_id", session), hiddenInput("request_id", pending.request_id)); return form; };
  const actionForm = kind => el("form", {attrs: {method: "post", action: "/api/op", "data-op": "session_reply", "data-kind": kind, "data-success": "none"}});
  if (pending.kind === "confirm") {
    target.append(el("h3", {text: pending.title || "Confirmation required"}));
    const actions = el("div", {className: "actions"});
    for (const [answer, label, cls] of [["true", "Confirm", ""], ["false", "Reject", "secondary"]]) {
      const form = base(actionForm("reply-confirm")); form.dataset.answer = answer;
      form.append(el("button", {className: cls, text: label, attrs: {type: "submit"}})); actions.append(form);
    } target.append(actions);
  } else if (pending.kind === "select") {
    const form = base(actionForm("reply-select")); form.append(el("h3", {text: pending.title || "Selection required"}));
    const label = el("label", {text: "Zero-based option index"}, [el("input", {attrs: {type: "number", name: "select_index", min: 0, step: 1, required: ""}})]);
    form.append(label, el("button", {text: "Select", attrs: {type: "submit"}})); target.append(form);
  } else {
    const form = base(actionForm("reply-text")); form.append(el("h3", {text: pending.title || "Input required"}));
    const label = el("label", {text: "Response"}, [el("textarea", {attrs: {name: "text", required: ""}})]);
    form.append(label, el("button", {text: "Send response", attrs: {type: "submit"}})); target.append(form);
  }
}
function renderUsage(usage) {
  const target = document.getElementById("session-usage"); target.replaceChildren();
  const grid = el("div", {className: "usage-grid"});
  for (const key of ["current_turn", "session_total", "task_total", ...(usage?.by_origin?.cue ? ["by_origin"] : [])]) grid.append(el("div", {}, [el("h3", {text: key.replaceAll("_", " ")}), el("pre", {text: JSON.stringify(usage?.[key] || {}, null, 2)})]));
  target.append(grid);
}
${THINKING_JS}
${CONVERSATION_HISTORY_JS}
if (document.body.dataset.page === "session") {
  const root = document.getElementById("session-root");
  const id = root.dataset.sessionId;
  const url = "/sessions/" + encodeURIComponent(id);
  const conversation = document.getElementById("conversation");
  const abortsPanel = document.getElementById("session-aborts");
  async function syncAborts(items) {
    if (!abortsPanel || abortsPanel.dataset.aborts === JSON.stringify(items)) return;
    const response = await fetch(url + window.location.search);
    if (!response.ok) throw new Error("Could not load aborts (" + response.status + ")");
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const next = doc.getElementById("session-aborts");
    if (!next) return;
    replaceLiveRegion(abortsPanel, next.innerHTML);
    abortsPanel.hidden = next.hidden;
    abortsPanel.dataset.aborts = next.dataset.aborts;
  }
  const scroll = document.getElementById("session-scroll");
  const history = document.getElementById("session-history");
  const emptyHistory = document.getElementById("session-history-empty");
  const older = document.getElementById("session-older");
  const latest = document.getElementById("session-latest");
  const thinkingToggle = document.getElementById("session-thinking-toggle");
  const thinking = makeThinkingView(id, history, document.getElementById("session-live-thinking"), scroll, updateThinkingToggle);
  function updateThinkingToggle() {
    const blocks = [...thinking.all()];
    thinkingToggle.hidden = !blocks.length;
    const liveThinking = document.getElementById("session-live-thinking");
    emptyHistory.hidden = Boolean(history.firstElementChild || (!liveThinking.hidden && liveThinking.firstElementChild));
    thinkingToggle.textContent = blocks.length && blocks.every(block => block.open)
      ? thinkingToggle.dataset.collapse : thinkingToggle.dataset.expand;
  }
  thinking.decorate(history);
  thinkingToggle.onclick = () => {
    thinking.toggleAll(![...thinking.all()].every(block => block.open));
    updateThinkingToggle();
    recordScrollPosition();
  };
  updateThinkingToggle();
  const cueTurn = conversation.dataset.cueTurn;
  const syncThinking = () => thinking.setActive(!cueTurn && !document.hidden);
  document.addEventListener("visibilitychange", syncThinking);
  window.addEventListener("pagehide", () => thinking.setActive(false));
  window.addEventListener("pageshow", syncThinking);
  syncThinking();
  const historyView = conversationHistory(history, conversation.dataset.cursor, conversation.dataset.before);
  let loadingOlder = false;
  let running = false;
  let refreshQueued = false;
  let lastScrollTop = scroll.scrollTop;
  const atLatest = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2;
  const relativeTop = node => node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  const updateLatestButton = () => { latest.hidden = atLatest(); };
  const recordScrollPosition = () => {
    lastScrollTop = scroll.scrollTop;
    updateLatestButton();
  };
  const jumpToLatest = () => {
    scroll.scrollTop = scroll.scrollHeight;
    recordScrollPosition();
  };
  const updateOlderButton = () => {
    const {before, cursor} = historyView.ticket();
    if (!before && document.activeElement === older) scroll.focus({preventScroll:true});
    older.hidden = !before;
    older.setAttribute("aria-disabled", String(loadingOlder || !cursor));
    older.textContent = !cursor ? "Refreshing history…" : loadingOlder ? "Loading earlier messages…" : "Load earlier messages";
  };
  jumpToLatest();
  latest.onclick = () => { scroll.focus({preventScroll:true}); jumpToLatest(); };
  older.onclick = () => { void loadOlder(); };
  scroll.addEventListener("scroll", () => {
    const top = scroll.scrollTop;
    const movedUp = top < lastScrollTop;
    recordScrollPosition();
    if (movedUp && top <= 40) void loadOlder();
  }, {passive:true});
  // At the very top (or when everything fits) an upward wheel does not emit a scroll event.
  scroll.addEventListener("wheel", event => {
    if (!event.ctrlKey && event.deltaY < 0 && scroll.scrollTop <= 0) void loadOlder();
  }, {passive:true});

  async function loadOlder() {
    const request = historyView.ticket();
    const {before, cursor} = request;
    if (!before || !cursor || loadingOlder) return;
    loadingOlder = true;
    updateOlderButton();
    try {
      const response = await fetch(url + "/history?" + new URLSearchParams({before, ...(cueTurn ? {turn:cueTurn} : {})}));
      if (!response.ok) throw new Error("Could not load earlier messages (" + response.status + ")");
      const page = await response.json();
      if (!historyView.pageCurrent(request)) return;
      if (page.reset) {
        // This anchor is no longer on the current branch. Invalidate any in-flight delta.
        historyView.beginReset();
        if (running) refreshQueued = true;
        else void poll();
        return;
      }
      // Measure after the fetch, so scrolling or live appends during the request are respected.
      const anchor = history.firstElementChild;
      const top = anchor ? relativeTop(anchor) : 0;
      historyView.prepend(page, thinking.decorate(fragment(page.conversation)));
      if (anchor) scroll.scrollTop += relativeTop(anchor) - top;
      thinking.paint();
      if (document.activeElement === older) scroll.focus({preventScroll:true});
      recordScrollPosition();
    } catch (e) {
      if (historyView.pageCurrent(request)) toast(e.message, true);
    } finally {
      loadingOlder = false;
      updateOlderButton();
    }
  }

  function replaceConversation(read, messages, followLatest) {
    const next = thinking.decorate(fragment(messages));
    let anchor, top;
    if (!followLatest) {
      const byId = new Map(Array.from(next.children, node => [node.dataset.entryId, node]));
      const bounds = scroll.getBoundingClientRect();
      for (const node of history.children) {
        if (!byId.has(node.dataset.entryId)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.top >= bounds.bottom) break;
        if (rect.bottom <= bounds.top) continue;
        anchor = byId.get(node.dataset.entryId);
        top = rect.top - bounds.top;
        break;
      }
    }
    historyView.replace(read, next);
    thinking.paint();
    updateOlderButton();
    if (anchor) {
      scroll.scrollTop += relativeTop(anchor) - top;
      recordScrollPosition();
    } else {
      jumpToLatest();
      if (!followLatest) toast("The conversation changed. Showing the latest messages.");
    }
  }

  async function poll() {
    if (running || cueTurn) return;
    running = true;
    const request = historyView.ticket();
    const requestedCursor = request.cursor;
    try {
      const query = requestedCursor ? "?" + new URLSearchParams({after:requestedCursor}) : "";
      const response = await fetch(url + "/live" + query);
      if (!response.ok) throw new Error("Could not load session (" + response.status + ")");
      const { read, screen, conversation: messages } = await response.json();
      if (!historyView.current(request)) return;
      // Don't rely on a scroll event having fired before this response; inspect the viewport now.
      const followLatest = atLatest();
      if (!requestedCursor || read.history_reset) replaceConversation(read, messages, followLatest);
      else {
        historyView.append(read, messages ? thinking.decorate(fragment(messages)) : null);
        if (messages) {
          thinking.paint();
          if (followLatest) jumpToLatest();
          else updateLatestButton();
        }
      }
      const retry = read.turn_progress && read.turn_progress.retry;
      const status = document.getElementById("session-status");
      const statusBadge = badgeNode(read.status);
      if (retry) statusBadge.textContent = "Retrying (" + retry.attempt + "/" + retry.max_attempts + ")…";
      status.replaceChildren(statusBadge);
      const retryText = document.getElementById("session-retry");
      if (retryText) retryText.textContent = retry ? "Native retry backoff: " + retry.delay_ms + " ms" : "";
      const text = (elementId, value) => { const node = document.getElementById(elementId); if (node) node.textContent = value ?? "—"; };
      text("session-turn", read.turn_id); text("session-outcome", read.last_turn_outcome); text("session-leaf", read.leaf_id);
      text("session-error", read.error_code || (read.turn_failure && read.turn_failure.reason) || "—");
      await syncAborts(read.aborts ?? []);
      window.JaxonChat?.renderTurnProjection(document.getElementById("session-turn-projection"), read);
      window.JaxonChat?.renderTurnFailure(document.getElementById("session-failure"), read);
      const queue = document.querySelector("[data-session-queue]");
      if (queue) window.JaxonChat?.renderQueue(queue, id, read.queue ?? []);
      const stop = document.querySelector("[data-session-stop]");
      if (stop) {
        stop.dataset.queued = String(read.queued_turns ?? read.queue?.length ?? 0);
        stop.disabled = !["starting", "running", "stopping", "waiting_input"].includes(read.status);
      }
      const send = document.querySelector('[data-session-chat] [type="submit"]');
      if (send) send.textContent = read.status === "running" ? "Steer" : "Send";
      const unknown = document.querySelector('[name="unknown_turn_id"]'); if (unknown && read.unknown_turn?.turn_id) unknown.value = read.unknown_turn.turn_id;
      const pendingPanel = document.getElementById("pending-prompt");
      if (pendingPanel) {
        pendingPanel.hidden = !read.pending_request;
        renderPending(read.pending_request, id, document.getElementById("pending-body"));
      }
      document.getElementById("terminal-screen").textContent = read.turn_failure
        ? "Terminal output is hidden for the failed turn." : screen.screen || read.screen || "";
      text("terminal-alive", screen.alive ? "Process alive" : "No live process");
      renderUsage(read.usage);
    } catch (e) { toast("Session refresh: " + e.message, true); }
    finally {
      running = false;
      if (refreshQueued) { refreshQueued = false; void poll(); }
    }
  }
  const stop = document.querySelector("[data-session-stop]");
  if (stop) stop.addEventListener("click", async () => {
    const queued = Number(stop.dataset.queued);
    const extra = queued ? " This also cancels " + queued + " queued message" + (queued === 1 ? "" : "s") + "." : "";
    if (stop.disabled || !window.confirm("Interrupt the current turn?" + extra)) return;
    stop.disabled = true;
    try {
      const result = await api("session_interrupt", {session_id:id, client_request_id:crypto.randomUUID()});
      window.JaxonChat?.notify("session_interrupt", id, result);
    } catch (e) { stop.disabled = false; toast(e.message, true); }
  });
  setInterval(() => { if (!document.hidden) void poll(); }, 5000);
  function refreshSession() {
    if (running) refreshQueued = true;
    else void poll();
  }
  document.addEventListener("session-queue", event => { if (event.detail === id) refreshSession(); });
  document.addEventListener("console-operation", event => {
    if (updatesConversation(event.detail.operation) && event.detail.sessionId === id) refreshSession();
  });
}
function markdownHref(value) {
  try {
    const url = new URL(value, window.location.origin);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? value : "";
  } catch { return ""; }
}

function appendMarkdownInline(target, text) {
  const tokens = /(\x60+)([\s\S]+?)\1|\[([^\]]+)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*\n]+)\*|_([^_\n]+)_/g;
  let offset = 0;
  for (let match; (match = tokens.exec(text));) {
    if (match.index > offset) target.append(document.createTextNode(text.slice(offset, match.index)));
    if (match[1]) {
      target.append(el("code", {text:match[2]}));
    } else if (match[3]) {
      const href = markdownHref(match[4]);
      if (!href) {
        target.append(document.createTextNode(match[0]));
      } else {
        const link = el("a", {attrs:{href, ...( /^https?:\/\//i.test(href) ? {target:"_blank", rel:"noopener noreferrer"} : {})}});
        appendMarkdownInline(link, match[3]);
        target.append(link);
      }
    } else if (match[5] || match[6]) {
      const strong = el("strong"); appendMarkdownInline(strong, match[5] || match[6]); target.append(strong);
    } else if (match[7]) {
      const del = el("del"); appendMarkdownInline(del, match[7]); target.append(del);
    } else {
      const emphasis = el("em"); appendMarkdownInline(emphasis, match[8] || match[9]); target.append(emphasis);
    }
    offset = tokens.lastIndex;
  }
  if (offset < text.length) target.append(document.createTextNode(text.slice(offset)));
}

function markdownCells(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim().replace(/\\\|/g, "|"));
}

function markdownTable(lines, index) {
  if (index + 1 >= lines.length || !lines[index].includes("|")) return null;
  const headers = markdownCells(lines[index]);
  const separators = markdownCells(lines[index + 1]);
  if (!headers.length || headers.length !== separators.length || !separators.every(cell => /^:?-{3,}:?$/.test(cell))) return null;
  return {headers, separators};
}

function renderMarkdown(text, depth = 0) {
  const output = document.createDocumentFragment();
  if (depth >= 32) { output.append(document.createTextNode(text)); return output; }
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const startsBlock = index => {
    const line = lines[index] || "";
    return !line.trim() || /^\s*\x60{3}/.test(line) || /^\s{0,3}#{1,6}\s+/.test(line) ||
      /^\s*(?:[-*+]\s+|\d+[.)]\s+|>\s?)/.test(line) || /^\s*(?:\*{3,}|-{3,}|_{3,})\s*$/.test(line) || Boolean(markdownTable(lines, index));
  };
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim()) { i++; continue; }
    const fence = lines[i].match(/^\s*\x60{3}([^\s\x60]*)\s*$/);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !/^\s*\x60{3}\s*$/.test(lines[i])) code.push(lines[i++]);
      if (i < lines.length) i++;
      const codeNode = el("code", {text:code.join("\n") + (code.length ? "\n" : "")});
      if (fence[1]) codeNode.className = "language-" + fence[1].replace(/[^a-z0-9_-]/gi, "");
      output.append(el("pre", {}, [codeNode]));
      continue;
    }
    const heading = lines[i].match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (heading) {
      const node = el("h" + heading[1].length);
      appendMarkdownInline(node, heading[2].replace(/\s+#+\s*$/, ""));
      output.append(node); i++; continue;
    }
    if (/^\s*(?:\*{3,}|-{3,}|_{3,})\s*$/.test(lines[i])) { output.append(el("hr")); i++; continue; }
    const table = markdownTable(lines, i);
    if (table) {
      const node = el("table");
      const head = el("tr");
      for (const value of table.headers) { const cell = el("th"); appendMarkdownInline(cell, value); head.append(cell); }
      node.append(el("thead", {}, [head]));
      const body = el("tbody");
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const values = markdownCells(lines[i++]);
        const row = el("tr");
        for (let column = 0; column < table.headers.length; column++) {
          const cell = el("td"); appendMarkdownInline(cell, values[column] || ""); row.append(cell);
        }
        body.append(row);
      }
      node.append(body); output.append(node); continue;
    }
    const list = lines[i].match(/^\s*([-*+]|\d+[.)])\s+(.+)$/);
    if (list) {
      const ordered = /^\d/.test(list[1]);
      const node = el(ordered ? "ol" : "ul");
      if (ordered && !/^1[.)]$/.test(list[1])) node.start = Number.parseInt(list[1], 10);
      while (i < lines.length) {
        const item = lines[i].match(/^\s*([-*+]|\d+[.)])\s+(.+)$/);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        const row = el("li"); appendMarkdownInline(row, item[2]); node.append(row); i++;
      }
      output.append(node); continue;
    }
    if (/^\s*>\s?/.test(lines[i])) {
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      const node = el("blockquote"); node.append(renderMarkdown(quote.join("\n"), depth + 1)); output.append(node); continue;
    }
    const paragraph = [lines[i++]];
    while (i < lines.length && !startsBlock(i)) paragraph.push(lines[i++]);
    const node = el("p"); appendMarkdownInline(node, paragraph.join("\n")); output.append(node);
  }
  return output;
}
// The shared conversation surface consumes the same Markdown and prompt helpers.
window.JaxonConversation = { renderMarkdown, renderPending, makeThinkingView };
` + ACTIVITY_JS + `\nmountStationActivity();\n`;
