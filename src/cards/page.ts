/**
 * The page behind every Workel card: one self-contained HTML document that a
 * client supporting MCP Apps (Claude, ChatGPT) shows in a sandboxed frame
 * under a `workel_show_*` or `workel_review_tasks` call.
 *
 * It draws what the tool returned (`structuredContent`, built in
 * `../tools/show.ts` and `../tools/reviewTasks.ts`) and talks to the client only through the MCP Apps bridge:
 * JSON-RPC over postMessage, spec 2026-01-26. It makes no network request and
 * loads nothing, so it declares no CSP origins and the client's default policy
 * (no outside connections at all) stays in force. A button asks the client to
 * call one of this server's own tools, with the same scopes and the same
 * approval prompt as when the model calls it: the card adds no authority.
 *
 * Titles, names and places are typed by people. They reach the page only as
 * text nodes, never as markup, and a link is followed only when it is https.
 *
 * Kept as strings rather than an .html file because the hosted server runs on
 * Workers, which has no filesystem, and a build step for one page is not worth
 * having. `String.raw`, so a backslash means what it says; the script must
 * contain no backtick and no dollar-brace.
 */

import { createHash } from 'node:crypto';

const STYLE = String.raw`
:root {
  --ink: var(--color-text-primary, #16181d);
  --ink-muted: var(--color-text-secondary, #4f5560);
  --ink-subtle: var(--color-text-tertiary, #666c77);
  --line: var(--color-border-tertiary, rgba(22, 24, 29, .12));
  --well: var(--color-background-secondary, #f6f7f9);
  --ring: var(--color-ring-primary, #5f4deb);
  --late: #b04428; --late-dot: #d9603f;
  --done: #2c7a4d; --done-dot: #4bb87c;
  --risk-dot: #e0a33e; --meeting-dot: #4a90d9;
  --press: #1a1a1a; --on-press: #fff;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --ink: var(--color-text-primary, #e8e9ec);
  --ink-muted: var(--color-text-secondary, #adb1b9);
  --ink-subtle: var(--color-text-tertiary, #979ca5);
  --line: var(--color-border-tertiary, rgba(255, 255, 255, .13));
  --well: var(--color-background-secondary, rgba(255, 255, 255, .05));
  --ring: var(--color-ring-primary, #a99cff);
  --late: #ee9a80; --done: #7fd0a3;
  --press: #f1f1ef; --on-press: #1a1a1a;
  color-scheme: dark;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; background: transparent; }
body {
  color: var(--ink);
  font-family: var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: 14px; line-height: 1.4; -webkit-font-smoothing: antialiased;
}
#card { padding: 16px; }
header { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
header svg { flex: none; }
h1 { flex: 1; min-width: 0; margin: 0; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
h2 { margin: 16px 0 2px; font-size: 12px; font-weight: 500; color: var(--ink-subtle); }
ul { list-style: none; margin: 0; padding: 0; }
button {
  flex: none; min-height: 32px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px;
  background: transparent; color: var(--ink); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer;
}
button:hover { background: var(--well); }
button.primary { border-color: transparent; background: var(--press); color: var(--on-press); }
button.primary:hover { background: var(--press); opacity: .88; }
button:disabled, button[aria-disabled] { opacity: .55; cursor: default; }
button.plain { border-color: transparent; color: var(--ink-muted); }
header .plain { margin-right: -12px; }
ul + .plain { margin-left: -12px; }
.column ul + .plain { margin-left: -10px; }
button.square { width: 32px; padding: 0; display: inline-grid; place-items: center; color: var(--ink-muted); }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.row { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.row:first-child { border-top: 0; }
.what { flex: 1; min-width: 0; }
.name { color: inherit; text-decoration: none; font-weight: 500; overflow-wrap: anywhere; }
a.name:hover { text-decoration: underline; }
.finished .name { color: var(--ink-subtle); text-decoration: line-through; }
.meta { display: flex; flex-wrap: wrap; gap: 2px 10px; margin-top: 2px; font-size: 12px; color: var(--ink-subtle); }
.tag { display: inline-flex; align-items: center; gap: 5px; }
.tag::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--dot); }
.late { --dot: var(--late-dot); color: var(--late); }
.good { --dot: var(--done-dot); color: var(--done); }
.high { --dot: var(--risk-dot); }
.problem { flex-basis: 100%; color: var(--late); }
.time { flex: none; width: 92px; font-size: 13px; color: var(--ink-muted); font-variant-numeric: tabular-nums; }
.bar { flex: none; align-self: stretch; width: 3px; border-radius: 2px; background: var(--meeting-dot); }
.quiet { margin: 0; padding: 10px 0; color: var(--ink-muted); }
.note { margin: 8px 0 0; font-size: 12px; color: var(--ink-subtle); }
.board { display: flex; align-items: flex-start; gap: 10px; margin: 0 -16px; padding: 4px 16px 6px; overflow-x: auto; scroll-padding: 0 16px; scroll-snap-type: x proximity; }
.column { flex: 1 0 200px; max-width: 320px; padding: 10px; border-radius: 12px; background: var(--well); scroll-snap-align: start; }
.column h2 { display: flex; justify-content: space-between; gap: 8px; margin: 0 2px 6px; font-size: 13px; color: var(--ink); }
.column h2 span { font-weight: 400; color: var(--ink-subtle); }
.column .row { display: block; padding: 10px 2px; }
.column .quiet { padding: 6px 2px; font-size: 13px; }
.actions { display: flex; gap: 6px; margin-top: 8px; }
label { cursor: pointer; }
input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--ring); cursor: inherit; }
label.row { align-items: flex-start; }
label.row input { margin-top: 1px; }
.off .name, .off .detail, .off .meta { opacity: .5; }
.detail { display: -webkit-box; margin-top: 2px; font-size: 13px; color: var(--ink-muted); overflow: hidden; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
fieldset { margin: 12px 0 0; padding: 0; border: 0; min-width: 0; }
legend { padding: 0 0 6px; font-size: 13px; font-weight: 500; }
.choices { display: flex; flex-wrap: wrap; gap: 8px; }
.choice { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; padding: 4px 12px 4px 8px; border: 1px solid var(--line); border-radius: 8px; font-size: 13px; overflow-wrap: anywhere; }
.choice:hover { background: var(--well); }
.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; }
.foot p { flex: 1 1 200px; margin: 0; }
.bone { height: 14px; margin: 14px 0; border-radius: 4px; background: var(--line); }
@media (pointer: coarse) {
  button, .choice { min-height: 44px; }
  button.square { width: 44px; }
}
@media (max-width: 420px) {
  .time { width: 72px; }
}
`;

