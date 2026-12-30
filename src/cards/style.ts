/**
 * How the cards look: Workel's own colours, type and shapes, not the client's.
 * The values are the web app's tokens (docs/visual-spec/README.md in the app's
 * repo): its inks, lines, accent, status colours and corners, light and dark.
 * No font is loaded, since a card may load nothing: Inter where the device has
 * it, the system's face where not.
 */
export const STYLE = String.raw`
:root {
  --accent: #5f4deb; --accent-text: #4a3cb8;
  --ink: #16181d; --ink-muted: #4f5560; --ink-subtle: #666c77;
  --sheet: #fff; --sunken: #f4f3fb; --rim: #e9e8f4;
  --line: rgba(22, 24, 29, .09); --line-subtle: rgba(22, 24, 29, .06); --line-strong: #bfc3cb;
  --control: rgba(26, 26, 26, .045); --control-hover: rgba(26, 26, 26, .08); --track: #d5d7dc;
  --late: #d9603f; --late-text: #9c452d; --risk: #e0a33e; --done: #4bb87c; --done-text: #2c6b48;
  --meeting: #4a90d9; --other: #2fa79b; --tick: #1f9a54;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --accent: #7a6bff; --accent-text: #b3a9ff;
  --ink: #e8e9ec; --ink-muted: #adb1b9; --ink-subtle: #979ca5;
  --sheet: #15151d; --sunken: #1f1e2b; --rim: #2b2a3a;
  --line: rgba(255, 255, 255, .1); --line-subtle: rgba(255, 255, 255, .07); --line-strong: #5a5f6b;
  --control: rgba(255, 255, 255, .07); --control-hover: rgba(255, 255, 255, .11); --track: #474a55;
  --late-text: #f0a48c; --done-text: #8bd6ab;
  color-scheme: dark;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; background: transparent; }
body {
  color: var(--ink); font: 400 14px/20px Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased; overflow-wrap: anywhere;
}
ul { list-style: none; margin: 0; padding: 0; }
p, h1, h2, h3 { margin: 0; font: inherit; }
b { font-weight: 500; }
svg { flex: none; display: block; }
.hidden-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* The page: a white sheet in a soft rim, as in the app. */
#card { padding: 1px; }
.rim { padding: 6px; border-radius: 24px; background: var(--rim); box-shadow: inset 0 0 0 1px var(--line); }
.sheet { border-radius: 18px; background: var(--sheet); box-shadow: 0 0 0 1px var(--line), 0 1px 3px rgba(16, 24, 40, .06); }
.top { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--line-subtle); }
.tile { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); font-size: 17px; }
.top h1 { min-width: 0; font-size: 16px; line-height: 22px; font-weight: 500; }
.count { flex: none; padding: 1px 8px; border-radius: 7px; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent-text); font-size: 12px; font-weight: 500; }
.end { flex: none; display: flex; align-items: center; gap: 4px; margin-left: auto; }
.body { padding: 16px; }
.say { margin-bottom: 16px; font-size: 20px; line-height: 28px; font-weight: 300; letter-spacing: -.01em; text-wrap: pretty; }
.say:last-child { margin-bottom: 0; }
.quiet { color: var(--ink-muted); }
.note { margin-top: 12px; font-size: 12px; line-height: 17px; color: var(--ink-subtle); }
.foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--line-subtle); }
.foot .hint { flex: 1 1 180px; font-size: 12px; line-height: 17px; color: var(--ink-subtle); }
.problem, .foot .problem { color: var(--late-text); }
.success { color: var(--done-text); font-weight: 500; }

/* Controls. */
.btn, select, input[type="text"] {
  flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 32px; padding: 0 11px;
  border: 1px solid color-mix(in srgb, var(--accent) 16%, transparent); border-radius: 10px; background-color: var(--control);
  color: var(--ink); font: inherit; font-size: 13px; line-height: 18px; white-space: nowrap;
}
.btn { cursor: pointer; text-decoration: none; }
.btn:hover { background-color: var(--control-hover); }
.btn.main { background-color: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent-text); font-weight: 500; }
.btn.main:hover { background-color: color-mix(in srgb, var(--accent) 17%, transparent); }
.btn.ghost { border-color: transparent; background-color: transparent; color: var(--ink-muted); }
.btn.ghost:hover { background-color: var(--control); color: var(--ink); }
.btn.icon { width: 32px; padding: 0; }
.btn:disabled, .btn[aria-disabled] { opacity: .55; cursor: default; }
select {
  max-width: 100%; appearance: none; padding-right: 30px; text-overflow: ellipsis; cursor: pointer; background-color: var(--sheet);
  background-image: linear-gradient(45deg, transparent 50%, var(--ink-subtle) 50%), linear-gradient(135deg, var(--ink-subtle) 50%, transparent 50%);
  background-position: right 15px center, right 11px center; background-size: 4px 4px; background-repeat: no-repeat;
}
option { background: var(--sheet); color: var(--ink); }
input[type="text"] { flex: 1 1 180px; min-width: 0; background-color: var(--sheet); cursor: text; }
input[type="text"]::placeholder, textarea::placeholder { color: var(--ink-subtle); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.seg { flex: none; display: flex; padding: 2px; border-radius: 10px; background: var(--control); }
.seg button { min-height: 28px; padding: 0 11px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-subtle); font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer; }
.seg button:hover { color: var(--ink); }
.seg button[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 16%, var(--sheet)); color: var(--accent-text); }
.seg button:disabled { cursor: default; }

/* Two kinds of box: a round one finishes a task, a square one picks a row. */
input[type="checkbox"], input[type="radio"] {
  position: relative; flex: none; appearance: none; display: grid; place-items: center; width: 18px; height: 18px; margin: 0;
  border: 1.5px solid var(--line-strong); border-radius: 50%; background: transparent; cursor: pointer;
}
input[type="checkbox"]::after, input[type="radio"]::after { content: ""; position: absolute; inset: -9px; }
input.pick { width: 17px; height: 17px; border-radius: 5px; }
input[type="checkbox"]:checked { border-color: var(--tick); background: var(--tick); }
input.pick:checked, input[type="radio"]:checked { border-color: var(--accent); background: var(--accent); }
input[type="checkbox"]:checked::before { content: ""; width: 9px; height: 5px; margin-top: -3px; border: solid #fff; border-width: 0 0 1.8px 1.8px; transform: rotate(-45deg); }
input[type="radio"]:checked::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: #fff; }
input:disabled, input[aria-disabled] { opacity: .55; cursor: default; }

/* Tasks: white cards in a tinted column. */
.col { --tone: #8b909b; padding: 6px; border-radius: 16px; background: color-mix(in srgb, var(--tone) 13%, var(--sheet)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone) 28%, transparent); }
.col + .col { margin-top: 10px; }
.red { --tone: var(--late); } .violet { --tone: var(--accent); } .amber { --tone: var(--risk); }
.blue { --tone: var(--meeting); } .green { --tone: var(--done); }
.col > h2 { display: flex; align-items: center; gap: 8px; padding: 4px 6px 8px 8px; font-weight: 500; color: color-mix(in srgb, var(--tone) 55%, var(--ink)); }
.col > h2::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); }
.col > h2 .n { flex: none; min-width: 24px; margin-left: auto; padding: 0 7px; border-radius: 20px; background: var(--sheet); color: var(--ink); font-size: 12px; text-align: center; }
.col .quiet, .col .note { margin: 0; padding: 2px 8px 6px; font-size: 13px; }
.col ul + .note { padding-top: 7px; }
.col > .btn.ghost { margin-top: 4px; }
.task { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; padding: 9px 10px; border-radius: 11px; background: var(--sheet); box-shadow: 0 1px 2px rgba(16, 24, 40, .07); }
li + li > .task { margin-top: 5px; }
.task > input { align-self: flex-start; margin-top: 1px; }
.what { flex: 1 1 0; min-width: 0; }
.task .what { min-width: min(150px, 60%); }
.name { color: inherit; font-weight: 500; text-decoration: none; }
a.name:hover { text-decoration: underline; }
.soft { color: var(--ink-muted); font-weight: 400; }
.finished .name { color: var(--ink-subtle); font-weight: 400; text-decoration: line-through; }
.off .what { opacity: .5; }
.meta { display: flex; flex-wrap: wrap; gap: 0 10px; margin-top: 2px; font-size: 12px; line-height: 17px; color: var(--ink-subtle); }
.meta .late { color: var(--late-text); } .meta .good { color: var(--done-text); font-weight: 500; }
.dot { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-muted); }
.dot::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dot); }
.dot.hollow::before { border: 1.5px solid var(--dot); background: transparent; }
.emoji { margin-right: 5px; }
.detail { display: -webkit-box; margin-top: 1px; font-size: 13px; line-height: 18px; color: var(--ink-muted); overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.moves { display: flex; gap: 2px; }
.moves .btn { width: 28px; min-height: 28px; border-radius: 8px; }
label.task { cursor: pointer; }

/* A board scrolls sideways inside the sheet. */
.board { display: flex; align-items: flex-start; gap: 8px; margin: 0 -16px -6px; padding: 1px 16px 7px; overflow-x: auto; scroll-padding: 0 16px; scroll-snap-type: x proximity; }
.board .col { flex: 1 0 210px; max-width: 320px; margin: 0; scroll-snap-align: start; }

/* Rows on the sheet itself: events, people, a chart. */
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; padding: 12px 0; border-top: 1px solid var(--line-subtle); }
li:first-child > .row, .row:first-child { border-top: 0; padding-top: 0; }
li:last-child > .row { padding-bottom: 2px; }
.row .what { min-width: min(200px, 70%); }
.row + .panel { margin-bottom: 12px; }
.buttons { flex: none; display: flex; align-items: center; gap: 4px; margin-left: auto; }
.avatar { flex: none; display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px; background: var(--control); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-muted); font-size: 11px; font-weight: 600; }
.time { flex: none; width: 74px; font-size: 13px; color: var(--ink-muted); font-variant-numeric: tabular-nums; }
.bar { flex: none; align-self: stretch; width: 3px; border-radius: 2px; background: var(--meeting); }
.events { margin-bottom: 14px; }

/* A suggestion, or the few fields a button opens. */
.panel { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 14px; border-radius: 14px; background: color-mix(in srgb, var(--accent) 9%, var(--sheet)); }
.panel .what { min-width: min(220px, 100%); }
.panel h3 { font-weight: 500; }
.panel .btn.main { background-color: var(--sheet); }
.panel .fields { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.panel label { display: flex; align-items: center; gap: 8px; margin-top: 6px; font-size: 13px; cursor: pointer; }
.panel .seg { background: color-mix(in srgb, var(--accent) 8%, var(--sheet)); flex-wrap: wrap; }
.panel .seg button[aria-pressed="true"] { background: var(--sheet); }
.choices { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.choices .btn { white-space: normal; text-align: left; }

/* People. */
.people { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
.panel + .people { margin-top: 12px; }
.person { display: flex; gap: 11px; padding: 12px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--line), 0 1px 2px rgba(16, 24, 40, .05); }
.meter { display: flex; gap: 2px; height: 6px; margin-top: 9px; border-radius: 3px; background: var(--control); overflow: hidden; }
.meter i { background: var(--fill); }
.meter.big { height: 10px; margin: 0; border-radius: 5px; background: var(--track); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 18px; margin: 12px 0 16px; font-size: 12px; line-height: 17px; }
.legend:last-child { margin-bottom: 0; }
.legend b { color: var(--ink); }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); gap: 10px; align-items: start; }
.pair .col { margin: 0; }
.pair + .col { margin-top: 10px; }

/* Hours, a column per day. */
.week { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 8px; }
.day { min-width: 0; font-size: 12px; line-height: 17px; text-align: center; color: var(--ink-subtle); }
.day .v { height: 17px; margin-bottom: 6px; color: var(--ink); font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; }
.day .d { margin-top: 6px; }
.stack { display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; width: 100%; height: 128px; padding: 4px; border: 0; border-radius: 12px; background: var(--sunken); overflow: hidden; }
.stack i { flex: none; min-height: 3px; border-radius: 5px; background: var(--fill); }
button.stack { align-items: center; justify-content: center; border: 1.5px dashed color-mix(in srgb, var(--accent) 38%, transparent); background: transparent; color: var(--accent); cursor: pointer; }
button.stack:hover, button.stack[aria-pressed="true"] { border-style: solid; background: color-mix(in srgb, var(--accent) 7%, transparent); }

/* A form's answers. */
.question + .question { margin-top: 18px; }
.question h2 { margin-bottom: 8px; font-weight: 500; }
.question h2 .count { margin-left: 6px; }
.answer { position: relative; display: flex; justify-content: space-between; gap: 12px; min-height: 32px; margin-top: 4px; padding: 7px 11px; border-radius: 9px; background: var(--control); font-size: 13px; line-height: 18px; overflow: hidden; }
.answer i { position: absolute; inset: 0 auto 0 0; border-radius: 9px; background: color-mix(in srgb, var(--accent) 24%, transparent); }
.answer span, .answer b { position: relative; }
.said { margin-top: 8px; }
.said p { width: fit-content; max-width: 100%; padding: 8px 13px; border-radius: 5px 15px 15px 15px; background: var(--sunken); }
.said small { display: block; margin: 3px 0 0 4px; font-size: 12px; color: var(--ink-subtle); }

/* A message being written: the app's composer. */
.composer { padding: 6px; border-radius: 20px; background: var(--sunken); box-shadow: inset 0 0 0 1px var(--line-subtle); }
.composer .to { display: flex; align-items: center; gap: 8px; padding: 4px 6px 10px 10px; font-size: 13px; color: var(--ink-subtle); }
.composer .to b { color: var(--ink); }
.composer select { min-width: 0; }
.fields select { max-width: min(230px, 100%); }
textarea { display: block; width: 100%; min-height: 84px; max-height: 360px; padding: 13px 15px; border: 1px solid var(--line); border-radius: 14px; background: var(--sheet); color: var(--ink); font: inherit; font-size: 15px; line-height: 23px; resize: none; }
textarea:focus { outline: 0; border-color: var(--accent); }
.sent { padding: 10px 14px; border-radius: 15px 15px 5px 15px; background: color-mix(in srgb, var(--accent) 9%, var(--sheet)); font-size: 15px; line-height: 23px; white-space: pre-wrap; }

/* A rule in plain words: when, only if, then. */
.rule { display: flex; align-items: center; gap: 12px; padding: 12px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--line); }
.rule + .rule { margin-top: 8px; }
.rule .kind { flex: none; min-width: 72px; padding: 3px 8px; border-radius: 8px; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent-text); font-size: 12px; line-height: 17px; font-weight: 500; text-align: center; }

/* A few numbers side by side. */
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 8px; margin-bottom: 14px; }
.facts > div { padding: 10px 14px; border-radius: 14px; background: var(--sunken); }
.facts b { display: block; font-size: 16px; line-height: 22px; }
.facts span { font-size: 12px; line-height: 17px; color: var(--ink-subtle); }

/* Rows of a sheet. */
.sheet-view { margin: 0 -16px; padding: 0 16px; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
th, td { padding: 8px 10px; border-top: 1px solid var(--line-subtle); text-align: left; overflow-wrap: normal; }
th { border-top: 0; padding-top: 0; color: var(--ink-subtle); font-size: 12px; font-weight: 400; }
.num { text-align: right; white-space: nowrap; }
.new td { background: color-mix(in srgb, var(--accent) 8%, transparent); font-weight: 500; }
.new td:first-child { border-radius: 9px 0 0 9px; } .new td:last-child { border-radius: 0 9px 9px 0; }
td .count { margin-left: 8px; white-space: nowrap; }
.under { display: flex; justify-content: flex-end; padding: 8px 2px 2px; }
.row + .composer { margin-bottom: 12px; }

.gap { height: 14px; }
.answers { gap: 18px 16px; }
.answers .question { margin: 0; }
.answers + .written { margin-top: 18px; }
.board .moves { flex: 1 0 100%; justify-content: flex-end; margin: -8px -4px -5px 0; }
.bone { height: 14px; margin: 14px 0; border-radius: 4px; background: var(--line-subtle); }
@media (pointer: coarse) {
  .btn, select, input[type="text"] { min-height: 44px; }
  .btn.icon { width: 44px; }
  .moves .btn { width: 40px; min-height: 40px; }
  .seg button { min-height: 40px; }
}
@media (max-width: 480px) {
  .top, .foot { padding-left: 14px; padding-right: 14px; }
  .body { padding: 14px; }
  .say { font-size: 18px; line-height: 25px; }
  .week { gap: 4px; }
  .day { font-size: 11px; }
  .task > .seg { margin-left: 28px; }
  .row .buttons { margin-left: 46px; }
  .time { width: 62px; }
  .board { margin: 0 -14px -6px; padding: 1px 14px 7px; }
  .sheet-view { margin: 0 -14px; padding: 0 14px; }
}
`;
