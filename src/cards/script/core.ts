/**
 * The part of the card script every view shares: the MCP Apps bridge, small
 * helpers for days, people and controls, and the redraw. A view registers
 * itself in `VIEWS` (see the files beside this one); `page.ts` joins the pieces
 * into one function, so they share its scope. ES5 in `String.raw`: no backtick
 * and no dollar-brace.
 */
export const CORE = String.raw`
  'use strict';

  var root = document.documentElement;
  var card = document.getElementById('card');
  // card name -> { icon, draw(body, foot), and optionally: tool (which can fetch it
  // again), title, badge }
  var VIEWS = {};
  var data = null;        // the tool's structuredContent
  var input = {};         // the arguments it was called with
  var context = {};       // the client's theme, locale, time zone
  var abilities = {};     // what the client lets a card do
  var host = '';          // the client's own name
  var open = {};          // lists shown in full
  var state = {};         // row id -> { busy, error, note }
  var ui = {};            // what the person has picked or typed so far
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

  // Light or dark follows the client; colours and type stay Workel's.
  function adopt(more) {
    Object.keys(more).forEach(function (key) { context[key] = more[key]; });
    if (more.theme) root.setAttribute('data-theme', more.theme === 'dark' ? 'dark' : 'light');
    var inset = more.safeAreaInsets;
    if (inset) {
      card.style.padding = ['top', 'right', 'bottom', 'left'].map(function (side) {
        return Math.max(1, inset[side] || 0) + 'px';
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
    if (result.isError || !next || !Object.prototype.hasOwnProperty.call(VIEWS, next.card)) { say(words(result)); return; }
    data = next;
    state = {};
    ui = {};
    draw();
  }

  function callTool(name, args) {
    if (data && data.workspace) args.workspace = data.workspace;
    return request('tools/call', { name: name, arguments: args }).then(function (result) {
      if (result.isError) throw new Error(words(result));
      return result;
    });
  }

  // The same call again, on whatever day it is by now.
  function fetchAgain() {
    var args = Object.assign({}, input);
    if (args.today) args.today = today();
    return callTool(VIEWS[data.card].tool, args);
  }

  function tell(line) {
    changes.push(line);
    if (!abilities.updateModelContext) return;
    request('ui/update-model-context', {
      content: [{ type: 'text', text: 'Changed by the person in the Workel card: ' + changes.join(' ') }]
    }).catch(function () {});
  }

  // Whether a button that needs this tool would work.
  function may(flag) { return !!data[flag] && !!abilities.serverTools; }

  // Say something in the chat in the person's name. Ids and our own words only:
  // what other people typed must not reach the model as if this person said it.
  function canAsk() { return !!abilities.message; }
  function ask(text) {
    request('ui/message', { role: 'user', content: [{ type: 'text', text: text }] }).catch(function () {});
  }

  // The API keeps an idempotency key for a day. Past that, a button could do
  // the same thing a second time, so an older card has none.
  function fresh(since) { return Date.now() - Date.parse(since) < 23 * 3600000; }
  function usedBefore(error) { return /already used with a different/i.test(error.message); }

  // --- elements -----------------------------------------------------------

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function add(parent, tag, className, text) { return parent.appendChild(el(tag, className, text)); }

  function icon(name, size) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    var set = {
      viewBox: '0 0 24 24', width: size || 16, height: size || 16, fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
    };
    Object.keys(set).forEach(function (key) { svg.setAttribute(key, set[key]); });
    path.setAttribute('d', ICONS[name]);
    svg.appendChild(path);
    return svg;
  }

  // key: how a redraw finds the control again, to give it the focus back.
  function button(label, className, key, press, glyph) {
    var node = el('button', 'btn ' + (className || ''));
    node.type = 'button';
    if (glyph) node.appendChild(icon(glyph));
    if (label) add(node, 'span', '', label);
    node.setAttribute('data-key', key);
    node.addEventListener('click', function () {
      if (node.getAttribute('aria-disabled') !== 'true') press();
    });
    return node;
  }

  // Not the disabled attribute: that would drop the keyboard's focus mid-save.
  function hold(node, busy) {
    if (busy) node.setAttribute('aria-disabled', 'true');
    else node.removeAttribute('aria-disabled');
    return node;
  }

  function tick(type, key, label, checked, busy, press) {
    var box = el('input', type === 'pick' ? 'pick' : '');
    box.type = type === 'radio' ? 'radio' : 'checkbox';
    box.checked = !!checked;
    box.setAttribute('data-key', key);
    if (label) box.setAttribute('aria-label', label);
    hold(box, busy);
    box.addEventListener('click', function (event) { if (busy) event.preventDefault(); });
    box.addEventListener('change', function () { if (!busy) press(box.checked); });
    return box;
  }

  // options: [value, label, title]
  function segments(key, label, options, value, busy, press) {
    var group = el('div', 'seg');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    options.forEach(function (option) {
      var node = add(group, 'button', '', option[1]);
      node.type = 'button';
      if (option[2]) node.title = option[2];
      node.setAttribute('aria-pressed', option[0] === value ? 'true' : 'false');
      node.setAttribute('data-key', key + '-' + option[0]);
      hold(node, busy);
      node.addEventListener('click', function () { if (!busy) press(option[0]); });
    });
    return group;
  }

  // options: [value, label]; an empty value is the "choose one" line.
  function dropdown(key, label, options, value, busy, press) {
    var node = el('select');
    node.setAttribute('aria-label', label);
    node.setAttribute('data-key', key);
    options.forEach(function (option) {
      var one = add(node, 'option', '', option[1]);
      one.value = option[0];
      if (option[0] === '') one.disabled = true;
    });
    node.value = value;
    node.disabled = !!busy;
    node.addEventListener('change', function () { press(node.value); });
    return node;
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

  // A button that leads into Workel.
  function outward(label, url) {
    var link = name(label, url);
    link.className = 'btn';
    return link;
  }

  // A project's own mark. Older projects can hold a word there, not a picture.
  function mark(emoji) { return emoji && !/^[\x20-\x7e]*$/.test(emoji) ? emoji : ''; }
  function withMark(emoji, text) { return (mark(emoji) ? mark(emoji) + ' ' : '') + text; }

  function dot(colour, text, hollow) {
    var node = el('span', 'dot' + (hollow ? ' hollow' : ''), text);
    node.style.setProperty('--dot', colour);
    return node;
  }

  function avatar(person) {
    var parts = String(person || '').trim().split(/\s+/);
    var first = Array.from(parts[0] || '?')[0];
    var last = parts.length > 1 ? Array.from(parts[parts.length - 1])[0] : '';
    var node = el('span', 'avatar', (first + last).toUpperCase());
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function column(into, tone, title, count) {
    var box = add(into, 'section', 'col ' + tone);
    var head = add(box, 'h2', '', title);
    add(head, 'span', 'n', count);
    return box;
  }

  // The line a card opens with. Strings, with what matters in an array: [text].
  function sentence(into, parts) {
    var line = add(into, 'p', 'say');
    parts.forEach(function (part) {
      if (Array.isArray(part)) add(line, 'b', '', part[0]);
      else line.appendChild(document.createTextNode(part));
    });
    return line;
  }

  // The same from the model's own summary, where ** stands around what matters.
  function rich(text) {
    return text.split('**').map(function (part, i) { return i % 2 ? [part] : part; }).filter(function (part) { return part.length && part[0] !== ''; });
  }

  function list(into, key, items, first, drawOne) {
    var rows = add(into, 'ul');
    var shown = open[key] ? items : items.slice(0, first);
    shown.forEach(function (item, i) { rows.appendChild(drawOne(item, i)); });
    if (items.length > shown.length) {
      into.appendChild(button('Show ' + (items.length - shown.length) + ' more', 'ghost', 'more-' + key, function () { open[key] = true; draw(); }));
    }
  }

  // --- words, days and hours ----------------------------------------------

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  var NUMBERS = ['None', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  function spelled(n) { return NUMBERS[n] || String(n); }
  // "Ana", "Ana and Tom", "Ana, Tom and Sam", with each name standing out.
  function names(all) {
    var parts = [];
    all.forEach(function (one, i) {
      if (i) parts.push(i === all.length - 1 ? ' and ' : ', ');
      parts.push([one]);
    });
    return parts;
  }
  // First names, unless two people on the card share one.
  function called(person, everyone) {
    var first = person.split(' ')[0];
    var same = everyone.filter(function (one) { return one.split(' ')[0] === first; });
    return same.length > 1 ? person : first;
  }

  function format(date, options) {
    options.timeZone = options.timeZone || 'UTC';
    try { return new Intl.DateTimeFormat(context.locale, options).format(date); }
    catch (e) { return new Intl.DateTimeFormat(undefined, options).format(date); }
  }
  // The calendar day a moment falls on where the person is, YYYY-MM-DD.
  function dayOf(moment) {
    var options = { year: 'numeric', month: '2-digit', day: '2-digit' };
    if (context.timeZone) options.timeZone = context.timeZone;
    try { return new Intl.DateTimeFormat('en-CA', options).format(moment); }
    catch (e) { delete options.timeZone; return new Intl.DateTimeFormat('en-CA', options).format(moment); }
  }
  function today() { return dayOf(new Date()); }
  function toDate(day) { return new Date(day + 'T00:00:00Z'); }
  function shift(day, by) { return new Date(toDate(day).getTime() + by * 86400000).toISOString().slice(0, 10); }
  function nextMonday() { return shift(today(), 7 - (toDate(today()).getUTCDay() + 6) % 7); }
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
  // The same inside a sentence.
  function onDay(day) {
    var away = daysAway(day);
    if (Math.abs(away) < 2) return dayName(day).toLowerCase();
    return 'on ' + format(toDate(day), Math.abs(away) < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' });
  }
  function shortDay(day) { return format(toDate(day), { month: 'short', day: 'numeric' }); }
  function daysLate(day) { return plural(-daysAway(day), 'day') + ' late'; }
  function clock(time) {
    var parts = /^(\d{1,2}):(\d{2})/.exec(time || '');
    return parts ? format(new Date(Date.UTC(2000, 0, 1, +parts[1], +parts[2])), { hour: 'numeric', minute: '2-digit' }) : '';
  }

  // --- drawing ------------------------------------------------------------

  function frame() {
    var rim = el('div', 'rim');
    var sheet = add(rim, 'div', 'sheet');
    return { rim: rim, sheet: sheet };
  }

  function heading(view) {
    var header = el('header', 'top');
    var tile = add(header, 'span', 'tile');
    tile.setAttribute('aria-hidden', 'true');
    if (mark(data.emoji)) tile.textContent = data.emoji;
    else tile.appendChild(icon(view.icon, 17));
    add(header, 'h1', '', view.title ? view.title() : data.title || 'Workel');
    var badge = view.badge && view.badge();
    if (badge) add(header, 'span', 'count', badge);

    var end = add(header, 'span', 'end');
    // A draft lives only in this conversation: there is nothing to fetch again.
    if (abilities.serverTools && view.tool) {
      var again = button('', 'ghost icon', 'refresh', function () {
        hold(again, true);
        fetchAgain().then(show).catch(function () {
          hold(again, false);
          again.title = 'Not refreshed. Try again';
          again.setAttribute('aria-label', again.title);
        });
      }, 'refresh');
      again.title = 'Refresh';
      again.setAttribute('aria-label', 'Refresh');
      end.appendChild(again);
    }
    end.appendChild(document.getElementById('mark').content.cloneNode(true));
    return header;
  }

  function draw() {
    if (!data) return;
    var active = document.activeElement;
    var focused = active && active.getAttribute('data-key');
    var old = card.querySelector('.board');
    var scrolled = old ? old.scrollLeft : 0;

    var view = VIEWS[data.card];
    var made = frame();
    var foot = el('div', 'foot');
    made.sheet.appendChild(heading(view));
    view.draw(add(made.sheet, 'div', 'body'), foot);
    if (foot.childNodes.length) made.sheet.appendChild(foot);
    card.textContent = '';
    card.appendChild(made.rim);

    // A redraw must not lose the reader's place or the keyboard's.
    var board = card.querySelector('.board');
    if (board) board.scrollLeft = scrolled;
    if (ui.focus) { focused = ui.focus; ui.focus = null; }
    if (focused) {
      Array.prototype.some.call(card.querySelectorAll('[data-key]'), function (node) {
        if (node.getAttribute('data-key') !== focused) return false;
        node.focus({ preventScroll: true });
        return true;
      });
    }
  }

  function say(text) {
    var made = frame();
    add(add(made.sheet, 'div', 'body'), 'p', 'quiet', text);
    card.textContent = '';
    card.appendChild(made.rim);
  }
`;

export const START = String.raw`
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'workel-cards', version: '2' },
    appCapabilities: { availableDisplayModes: ['inline'] }
  }).then(function (result) {
    abilities = result.hostCapabilities || {};
    host = String((result.hostInfo || {}).name || '');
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
`;