const SCRIPT = String.raw`
(function () {
  'use strict';

  var root = document.documentElement;
  var card = document.getElementById('card');
  var FIRST = { tasks: 6, board: 4, day: 8 };
  var TOOL = { tasks: 'workel_show_tasks', board: 'workel_show_board', day: 'workel_show_day' };
  var data = null;        // the tool's structuredContent
  var input = {};         // the arguments it was called with
  var context = {};       // the client's theme, locale, time zone
  var abilities = {};     // what the client lets a card do
  var open = {};          // lists shown in full
  var state = {};         // task id -> { busy, error, note }
  var draft = {};         // the review card: { off, project, busy, error, made, failed, tries }
  var changes = [];       // told to the model, so it knows what was pressed

  // --- the bridge ---------------------------------------------------------

  var nextId = 1;
  var waiting = {};

  function post(message) {
    message.jsonrpc = '2.0';
    window.parent.postMessage(message, '*');
  }
  function request(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      waiting[id] = { resolve: resolve, reject: reject };
      post({ id: id, method: method, params: params });
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;

    if (message.method === undefined) {
      var call = waiting[message.id];
      if (!call) return;
      delete waiting[message.id];
      if (message.error) call.reject(new Error(message.error.message || 'Refused'));
      else call.resolve(message.result || {});
      return;
    }

    var params = message.params || {};
    if (message.method === 'ui/notifications/tool-input') input = params.arguments || {};
    else if (message.method === 'ui/notifications/tool-result') show(params);
    else if (message.method === 'ui/notifications/tool-cancelled') say('This was stopped before Workel answered.');
    else if (message.method === 'ui/notifications/host-context-changed') { adopt(params); draw(); }
    else if (message.id !== undefined) {
      if (message.method === 'ui/resource-teardown' || message.method === 'ping') post({ id: message.id, result: {} });
      else post({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
  });

  function adopt(more) {
    Object.keys(more).forEach(function (key) { context[key] = more[key]; });
    if (more.theme) root.setAttribute('data-theme', more.theme === 'dark' ? 'dark' : 'light');
    var styles = more.styles || {};
    var variables = styles.variables || {};
    Object.keys(variables).forEach(function (name) {
      if (name.indexOf('--') === 0 && variables[name]) root.style.setProperty(name, variables[name]);
    });
    if (styles.css && styles.css.fonts) {
      var fonts = document.getElementById('fonts') || document.head.appendChild(el('style'));
      fonts.id = 'fonts';
      fonts.textContent = styles.css.fonts;
    }
    var inset = more.safeAreaInsets;
    if (inset) {
      card.style.padding = ['top', 'right', 'bottom', 'left'].map(function (side) {
        return Math.max(16, inset[side] || 0) + 'px';
      }).join(' ');
    }
  }

  function structured(result) {
    if (result && result.structuredContent) return result.structuredContent;
    try { return JSON.parse(result.content[0].text); } catch (e) { return null; }
  }
  function words(result) {
    var first = result && result.content && result.content[0];
    return first && first.text ? String(first.text).slice(0, 300) : 'Workel did not answer.';
  }

  function show(result) {
    var next = structured(result);
    if (result.isError || !next || !(TOOL[next.card] || next.card === 'review')) { say(words(result)); return; }
    data = next;
    state = {};
    draft = { off: {}, project: next.project || null, tries: 0, made: [], failed: [] };
    draw();
  }

  function callTool(name, args) {
    if (data && data.workspace) args.workspace = data.workspace;
    return request('tools/call', { name: name, arguments: args }).then(function (result) {
      if (result.isError) throw new Error(words(result));
      return result;
    });
  }

  // --- small helpers ------------------------------------------------------

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function button(label, className, press) {
    var node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', press);
    return node;
  }
  function format(date, options) {
    options.timeZone = 'UTC';
    try { return new Intl.DateTimeFormat(context.locale, options).format(date); }
    catch (e) { return new Intl.DateTimeFormat(undefined, options).format(date); }
  }
  function today() {
    var options = { year: 'numeric', month: '2-digit', day: '2-digit' };
    if (context.timeZone) options.timeZone = context.timeZone;
    try { return new Intl.DateTimeFormat('en-CA', options).format(new Date()); }
    catch (e) { delete options.timeZone; return new Intl.DateTimeFormat('en-CA', options).format(new Date()); }
  }
  function toDate(day) { return new Date(day + 'T00:00:00Z'); }
  function daysAway(day) { return Math.round((toDate(day) - toDate(today())) / 86400000); }
  function dayName(day) {
    var away = daysAway(day);
    if (away === 0) return 'Today';
    if (away === 1) return 'Tomorrow';
    if (away === -1) return 'Yesterday';
    var options = { weekday: 'short', month: 'short', day: 'numeric' };
    if (day.slice(0, 4) !== today().slice(0, 4)) options.year = 'numeric';
    return format(toDate(day), options);
  }
  function shortDay(day) { return format(toDate(day), { month: 'short', day: 'numeric' }); }
  function clock(time) {
    var parts = /^(\d{1,2}):(\d{2})/.exec(time || '');
    return parts ? format(new Date(Date.UTC(2000, 0, 1, +parts[1], +parts[2])), { hour: 'numeric', minute: '2-digit' }) : '';
  }
  function name(text, url) {
    if (!/^https:\/\//.test(url || '')) return el('span', 'name', text);
    var link = el('a', 'name', text);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.addEventListener('click', function (event) {
      if (!abilities.openLinks) return;
      event.preventDefault();
      request('ui/open-link', { url: url }).catch(function () {});
    });
    return link;
  }

  // --- what the buttons do ------------------------------------------------

  function tell(line) {
    changes.push(line);
    if (!abilities.updateModelContext) return;
    request('ui/update-model-context', {
      content: [{ type: 'text', text: 'Changed by the person in the Workel card: ' + changes.join(' ') }]
    }).catch(function () {});
  }

  // Not the disabled attribute: that would drop the keyboard's focus mid-save.
  function hold(node, busy) {
    if (busy) node.setAttribute('aria-disabled', 'true');
  }

  function change(task, fields, line) {
    if ((state[task.id] || {}).busy) return;
    state[task.id] = { busy: true };
    draw();
    callTool('workel_update_task', Object.assign({ id: task.id }, fields)).then(function (result) {
      var saved = structured(result) || {};
      state[task.id] = {};
      // A repeating task that is finished comes back open, on its next day.
      if (fields.completed && saved.completed === false && saved.due_date) {
        state[task.id].note = 'Done. Next: ' + dayName(saved.due_date);
      }
      ['completed', 'due_date', 'due_time', 'column_id'].forEach(function (key) {
        if (saved[key] !== undefined) task[key] = saved[key];
        else if (fields[key] !== undefined) task[key] = fields[key];
      });
      tell(line);
      draw();
    }).catch(function (error) {
      state[task.id] = { error: 'Not saved. ' + (error.message || '') };
      draw();
    });
  }

  function refresh(event) {
    var pressed = event.currentTarget;
    pressed.disabled = true;
    callTool(TOOL[data.card], Object.assign({}, input)).then(show).catch(function () {
      pressed.disabled = false;
      pressed.textContent = 'Try again';
    });
  }

  // --- drawing ------------------------------------------------------------

  function dueTag(task) {
    if (!task.due_date) return null;
    var late = !task.completed && daysAway(task.due_date) < 0;
    var when = dayName(task.due_date) + (task.due_time ? ', ' + clock(task.due_time) : '');
    return late ? el('span', 'tag late', 'Overdue · ' + when) : el('span', '', when);
  }

  function taskMeta(task, place) {
    var meta = el('div', 'meta');
    var now = state[task.id] || {};
    if (task.completed) meta.appendChild(el('span', 'tag good', 'Done'));
    else if (now.note) meta.appendChild(el('span', 'tag good', now.note));
    else {
      var due = dueTag(task);
      if (due) meta.appendChild(due);
      if (task.priority === 'urgent') meta.appendChild(el('span', 'tag late', 'Urgent'));
      if (task.priority === 'high') meta.appendChild(el('span', 'tag high', 'High'));
    }
    if (place) meta.appendChild(el('span', '', place));
    if (task.assignees && task.assignees.length) {
      var more = task.assignees.length - 1;
      meta.appendChild(el('span', '', task.assignees[0] + (more ? ' +' + more : '')));
    }
    if (now.error) meta.appendChild(el('span', 'problem', now.error));
    return meta;
  }

  function doneButton(task) {
    var now = state[task.id] || {};
    if (now.note) return null;
    var node = button(now.busy ? 'Saving' : task.completed ? 'Undo' : 'Mark done', task.completed ? 'plain' : '', function () {
      change(task, { completed: !task.completed },
        (task.completed ? 'reopened' : 'marked done') + ' the task "' + task.title + '" (' + task.id + ').');
    });
    hold(node, now.busy);
    node.setAttribute('aria-label', node.textContent + ': ' + task.title);
    node.setAttribute('data-key', 'done-' + task.id);
    return node;
  }

  function taskRow(task) {
    var row = el('li', 'row' + (task.completed ? ' finished' : ''));
    var what = el('div', 'what');
    what.appendChild(name(task.title || 'Untitled', task.url));
    what.appendChild(taskMeta(task, task.project));
    row.appendChild(what);
    var done = data.can_update ? doneButton(task) : null;
    if (done) row.appendChild(done);
    return row;
  }

  function list(key, items, drawOne) {
    var box = el('div');
    var rows = el('ul');
    var shown = open[key] ? items : items.slice(0, FIRST[data.card]);
    shown.forEach(function (item) { rows.appendChild(drawOne(item)); });
    box.appendChild(rows);
    if (items.length > shown.length) {
      box.appendChild(button('Show ' + (items.length - shown.length) + ' more', 'plain', function () { open[key] = true; draw(); }));
    }
    return box;
  }

  function leftOut(shown, total, atLeast) {
    if (total <= shown && !atLeast) return null;
    return el('p', 'note', 'The first ' + shown + ' of ' + total + (atLeast ? ' or more' : '') + '. Ask in the chat to narrow it down.');
  }

  function drawTasks(into) {
    if (!data.tasks.length) { into.appendChild(el('p', 'quiet', 'Nothing here. You are all caught up.')); return; }
    into.appendChild(list('tasks', data.tasks, taskRow));
    var rest = leftOut(data.tasks.length, data.total, data.total_is_minimum);
    if (rest) into.appendChild(rest);
  }

  function eventRow(item) {
    var row = el('li', 'row');
    var when = 'All day';
    if (!item.all_day && item.start_time) when = clock(item.start_time);
    var time = el('div', 'time', when);
    row.appendChild(time);
    row.appendChild(el('span', 'bar'));
    var what = el('div', 'what');
    what.appendChild(el('span', 'name', item.title || 'Untitled'));
    var meta = el('div', 'meta');
    if (!item.all_day && item.end_time) meta.appendChild(el('span', '', 'Until ' + clock(item.end_time)));
    if (item.end_day && item.end_day !== item.date) meta.appendChild(el('span', '', shortDay(item.date) + ' to ' + shortDay(item.end_day)));
    if (item.location) meta.appendChild(el('span', '', item.location));
    if (meta.childNodes.length) what.appendChild(meta);
    row.appendChild(what);
    return row;
  }

  function drawDay(into) {
    if (!data.events.length && !(data.tasks && data.tasks.length)) {
      into.appendChild(el('p', 'quiet', 'Nothing on this day.'));
    }
    if (data.events.length) {
      into.appendChild(el('h2', '', 'Calendar'));
      into.appendChild(list('events', data.events, eventRow));
    }
    if (data.tasks && data.tasks.length) {
      into.appendChild(el('h2', '', 'Tasks due'));
      into.appendChild(list('tasks', data.tasks, taskRow));
      var rest = leftOut(data.tasks.length, data.total, data.total_is_minimum);
      if (rest) into.appendChild(rest);
    }
    if (data.repeats_missing) into.appendChild(el('p', 'note', 'Repeating events may be missing from this day.'));
  }

  var ARROW = { back: 'M10 3.5 5.5 8l4.5 4.5', on: 'M6 3.5 10.5 8 6 12.5' };
  function moveButton(task, column, way) {
    var node = button('', 'square', function () {
      change(task, { column_id: column.id }, 'moved the task "' + task.title + '" (' + task.id + ') to "' + column.name + '".');
    });
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ARROW[way]);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    node.appendChild(svg);
    node.title = 'Move to ' + column.name;
    node.setAttribute('aria-label', 'Move to ' + column.name + ': ' + task.title);
    node.setAttribute('data-key', way + '-' + task.id);
    hold(node, (state[task.id] || {}).busy);
    return node;
  }

  function drawBoard(into) {
    var working = data.columns.filter(function (column) { return !column.is_done; });
    var board = el('div', 'board');
    // Reachable by keyboard: the columns scroll sideways.
    board.tabIndex = 0;
    board.setAttribute('role', 'group');
    board.setAttribute('aria-label', 'Columns');
    data.columns.forEach(function (column) {
      var here = data.tasks.filter(function (task) { return task.column_id === column.id; });
      // What was counted but not sent, corrected for what was moved since.
      var count = column.not_shown + here.length;
      var box = el('section', 'column');
      var title = el('h2', '', column.name);
      title.appendChild(el('span', '', count + (column.at_least ? '+' : '')));
      box.appendChild(title);
      if (here.length) {
        box.appendChild(list(column.id, here, function (task) {
          var row = el('li', 'row' + (task.completed ? ' finished' : ''));
          row.appendChild(name(task.title || 'Untitled', task.url));
          row.appendChild(taskMeta(task));
          if (data.can_update) {
            var actions = el('div', 'actions');
            var done = doneButton(task);
            if (done) actions.appendChild(done);
            var at = working.indexOf(column);
            if (at > 0) actions.appendChild(moveButton(task, working[at - 1], 'back'));
            if (at > -1 && at < working.length - 1) actions.appendChild(moveButton(task, working[at + 1], 'on'));
            row.appendChild(actions);
          }
          return row;
        }));
      }
      if (column.not_shown && !column.is_done) box.appendChild(el('p', 'note', 'And ' + column.not_shown + ' more in Workel.'));
      if (!here.length && column.is_done) box.appendChild(el('p', 'quiet', count ? 'Finished tasks are counted, not listed.' : 'Nothing finished yet.'));
      else if (!count) box.appendChild(el('p', 'quiet', 'No tasks.'));
      board.appendChild(box);
    });
    into.appendChild(board);
    if (!data.columns.length) into.appendChild(el('p', 'quiet', 'This project has no columns yet.'));
  }

  // --- the review card ----------------------------------------------------

  // The API keeps an idempotency key for a day. Past that, the button could
  // create the same tasks a second time, so an older draft has none.
  var DRAFT_LIFE = 23 * 3600000;

  function count(n) { return n + (n === 1 ? ' task' : ' tasks'); }
  function chosen() {
    if (draft.failed.length) return draft.failed;
    return data.tasks.filter(function (task, i) { return !draft.off[i]; });
  }

  function create() {
    var sending = chosen();
    var target = draft.project;
    if (draft.busy || !sending.length || !(target || data.new_project_name)) return;
    draft.busy = true;
    draft.error = '';
    draw();
    // One key per draft, whatever is ticked: the first press that reached
    // Workel is the only one that creates. A second round is only ever for
    // what the first one reported as not created.
    var key = data.draft_id + (draft.tries ? '-' + (draft.tries + 1) : '');
    var ready = target ? Promise.resolve() : callTool('workel_create_project', {
      name: data.new_project_name, idempotency_key: data.draft_id + '-project'
    }).then(function (result) {
      var made = structured(result) || {};
      if (!made.id) throw new Error('Workel did not say which project it created.');
      draft.project = { id: made.id, name: made.name || data.new_project_name };
      tell('created the project "' + draft.project.name + '" (' + made.id + ').');
    });
    ready.then(function () {
      var args = { tasks: sending, idempotency_key: key };
      if (data.column) args.column_id = data.column.id;
      else args.project_id = draft.project.id;
      return callTool('workel_create_tasks', args);
    }).then(function (result) {
      var saved = structured(result) || {};
      var missed = (saved.errors || []).map(function (one) { return one.index; });
      var made = saved.tasks || [];
      sending.filter(function (task, i) { return missed.indexOf(i) === -1; }).forEach(function (task, i) {
        draft.made.push({ task: task, url: (made[i] || {}).url });
      });
      draft.failed = sending.filter(function (task, i) { return missed.indexOf(i) !== -1; });
      draft.tries += 1;
      draft.busy = false;
      tell('created ' + count(made.length) + ' from the draft: ' + made.map(function (task) {
        return '"' + task.title + '" (' + task.id + ')';
      }).join(', ') + '.' + (draft.failed.length ? ' ' + count(draft.failed.length) + ' could not be created.' : '') +
        ' Do not create them again.');
      draw();
    }).catch(function (error) {
      draft.busy = false;
      if (/already used with a different/i.test(error.message)) {
        draft.closed = 'Tasks were already created from this draft. Ask in the chat to add others.';
      } else draft.error = 'That did not go through. ' + (error.message || '');
      draw();
    });
  }

  function draftMeta(task) {
    var meta = taskMeta({
      due_date: task.due_date, due_time: task.due_time, priority: task.priority,
      assignees: (task.assignee_ids || []).map(function (id) { return data.assignees[id] || 'A member'; })
    });
    if (task.recurrence) {
      var every = { daily: 'day', weekdays: 'weekday', weekly: 'week', monthly: 'month', yearly: 'year' }[task.recurrence];
      var step = task.recurrence_interval || 1;
      meta.appendChild(el('span', '', 'Every ' + (step > 1 ? step + ' ' + every + 's' : every)));
    }
    return meta;
  }

  function draftText(task, url) {
    var what = el('div', 'what');
    what.appendChild(name(task.title, url));
    if (task.description) what.appendChild(el('div', 'detail', task.description));
    var meta = draftMeta(task);
    if (meta.childNodes.length) what.appendChild(meta);
    return what;
  }

  function drawReview(into) {
    var done = draft.made.length > 0;
    var old = !done && Date.now() - Date.parse(data.drafted_at) > DRAFT_LIFE;
    var may = data.can_create && abilities.serverTools && !old && !draft.closed;
    var settled = done || !may;
    var place = draft.project ? draft.project.name : data.new_project_name;

    if (done) {
      var tag = el('span', 'tag good', count(draft.made.length) + ' created' + (place ? ' in ' + place : ''));
      into.appendChild(tag);
    } else if (place) {
      into.appendChild(el('p', 'note', data.new_project_name ? 'For a new project, ' + place
        : 'For ' + place + (data.column && data.column.name ? ', in ' + data.column.name : '')));
    }

    // Every task is listed, with no "show more": nobody should create what they did not see.
    var rows = el('ul');
    if (done) {
      draft.made.forEach(function (one) {
        var row = el('li', 'row');
        row.appendChild(draftText(one.task, one.url));
        rows.appendChild(row);
      });
      draft.failed.forEach(function (task) {
        var row = el('li', 'row');
        var what = draftText(task);
        what.appendChild(el('div', 'meta problem', 'Not created'));
        row.appendChild(what);
        rows.appendChild(row);
      });
    } else data.tasks.forEach(function (task, i) {
      var item = el('li');
      var row = el(settled ? 'div' : 'label', 'row' + (draft.off[i] ? ' off' : ''));
      if (!settled) {
        var box = el('input');
        box.type = 'checkbox';
        box.checked = !draft.off[i];
        box.disabled = !!draft.busy;
        box.setAttribute('data-key', 'pick-' + i);
        box.setAttribute('aria-label', task.title);
        // In place, not a redraw: that would read the whole card out again.
        box.addEventListener('change', function () {
          draft.off[i] = !box.checked;
          row.className = 'row' + (box.checked ? '' : ' off');
          ready();
        });
        row.appendChild(box);
      }
      row.appendChild(draftText(task));
      item.appendChild(row);
      rows.appendChild(item);
    });
    into.appendChild(rows);

    if (data.projects && !settled) {
      var group = el('fieldset');
      group.appendChild(el('legend', '', 'Which project are they for?'));
      var choices = el('div', 'choices');
      data.projects.forEach(function (project) {
        var choice = el('label', 'choice');
        var dot = el('input');
        dot.type = 'radio';
        dot.name = 'project';
        dot.checked = !!draft.project && draft.project.id === project.id;
        dot.disabled = !!draft.busy;
        dot.setAttribute('data-key', 'project-' + project.id);
        dot.addEventListener('change', function () { draft.project = project; ready(); });
        choice.appendChild(dot);
        choice.appendChild(el('span', '', project.name));
        choices.appendChild(choice);
      });
      group.appendChild(choices);
      if (data.more_projects) group.appendChild(el('p', 'note', 'For another project, name it in the chat.'));
      into.appendChild(group);
    }

    var foot = el('div', 'foot');
    var press = button('', 'primary', create);
    press.setAttribute('data-key', 'create');
    var hint = el('p', 'note');
    function ready() {
      var n = chosen().length;
      var placed = draft.project || data.new_project_name;
      var project = !draft.project && data.new_project_name;
      press.textContent = draft.busy ? 'Creating' : done ? 'Try ' + count(n) + ' again'
        : 'Create ' + (project ? 'project and ' : '') + count(n);
      if (draft.busy || !n || !placed) press.setAttribute('aria-disabled', 'true');
      else press.removeAttribute('aria-disabled');
      hint.className = draft.error ? 'note problem' : 'note';
      hint.textContent = draft.error || (draft.busy ? '' : !n ? 'Tick at least one task.' : !placed ? 'Pick a project first.'
        : done ? '' : 'Nothing is created until you press this.');
    }
    if (may && (!done || draft.failed.length)) {
      ready();
      foot.appendChild(press);
      foot.appendChild(hint);
      into.appendChild(foot);
    } else if (!done || draft.closed) {
      into.appendChild(el('p', 'note', draft.closed || (old ? 'This draft is more than a day old. Ask in the chat for a new one.'
        : 'To create these, say so in the chat.')));
    }
  }

  function heading() {
    var header = el('header');
    header.appendChild(document.getElementById('mark').content.cloneNode(true));
    var title = data.title || 'Workel';
    if (data.card === 'day' && !data.title) {
      var full = format(toDate(data.date), { weekday: 'long', month: 'long', day: 'numeric' });
      title = Math.abs(daysAway(data.date)) < 2 ? dayName(data.date) + ' · ' + full : full;
    }
    header.appendChild(el('h1', '', title));
    // A draft lives only in this conversation: there is nothing to fetch again.
    if (abilities.serverTools && TOOL[data.card]) {
      var again = button('Refresh', 'plain', refresh);
      again.setAttribute('data-key', 'refresh');
      header.appendChild(again);
    }
    return header;
  }

  function draw() {
    if (!data) return;
    var active = document.activeElement;
    var focused = active && active.getAttribute('data-key');
    var old = card.querySelector('.board');
    var scrolled = old ? old.scrollLeft : 0;

    card.textContent = '';
    card.appendChild(heading());
    if (data.card === 'tasks') drawTasks(card);
    else if (data.card === 'day') drawDay(card);
    else if (data.card === 'review') drawReview(card);
    else drawBoard(card);

    // A redraw must not lose the reader's place or the keyboard's.
    var board = card.querySelector('.board');
    if (board) board.scrollLeft = scrolled;
    if (focused) {
      Array.prototype.some.call(card.querySelectorAll('[data-key]'), function (node) {
        if (node.getAttribute('data-key') !== focused) return false;
        node.focus({ preventScroll: true });
        return true;
      });
    }
  }

  function say(text) {
    card.textContent = '';
    card.appendChild(el('p', 'quiet', text));
  }

  // --- start --------------------------------------------------------------

  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'workel-cards', version: '1' },
    appCapabilities: { availableDisplayModes: ['inline'] }
  }).then(function (result) {
    abilities = result.hostCapabilities || {};
    adopt(result.hostContext || {});
    post({ method: 'ui/notifications/initialized', params: {} });
    draw();

    var last = 0;
    new ResizeObserver(function () {
      var height = Math.ceil(card.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      post({ method: 'ui/notifications/size-changed', params: { height: height } });
    }).observe(card);
  }).catch(function () { say('This card could not be opened here.'); });
})();
`;

