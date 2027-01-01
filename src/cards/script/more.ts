/** Views of a rule before it runs, one client, what was changed, new rows in a sheet, and mail. */
export const MORE_VIEWS = String.raw`
  function timeOf(moment) {
    var options = { hour: 'numeric', minute: '2-digit' };
    if (context.timeZone) options.timeZone = context.timeZone;
    try { return format(new Date(moment), options); } catch (e) { return format(new Date(moment), { hour: 'numeric', minute: '2-digit' }); }
  }
  function momentDay(moment) { return dayOf(new Date(moment)); }

  // --- an automation, before it runs --------------------------------------

  function turnOn() {
    if (ui.busy) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    callTool('workel_create_automation', Object.assign({}, data.rule, { idempotency_key: data.draft_id })).then(function (result) {
      ui.made = structured(result) || {};
      tell('turned on the automation "' + data.rule.name + '" (' + ui.made.id + '). Do not create it again.');
    }).catch(function (error) {
      if (usedBefore(error)) ui.closed = 'An automation was already made from this draft.';
      else ui.problem = 'It was not turned on. ' + (error.message || '');
    }).then(function () { ui.busy = false; draw(); });
  }

  function rule(into, label, text) {
    var line = add(into, 'li', 'rule');
    add(line, 'span', 'kind', label);
    // What Workel fills in when it runs, such as {late_tasks}.
    add(line, 'span', 'what', text.replace(/\{([a-z_]+)\}/g, function (all, key) { return '[' + key.replace(/_/g, ' ') + ']'; }));
  }

  VIEWS.automation = {
    icon: 'on_its_own',
    title: function () { return data.rule.name; },
    badge: function () { return ui.made ? 'On' : 'New automation'; },
    draw: function (body, foot) {
      var old = !ui.made && !fresh(data.drafted_at);
      var able = may('can_create') && !old && !ui.closed && !ui.made;
      if (ui.made) sentence(body, [['It is on.'], ' Workel runs it from now on, in your name.']);
      else sentence(body, able ? ['This is how it will run. Check it, then ', ['turn it on'], '.'] : ['This is how it will run.']);
      var lines = add(body, 'ul', 'rules');
      rule(lines, 'When', data.words.when);
      data.words.only_if.forEach(function (one, i) { rule(lines, i ? (data.words.any ? 'Or if' : 'And if') : 'Only if', one); });
      data.words.then.forEach(function (one, i) { rule(lines, i ? 'And then' : 'Then', one); });

      var hint = add(foot, 'span', 'hint' + (ui.problem ? ' problem' : ''));
      if (ui.made) {
        hint.textContent = 'Turn it off or change it any time in Workel.';
        foot.appendChild(outward('Open in Workel', ui.made.url));
        return;
      }
      if (!able) {
        hint.textContent = ui.closed || (old ? 'This draft is from an earlier day. Ask in the chat for a new one.' : 'To turn it on, say so in the chat.');
        return;
      }
      var lately = data.recent;
      hint.textContent = ui.problem || (!lately ? 'Nothing runs until you press this.'
        : !lately.length ? 'Nothing would have set it off in the last 30 days.'
        : 'In the last 30 days it would have run ' + (lately.length < 5 ? plural(lately.length, 'time') : 'at least 5 times') + ', last for “' + lately[0].title + '”.');
      foot.appendChild(hold(button(ui.busy ? 'Turning on' : 'Turn on', 'main', 'on', turnOn), ui.busy));
    }
  };

  // --- one client ---------------------------------------------------------

  function meetingRow(one) {
    var item = el('li');
    var what = add(add(item, 'div', 'task'), 'div', 'what');
    add(what, 'span', 'name', one.title || 'Meeting');
    var meta = add(what, 'div', 'meta');
    add(meta, 'span', '', dayName(momentDay(one.starts_at)) + ', ' + timeOf(one.starts_at));
    if (one.status === 'pending') meta.appendChild(dot('var(--risk)', 'Waiting for your answer'));
    else if (one.guest) add(meta, 'span', '', 'Booked by ' + one.guest);
    return item;
  }

  VIEWS.client = {
    icon: 'people',
    tool: 'workel_show_client',
    title: function () { return data.contact.company || data.contact.name; },
    badge: function () { return data.contact.company ? data.contact.name : 'Client'; },
    draw: function (body, foot) {
      var who = data.contact;
      var first = called(who.name, [who.name]);
      var projects = {};
      (data.projects || []).forEach(function (one) { projects[one.id] = one; });
      var open = data.tasks ? data.tasks.open : [];
      open.forEach(function (task) {
        var project = projects[task.project_id];
        if (project) { task.project = project.name; task.emoji = project.emoji; }
      });
      var ahead = (data.bookings || []).filter(function (one) { return !one.past && one.starts_at; });
      var next = ahead[0];
      var until = next ? momentDay(next.starts_at) : today();
      // Decided once: a ticked task must not jump to the other list.
      var before = open.filter(function (task) {
        if (task.before === undefined) task.before = !!task.due_date && daysAway(task.due_date) <= daysAway(until);
        return task.before;
      });
      var after = open.filter(function (task) { return !task.before; });
      // The API counts them all; the list may be a part.
      var late = data.tasks ? data.tasks.late - open.filter(function (task) { return task.late && isDone(task); }).length : 0;

      var parts = [];
      if (who.follow_up_on && daysAway(who.follow_up_on) < 0) parts.push([first], ' has been waiting since ' + shortDay(who.follow_up_on) + '. ');
      if (late > 0) parts.push([late === 1 ? 'One task is late' : spelled(late) + ' tasks are late'], next ? ', and you meet ' : '. ');
      else if (next) parts.push('You meet ');
      if (next) parts.push([onDay(until) + ' at ' + timeOf(next.starts_at)], '.');
      if (!parts.length) parts = data.tasks && open.length ? ['Nothing is late for ', [first], '.'] : ['Nothing is waiting with ', [first], '.'];
      sentence(body, parts);

      var facts = [];
      var logged = (state[who.id] || {}).note;
      if (data.tasks && data.tasks.total) {
        facts.push([data.tasks.done + open.filter(isDone).length + ' of ' + data.tasks.total, 'tasks done']);
      }
      if (data.time) facts.push([data.time.seconds ? hours(data.time.seconds) : '0h', 'this month']);
      if (who.last_contact_at || logged) facts.push([logged ? 'Today' : shortDay(momentDay(who.last_contact_at)), 'last contact']);
      if (data.form_answers && data.form_answers.length) facts.push([String(data.form_answers.length), data.form_answers.length === 1 ? 'form answered' : 'forms answered']);
      if (facts.length) {
        var tiles = add(body, 'div', 'facts');
        facts.forEach(function (fact) {
          var tile = add(tiles, 'div');
          add(tile, 'b', '', fact[0]);
          add(tile, 'span', '', fact[1]);
        });
      }

      if (before.length) {
        list(column(body, before.some(function (task) { return task.late; }) ? 'red' : 'violet', next ? 'Before you meet' : 'Due now', before.length),
          'before', before, 5, function (task) { return taskRow(task, true); });
      }
      if (ahead.length + after.length) {
        list(column(body, '', 'Coming up', ahead.length + after.length), 'after', ahead.concat(after), 5, function (one) {
          return one.starts_at ? meetingRow(one) : taskRow(one, true);
        });
      }
      if (data.tasks && !(data.projects || []).length) {
        add(body, 'p', 'note', 'No project has ' + (who.company || first) + ' as its client yet. Set it on a project in Workel to see its tasks here.');
      } else if (data.tasks && data.tasks.total - data.tasks.done > open.length) add(body, 'p', 'note', 'Here are the ' + open.length + ' due first.');

      var now = state[who.id] || {};
      if (ui.open) {
        add(body, 'div', 'gap');
        body.appendChild(contactPanel(who, 'call', now));
      }
      var from = ['contacts'];
      if (data.tasks) from.push('tasks');
      if (data.time) from.push('time');
      if (data.bookings) from.push('bookings');
      if (data.form_answers) from.push('forms');
      add(foot, 'span', 'hint' + (now.error ? ' problem' : ''), now.error || now.note
        || 'From ' + (from.length > 1 ? from.slice(0, -1).join(', ') + ' and ' : '') + from[from.length - 1]);
      if (may('can_log') && fresh(data.made_at) && !now.note) {
        foot.appendChild(hold(button('Log call', '', 'call-' + who.id, function () { flipContact(who, 'call'); }, 'call'), now.busy));
      }
      if (canAsk()) {
        foot.appendChild(button('Draft an email', 'main', 'email', function () { ask('Draft an email to the client on this card (contact ' + who.id + ').'); }));
      }
    }
  };

  // --- what was changed ---------------------------------------------------

  function appName() {
    return /claude/i.test(host) ? 'Claude' : /chatgpt|openai/i.test(host) ? 'ChatGPT' : /grok/i.test(host) ? 'Grok' : 'AI';
  }

  function changed(one) {
    var show = function (value) { return value === null ? 'none' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? shortDay(value) : value; };
    if (one.field === 'title') return 'Renamed from “' + one.from + '”';
    if (one.field === 'description') return 'Description changed';
    if (one.field === 'column') return show(one.from) + ' → ' + show(one.to);
    if (one.field === 'people') return (one.from || 'Nobody') + ' → ' + (one.to || 'Nobody');
    var label = one.field === 'due date' ? 'Due' : one.field.charAt(0).toUpperCase() + one.field.slice(1);
    return label + ' ' + show(one.from) + ' → ' + show(one.to);
  }

  function undo() {
    var ids = data.changes.filter(pickable).map(function (one) { return one.id; });
    if (ui.busy || !ids.length) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    callTool('workel_undo_changes', { ids: ids }).then(function (result) {
      ((structured(result) || {}).results || []).forEach(function (one) { ui.results[one.id] = one; });
      var back = ids.filter(function (id) { return (ui.results[id] || {}).undone; }).length;
      tell('undid ' + plural(back, 'change') + ' of ' + ids.length + ' chosen. Do not make those changes again.');
    }).catch(function (error) { ui.problem = 'Nothing was put back. ' + (error.message || ''); }).then(function () { ui.busy = false; draw(); });
  }
  function pickable(one) { return one.title !== null && !ui.off[one.id] && !ui.results[one.id]; }

  VIEWS.changes = {
    icon: 'undo',
    tool: 'workel_show_changes',
    title: function () { return data.latest ? 'What ' + appName() + ' just changed' : 'What ' + appName() + ' changed'; },
    badge: function () { return data.changes.length || ''; },
    draw: function (body, foot) {
      if (!ui.off) { ui.off = {}; ui.results = {}; }
      var all = data.changes;
      if (!all.length) { sentence(body, ['Nothing to put back. This covers tasks changed in the last seven days.']); return; }
      var done = all.filter(function (one) { return ui.results[one.id]; });
      var back = done.filter(function (one) { return ui.results[one.id].undone; }).length;
      var gone = all.filter(function (one) { return one.title === null; }).length;
      if (done.length) {
        sentence(body, [[back ? spelled(back) + (back === 1 ? ' change was' : ' changes were') + ' put back.' : 'Nothing was put back.'],
          back < done.length ? ' ' + spelled(done.length - back) + (done.length - back === 1 ? ' was' : ' were') + ' kept.' : '']);
      } else {
        sentence(body, [[spelled(all.length) + (all.length === 1 ? ' change' : ' changes')],
          data.latest && all[0].at ? (momentDay(all[0].at) === today() ? '' : ' ' + onDay(momentDay(all[0].at))) + ' at ' + timeOf(all[0].at) + '.' : ' in the last seven days.',
          gone === all.length ? ' The tasks are gone now.' : gone ? ' ' + spelled(gone) + ' can no longer be put back.' : all.length === 1 ? ' It can be put back.' : ' All of them can be put back.']);
      }

      // All of them, with no "show more": nobody should undo what they did not see.
      list(column(body, '', 'Changes', all.length), 'changes', all, all.length, function (one) {
        var item = el('li');
        var result = ui.results[one.id];
        var able = may('can_undo') && one.title !== null && !result;
        var row = add(item, able ? 'label' : 'div', 'task' + (ui.off[one.id] || one.title === null ? ' off' : ''));
        if (able) {
          row.appendChild(tick('pick', 'pick-' + one.id, one.title, !ui.off[one.id], ui.busy, function (on) {
            ui.off[one.id] = !on;
            row.className = 'task' + (on ? '' : ' off');
            ready();
          }));
        }
        var what = add(row, 'div', 'what');
        what.appendChild(name(one.title === null ? 'A task that is gone' : one.title, one.url));
        var meta = add(what, 'div', 'meta');
        if (result) add(meta, 'span', result.undone ? 'good' : 'problem', (!result.undone ? 'Kept. ' : one.kind === 'created' ? '' : 'Put back. ') + (result.note || ''));
        else if (one.kind === 'created') add(meta, 'span', '', 'New task');
        else one.changes.forEach(function (field) { add(meta, 'span', '', changed(field)); });
        return item;
      });

      var hint = add(foot, 'span', 'hint');
      var press = button('Undo', 'main', 'undo', undo);
      function ready() {
        var n = all.filter(pickable).length;
        press.firstChild.textContent = ui.busy ? 'Putting back' : 'Undo ' + plural(n, 'change');
        hold(press, ui.busy || !n);
        hint.className = 'hint' + (ui.problem ? ' problem' : '');
        hint.textContent = ui.problem || 'Your team’s later edits are kept.';
      }
      ready();
      if (may('can_undo') && all.some(function (one) { return one.title !== null && !ui.results[one.id]; })) foot.appendChild(press);
      else if (!done.length && gone < all.length) hint.textContent = 'To put these back, say so in the chat.';
    }
  };

  // --- new rows in a sheet ------------------------------------------------

  function letter(n) { return n < 26 ? String.fromCharCode(65 + n) : letter(Math.floor(n / 26) - 1) + letter(n % 26); }
  function place(column) {
    return column.split('').reduce(function (sum, one) { return sum * 26 + one.charCodeAt(0) - 64; }, 0) - 1;
  }
  function shown(value, grouped) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value !== 'number') return String(value);
    return !grouped ? String(value) : value.toLocaleString(context.locale || undefined, { maximumFractionDigits: 2 });
  }

  function addRows() {
    if (ui.busy) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    var n = data.new_rows.length;
    var args = { id: data.sheet.id, tab: data.sheet.tab.id, rows: data.new_rows, revision: data.sheet.revision, idempotency_key: data.draft_id };
    if (data.at <= data.last_row) args.before_row = data.at;
    callTool('workel_add_sheet_rows', args).then(function () {
      ui.added = true;
      tell('added ' + plural(n, 'row') + ' to the sheet "' + data.sheet.name + '" (' + data.sheet.id + ') at row ' + data.at + '. Do not add them again.');
      // Read again for what the totals come to now. The rows are in either way.
      var from = data.rows.length ? data.rows[0].row : data.at;
      return callTool('workel_get_sheet', { id: data.sheet.id, tab: data.sheet.tab.id, from_row: from, rows: data.rows.length + n })
        .then(function (result) { ui.now = structured(result); }).catch(function () {});
    }).catch(function (error) {
      if (usedBefore(error)) ui.closed = 'These rows were already added.';
      else ui.problem = 'Not added. ' + (error.message || '');
    }).then(function () { ui.busy = false; draw(); });
  }

  VIEWS.sheet_rows = {
    icon: 'sheet',
    title: function () { return data.sheet.name; },
    badge: function () { return data.sheet.tab_count > 1 ? data.sheet.tab.name : 'Sheet'; },
    draw: function (body, foot) {
      var n = data.new_rows.length;
      var old = !ui.added && !fresh(data.drafted_at);
      var able = may('can_add') && !old && !ui.closed && !ui.added;
      sentence(body, data.summary ? rich(data.summary) : [[plural(n, 'new row')], ' for this sheet.']);

      var fresher = ui.added && ui.now && ui.now.rows;
      var unknown = (fresher ? ui.now.not_calculated : data.not_calculated) || [];
      var isNew = function (row) { return row >= data.at && row < data.at + n; };
      var lines = [];
      if (fresher) lines = ui.now.rows.map(function (one) { return { row: one.row, cells: one.cells, fresh: isNew(one.row) }; });
      else {
        data.rows.forEach(function (one) {
          lines.push({ row: one.row < data.at ? one.row : one.row + n, cells: one.cells, was: one.row });
        });
        data.new_rows.forEach(function (values, i) {
          var cells = {};
          values.forEach(function (value, c) { cells[letter(c)] = value; });
          lines.push({ row: data.at + i, cells: cells, fresh: true });
        });
        lines.sort(function (a, b) { return a.row - b.row; });
      }
      var head = data.head && data.at > 1 ? data.head.cells : {};
      var most = [head].concat(lines.map(function (one) { return one.cells; })).reduce(function (wide, cells) {
        return Math.max.apply(null, [wide].concat(Object.keys(cells).map(function (key) { return place(key) + 1; })));
      }, 1);
      var columns = [];
      for (var c = 0; c < Math.min(most, 12); c += 1) columns.push(letter(c));
      var numeric = {};
      var grouped = {};
      columns.forEach(function (key) {
        numeric[key] = lines.some(function (one) { return typeof one.cells[key] === 'number'; })
          && !lines.some(function (one) { return typeof one.cells[key] === 'string' && !one.fresh; });
        // A column of nothing but 2025 and 2026 is more likely years than amounts.
        grouped[key] = lines.some(function (one) { var n = one.cells[key]; return typeof n === 'number' && (Math.abs(n) >= 10000 || n % 1 !== 0); });
      });

      var box = add(body, 'div', 'sheet-view');
      box.tabIndex = 0;
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', 'Rows of ' + data.sheet.name);
      var table = add(box, 'table');
      var top = add(add(table, 'thead'), 'tr');
      columns.forEach(function (key) {
        var cell = add(top, 'th', numeric[key] ? 'num' : '', head[key] === undefined ? key : shown(head[key]));
        cell.scope = 'col';
      });
      var rows = add(table, 'tbody');
      lines.forEach(function (one) {
        var line = add(rows, 'tr', one.fresh ? 'new' : '');
        columns.forEach(function (key, i) {
          var hidden = unknown.indexOf(key + (one.was || one.row)) !== -1;
          var value = one.cells[key];
          // A formula in a new row has no value until it is in.
          if (one.fresh && !fresher && typeof value === 'string' && value.charAt(0) === '=') hidden = true;
          var cell = add(line, 'td', numeric[key] ? 'num' : '', hidden ? '…' : shown(value, grouped[key]));
          if (hidden) cell.title = 'Worked out in Workel';
          if (one.fresh && i === 0) add(cell, 'span', 'count', ui.added ? 'Added' : 'New row');
        });
      });
      if (most > columns.length) add(body, 'p', 'note', 'Columns past ' + columns[columns.length - 1] + ' are not shown here.');

      var hint = add(foot, 'span', 'hint' + (ui.problem ? ' problem' : ''));
      if (ui.added) {
        hint.textContent = n === 1 ? 'The row is in your sheet.' : 'The rows are in your sheet.';
        foot.appendChild(outward('Open in Workel', data.sheet.url));
      } else if (!able) {
        hint.textContent = ui.closed || (old ? 'This draft is from an earlier day. Ask in the chat for a new one.' : 'To add ' + (n === 1 ? 'this' : 'these') + ', say so in the chat.');
      } else {
        hint.textContent = ui.problem || (n === 1 ? 'The row is added once you press this.' : 'The rows are added once you press this.');
        foot.appendChild(hold(button(ui.busy ? 'Adding' : n === 1 ? 'Add the row' : 'Add ' + n + ' rows', 'main', 'add', addRows), ui.busy));
      }
    }
  };

  // --- mail ---------------------------------------------------------------

  function writer(thread) { return thread.from ? thread.from.name || thread.from.email || 'Somebody' : 'Somebody'; }

  function saveDraft(thread) {
    var now = state[thread.id] || {};
    if (now.busy || !thread.draft.trim()) return;
    state[thread.id] = { busy: true };
    draw();
    callTool('workel_draft_mail_reply', { thread_id: thread.id, text: thread.draft.trim(), idempotency_key: data.card_id + '-' + thread.id }).then(function (result) {
      state[thread.id] = { saved: (structured(result) || {}).url || thread.url };
      ui.open = null;
      tell('saved a draft reply to the email "' + thread.subject + '" (' + thread.id + '). It is not sent. Do not save it again.');
    }).catch(function (error) {
      state[thread.id] = usedBefore(error) ? { saved: thread.url } : { error: 'Not saved. ' + (error.message || '') };
    }).then(draw);
  }

  function mailRow(thread) {
    var item = el('li');
    var row = add(item, 'div', 'row');
    var now = state[thread.id] || {};
    row.appendChild(avatar(writer(thread)));
    var what = add(row, 'div', 'what');
    what.appendChild(name(writer(thread), thread.url));
    add(what, 'span', 'soft', ' · ' + thread.subject);
    var line = thread.waiting_for || (thread.snippet ? '“' + thread.snippet + '”' : '');
    if (line) add(what, 'div', 'detail', line);
    var meta = add(what, 'div', 'meta');
    if (now.saved) add(meta, 'span', 'good', 'Draft saved. It is not sent yet.');
    else if (now.error) add(meta, 'span', 'problem', now.error);
    else if (thread.last_message_at) add(meta, 'span', '', dayName(momentDay(thread.last_message_at)));

    var ends = el('div', 'buttons');
    if (canAsk() && may('can_add_tasks') && !now.saved) {
      ends.appendChild(button('Make a task', 'ghost', 'task-' + thread.id, function () {
        ask('Make a task in Workel from the email thread ' + thread.id + '. Show it to me first.');
      }));
    }
    if (now.saved) ends.appendChild(outward('Open draft', now.saved));
    else if (thread.draft !== null) {
      ends.appendChild(button(ui.open === thread.id ? 'Hide draft' : 'See draft', 'main', 'draft-' + thread.id, function () {
        ui.open = ui.open === thread.id ? null : thread.id;
        ui.focus = ui.open ? 'text-' + thread.id : null;
        draw();
      }));
    } else if (canAsk() && may('can_draft')) {
      ends.appendChild(button('Draft a reply', 'main', 'ask-' + thread.id, function () {
        ask('Draft a reply to the email thread ' + thread.id + ' and show it to me on the card.');
      }));
    }
    if (ends.childNodes.length) row.appendChild(ends);
    if (ui.open !== thread.id || now.saved) return item;

    var box = add(item, 'div', 'composer');
    var to = add(box, 'div', 'to', 'To');
    add(to, 'b', '', writer(thread));
    var able = may('can_draft') && fresh(data.made_at);
    if (!able) { add(box, 'p', 'sent', thread.draft); return item; }
    var area = add(box, 'textarea');
    area.value = thread.draft;
    area.maxLength = 20000;
    area.readOnly = !!now.busy;
    area.setAttribute('aria-label', 'Reply to ' + writer(thread));
    area.setAttribute('data-key', 'text-' + thread.id);
    var grow = function () { area.style.height = 'auto'; area.style.height = area.scrollHeight + 2 + 'px'; };
    area.addEventListener('input', function () { thread.draft = area.value; grow(); hold(save, now.busy || !area.value.trim()); });
    requestAnimationFrame(grow);
    var save = button(now.busy ? 'Saving' : 'Save to drafts', 'main', 'save-' + thread.id, function () { saveDraft(thread); });
    add(box, 'div', 'under').appendChild(hold(save, now.busy || !thread.draft.trim()));
    return item;
  }

  VIEWS.mail = {
    icon: 'mail',
    tool: 'workel_show_mail',
    title: function () { return data.waiting ? 'Waiting on you' : 'Mail'; },
    badge: function () { return data.threads.length ? data.threads.length + (data.next_cursor ? '+' : '') : ''; },
    draw: function (body, foot) {
      var all = data.threads;
      if (!all.length) { sentence(body, [data.waiting ? 'Nobody is waiting for an answer from you.' : 'No emails here.']); return; }
      var left = all.filter(function (one) { return !(state[one.id] || {}).saved; });
      var people = left.map(writer).filter(function (one, i, list) { return list.indexOf(one) === i; });
      if (!data.waiting) sentence(body, [[plural(all.length, 'email') + (data.next_cursor ? ' or more' : '')], ', newest first.']);
      else if (!left.length) sentence(body, ['Every reply here is in your ', ['drafts'], '.']);
      else {
        sentence(body, (people.length < 4 ? names(people.map(function (one) { return called(one, people); })) : [[spelled(people.length) + ' people']])
          .concat(people.length === 1 ? ' is waiting for an answer.' : ' are waiting for an answer.'));
      }
      list(body, 'mail', all, 6, mailRow);
      if (may('can_draft')) add(foot, 'span', 'hint', 'Replies are saved as drafts. You send them.');
    }
  };
`;