/** Workel's mark, as in the web app (frontend/src/assets/icons/WorkelShortLogo.tsx). */
const MARK =
  '<svg width="22" height="15" viewBox="0 0 25 17" fill="none" role="img" aria-label="Workel">' +
  '<path fill="currentColor" d="m.495 1.495 2-.638.562-.171.124.552 2.886 11.048 2.647-9.353.105-.39h3.352l.105.39 2.629 9.324 2.857-10.952.133-.553.534.172 1.876.571.514.153-.152.514-4.029 14.457-.114.381H13.2l-.114-.381L10.438 7.2l-2.686 9.419-.104.381H4.314l-.104-.381L.152 2.162 0 1.667z"/>' +
  '<path fill="url(#dot)" d="M22.63 13.376A1.812 1.812 0 1 0 22.632 17a1.812 1.812 0 0 0-.002-3.624"/>' +
  '<defs><linearGradient id="dot" x1="20.818" x2="24.44" y1="15.188" y2="15.188" gradientUnits="userSpaceOnUse">' +
  '<stop stop-color="#5170FF"/><stop offset="1" stop-color="#FF66C4"/></linearGradient></defs></svg>';

export const CARD_PAGE =
  '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Workel</title>' +
  '<style>' + STYLE + '</style></head><body>' +
  '<template id="mark">' + MARK + '</template>' +
  '<main id="card" aria-live="polite"><div class="bone" style="width:40%"></div><div class="bone"></div>' +
  '<div class="bone"></div><div class="bone" style="width:70%"></div></main>' +
  '<script>' + SCRIPT + '</script></body></html>\n';

/** The MIME type that marks a resource as an MCP Apps view. */
export const CARD_MIME_TYPE = 'text/html;profile=mcp-app';

const CARD_URI_BASE = 'ui://workel/cards/';

/**
 * Clients keep a card page for as long as its address stays the same, so the
 * address carries a digest of the page: a changed page is a new address, with
 * no version to remember to bump. Any older address still answers, with the
 * current page (`CARD_URI_TEMPLATE`): a client may hold a tool list from before
 * a deploy.
 */
export const CARD_URI = CARD_URI_BASE + createHash('sha256').update(CARD_PAGE).digest('hex').slice(0, 12);
export const CARD_URI_TEMPLATE = CARD_URI_BASE + '{version}';

/** `prefersBorder`: the client draws the frame, so the card has none of its own. */
export const CARD_RESOURCE_META = { ui: { prefersBorder: true } };
