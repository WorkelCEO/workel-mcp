/** Views beyond tasks: who to get back to, a week in hours, what a form's answers say. */
export const WORK_VIEWS = String.raw`
  // --- who to get back to -------------------------------------------------

  var LATER = [['tomorrow', 'Tomorrow'], ['week', 'Next week'], ['month', 'In 4 weeks'], ['none', 'No follow-up']];
  function followUpDay(choice) {
    return choice === 'tomorrow' ? shift(today(), 1) : choice === 'week' ? nextMonday() : choice === 'month' ? shift(today(), 28) : null;
  }
  function laterOptions() {
    return LATER.map(function (one) {
      var day = followUpDay(one[0]);
      return one.concat(day ? dayName(day) : undefined);
    });
  }

  function saveFollowUp(contact, call, choice) {
    var now = state[contact.id] || {};
    if (now.busy) return;
    var typed = (ui.note || '').trim();
    now = state[contact.id] = { busy: true, logged: now.logged };
    draw();
    var said = [];
    var logged = !call || now.logged ? Promise.resolve() : callTool('workel_log_contact_activity', Object.assign(
      { contact_id: contact.id, kind: 'call', idempotency_key: data.card_id + '-call-' + contact.id }, typed ? { body: typed } : {}
    )).then(function () { now.logged = true; said.push('logged a call'); });
    logged.then(function () {
      if (!choice) return;
      return callTool('workel_update_contact', { id: contact.id, follow_up_on: followUpDay(choice) }).then(function () {
        contact.follow_up_on = followUpDay(choice);
        said.push(contact.follow_up_on ? 'moved the follow-up to ' + contact.follow_up_on : 'removed the follow-up');
      });
    }).then(function () {
      state[contact.id] = {
        note: (call ? 'Call logged. ' : '') + (choice ? (contact.follow_up_on ? 'Next: ' + dayName(contact.follow_up_on) : 'No follow-up') : '')
      };
      ui.open = null;
    }).catch(function (error) {
      state[contact.id] = {
        logged: now.logged || usedBefore(error),
        error: (now.logged ? 'The call is logged, but the follow-up was not moved. '
          : usedBefore(error) ? 'This call was already logged. Save again to set the follow-up. ' : 'Not saved. ' + (error.message || ''))
      };
    }).then(function () {
      if (said.length) tell(said.join(' and ') + ' for the contact "' + contact.name + '" (' + contact.id + ').');
      draw();
    });
  }

  function contactRow(contact) {
    var item = el('li');
    var row = add(item, 'div', 'row');
    var now = state[contact.id] || {};
    row.appendChild(avatar(contact.name));
    var what = add(row, 'div', 'what');
    add(what, 'span', 'name', contact.name);
    if (contact.company) add(what, 'span', 'soft', ' · ' + contact.company);
    if (contact.follow_up_note) add(what, 'div', 'detail', contact.follow_up_note);
    var meta = add(what, 'div', 'meta');
    if (now.note) add(meta, 'span', 'good', now.note);
    else {
      var late = daysAway(contact.follow_up_on) < 0;
      add(meta, 'span', late ? 'late' : '', late ? daysLate(contact.follow_up_on) : dayName(contact.follow_up_on));
      if (contact.last_contact_at) add(meta, 'span', '', 'Last contact ' + shortDay(dayOf(new Date(contact.last_contact_at))));
    }
    if (now.error) add(meta, 'span', 'problem', now.error);
    if (now.note) return item;

    var opened = openedOn(contact);
    var flip = function (kind) { flipContact(contact, kind); };
    var canCall = may('can_log') && fresh(data.made_at);
    var ends = el('div', 'buttons');
    if (may('can_update')) {
      ends.appendChild(hold(button('Move', 'ghost', 'move-' + contact.id, function () { flip('move'); }, 'calendar'), now.busy));
    }
    if (canCall) ends.appendChild(hold(button('Log call', 'main', 'call-' + contact.id, function () { flip('call'); }, 'call'), now.busy));
    if (ends.childNodes.length) row.appendChild(ends);
    if (opened) item.appendChild(contactPanel(contact, opened, now));
    return item;
  }

  function openedOn(contact) { return ui.open && ui.open.id === contact.id ? ui.open.what : null; }
  function flipContact(contact, kind) {
    var opened = openedOn(contact);
    ui.open = opened === kind ? null : { id: contact.id, what: kind };
    ui.note = '';
    ui.next = 'week';
    ui.focus = opened === kind ? null : kind === 'call' ? 'note-' + contact.id : 'move-' + contact.id;
    draw();
  }

  // The few fields under a contact: a new follow-up day, or what came of a call.
  function contactPanel(contact, opened, now) {
    var panel = el('div', 'panel');
    var fields = add(panel, 'div', 'what');
    if (opened === 'move') {
      add(fields, 'h3', '', 'When will you get back to ' + contact.name + '?');
      add(fields, 'div', 'fields').appendChild(segments('later-' + contact.id, 'New follow-up day', laterOptions(), null, now.busy,
        function (choice) { saveFollowUp(contact, false, choice); }));
      return panel;
    }
    var note = el('input');
    note.type = 'text';
    note.maxLength = 1000;
    note.placeholder = 'What came of it? (optional)';
    note.setAttribute('aria-label', 'What came of the call');
    note.setAttribute('data-key', 'note-' + contact.id);
    note.value = ui.note || '';
    note.readOnly = !!(now.busy || now.logged);
    note.addEventListener('input', function () { ui.note = note.value; });
    add(fields, 'div', 'fields').appendChild(note);
    if (may('can_update')) {
      add(fields, 'p', 'note', 'Next follow-up');
      add(fields, 'div', 'fields').appendChild(segments('next-' + contact.id, 'Next follow-up', laterOptions(), ui.next, now.busy,
        function (choice) { ui.next = choice; draw(); }));
    }
    var save = add(panel, 'div', 'buttons');
    save.appendChild(hold(button(now.busy ? 'Saving' : 'Save', 'main', 'save-' + contact.id, function () {
      saveFollowUp(contact, true, may('can_update') ? ui.next : null);
    }), now.busy));
    return panel;
  }

  VIEWS.follow_ups = {
    icon: 'people',
    tool: 'workel_show_follow_ups',
    title: function () { return 'Follow-ups'; },
    badge: function () { return data.total ? data.total + (data.total_is_minimum ? '+' : '') : ''; },
    draw: function (body) {
      var left = data.contacts.filter(function (one) { return !(state[one.id] || {}).note; });
      var all = data.contacts.map(function (one) { return one.name; });
      var short = function (one) { return called(one.name, all); };
      var hidden = data.total - data.contacts.length;
      if (!data.contacts.length) { sentence(body, ['Nobody is waiting for you.']); return; }
      var late = left.filter(function (one) { return daysAway(one.follow_up_on) < 0; });
      var due = left.filter(function (one) { return daysAway(one.follow_up_on) === 0; });
      var parts = [];
      if (late.length === 1) {
        var away = daysAway(late[0].follow_up_on);
        parts.push([short(late[0])], ' has been waiting since ' + (away === -1 ? 'yesterday' : onDay(late[0].follow_up_on).slice(3)) + '.');
      } else if (late.length) parts.push([spelled(late.length + hidden) + ' people'], ' have been waiting, ', [short(late[0])], ' the longest.');
      if (due.length) {
        if (parts.length) parts.push(' ');
        parts = parts.concat(due.length < 4 ? names(due.map(short)) : [[spelled(due.length) + ' people']], due.length === 1 ? ' is due today.' : ' are due today.');
      }
      if (!parts.length) parts = left.length ? ['Nobody is waiting yet. ', [short(left[0])], ' is next, ' + onDay(left[0].follow_up_on) + '.'] : ['You got back to everyone here.'];
      sentence(body, parts);
      list(body, 'contacts', data.contacts, 5, contactRow);
      if (hidden > 0) add(body, 'p', 'note', 'Here are the ' + data.contacts.length + ' waiting longest. Refresh for the rest.');
    }
  };

  // --- a week in hours ----------------------------------------------------

  var HUES = ['var(--accent)', 'var(--meeting)', 'var(--other)', 'var(--risk)'];

  function hours(seconds) {
    var minutes = Math.round(seconds / 60);
    var whole = Math.floor(minutes / 60);
    var rest = minutes % 60;
    return whole ? whole + 'h' + (rest ? ' ' + rest + 'm' : '') : rest + 'm';
  }

  // Nine in the morning on that day, where the person is.
  function nineOn(day) {
    var wanted = Date.parse(day + 'T09:00:00Z');
    var options = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' };
    if (context.timeZone) options.timeZone = context.timeZone;
    var seen = {};
    try {
      new Intl.DateTimeFormat('en-US', options).formatToParts(new Date(wanted)).forEach(function (part) { seen[part.type] = part.value; });
    } catch (e) { return new Date(day + 'T09:00:00').toISOString(); }
    var there = Date.UTC(+seen.year, seen.month - 1, +seen.day, +seen.hour, +seen.minute, +seen.second);
    return new Date(wanted - (there - wanted)).toISOString();
  }

  // The seven days, each with its seconds per project, and the projects, largest first.
  function week() {
    var days = [];
    for (var i = 0; i < 7; i += 1) days.push({ day: shift(data.from, i), total: 0, parts: {} });
    var projects = {};
    data.entries.forEach(function (entry) {
      if (!entry.started_at) return;
      var here = days.filter(function (one) { return one.day === dayOf(new Date(entry.started_at)); })[0];
      if (!here) return;
      var seconds = entry.running ? Math.max(entry.seconds || 0, (Date.now() - Date.parse(entry.started_at)) / 1000) : entry.seconds || 0;
      var key = entry.project || 'No project';
      if (!projects[key]) projects[key] = { name: key, emoji: entry.emoji, total: 0 };
      projects[key].total += seconds;
      here.total += seconds;
      here.parts[key] = (here.parts[key] || 0) + seconds;
    });
    var order = Object.keys(projects).map(function (key) { return projects[key]; }).sort(function (a, b) { return b.total - a.total; });
    if (order.length > HUES.length) {
      var rest = order.splice(HUES.length - 1);
      var other = { name: 'Everything else', total: 0, of: rest.map(function (one) { return one.name; }) };
      rest.forEach(function (one) { other.total += one.total; });
      order.push(other);
    }
    order.forEach(function (one, i) { one.hue = one.of ? 'var(--ink-subtle)' : HUES[i]; });
    return {
      projects: order,
      total: days.reduce(function (sum, one) { return sum + one.total; }, 0),
      // A weekend is only worth a column when there was work in it.
      days: days.filter(function (one) { var at = toDate(one.day).getUTCDay(); return one.total || (at !== 0 && at !== 6); })
    };
  }

  function logTime(day) {
    var task = data.tasks.filter(function (one) { return one.id === ui.task; })[0];
    if (ui.busy || !task) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    var start = nineOn(day);
    callTool('workel_log_time', {
      task_id: task.id, duration_minutes: +ui.minutes, started_at: start, idempotency_key: data.card_id + '-' + day
    }).then(function () {
      data.entries.push({ started_at: start, seconds: ui.minutes * 60, project: task.project, emoji: task.emoji });
      tell('logged ' + hours(ui.minutes * 60) + ' on ' + labelled(task) + ' for ' + day + '.');
      ui.day = undefined;
      ui.task = '';
    }).catch(function (error) {
      ui.problem = usedBefore(error) ? 'Time was already added to this day. Refresh to see it.' : 'Not saved. ' + (error.message || '');
    }).then(function () { ui.busy = false; draw(); });
  }

  VIEWS.hours = {
    icon: 'timer',
    tool: 'workel_show_hours',
    title: function () { return data.title || shortDay(data.from) + ' to ' + shortDay(shift(data.from, 6)); },
    badge: function () { var total = week().total; return total ? hours(total) + (data.total_is_minimum ? '+' : '') : ''; },
    draw: function (body) {
      var now = week();
      var weekday = function (day) { return format(toDate(day), { weekday: 'long' }); };
      var gaps = now.days.filter(function (one) { return !one.total && daysAway(one.day) < 0; });
      var able = may('can_log') && data.tasks.length > 0 && fresh(data.made_at);
      if (ui.day === undefined) ui.day = able && gaps.length ? gaps[0].day : null;

      var top = now.projects[0];
      var parts = !now.total ? ['No time tracked in these days yet.']
        : top.total > now.total / 2 && top.name !== 'No project' ? ['Most of your time went to ', [top.name], '.']
        : ['You tracked ', [hours(now.total)], now.projects.length > 1 ? ' across ' + now.projects.length + (top && now.projects[now.projects.length - 1].of ? ' or more' : '') + ' projects.' : '.'];
      if (now.total && gaps.length) {
        if (gaps.length > 3) parts.push(' ', [spelled(gaps.length) + ' days'], ' are still empty.');
        else parts = parts.concat(' ', names(gaps.map(function (one) { return weekday(one.day); })), gaps.length === 1 ? ' is still empty.' : ' are still empty.');
      }
      sentence(body, parts);

      // A short day should look short, so the scale never drops below eight hours.
      var most = Math.max.apply(null, now.days.map(function (one) { return one.total; }).concat(8 * 3600));
      var chart = add(body, 'div', 'week');
      now.days.forEach(function (one) {
        var box = add(chart, 'div', 'day');
        var empty = !one.total && able && daysAway(one.day) <= 0;
        add(box, 'div', 'v', one.total ? hours(one.total) : '');
        var stack = el(empty ? 'button' : 'div', 'stack');
        if (empty) {
          stack.type = 'button';
          stack.appendChild(icon('timer', 18));
          stack.setAttribute('aria-label', 'Add time for ' + weekday(one.day));
          stack.setAttribute('aria-pressed', ui.day === one.day ? 'true' : 'false');
          stack.setAttribute('data-key', 'day-' + one.day);
          stack.addEventListener('click', function () { if (!ui.busy) { ui.day = one.day; ui.problem = ''; draw(); } });
        } else {
          now.projects.slice().reverse().forEach(function (project) {
            var seconds = (project.of || [project.name]).reduce(function (sum, key) { return sum + (one.parts[key] || 0); }, 0);
            if (!seconds) return;
            var piece = add(stack, 'i');
            piece.title = project.name + ', ' + hours(seconds);
            piece.style.setProperty('--fill', project.hue);
            piece.style.height = Math.round(seconds / most * 112) + 'px';
          });
        }
        box.appendChild(stack);
        add(box, 'div', 'd', format(toDate(one.day), { weekday: 'short' }) + ' ' + toDate(one.day).getUTCDate());
      });
      if (now.total) {
        var legend = add(body, 'div', 'legend');
        now.projects.forEach(function (project) {
          var line = legend.appendChild(dot(project.hue, withMark(project.emoji, project.name)));
          add(line, 'b', '', hours(project.total));
        });
      } else add(body, 'div', 'legend');

      if (able && ui.day) {
        var panel = add(body, 'div', 'panel');
        var what = add(panel, 'div', 'what');
        add(what, 'h3', '', 'Add time for ' + weekday(ui.day) + '?');
        var fields = add(what, 'div', 'fields');
        fields.appendChild(dropdown('task', 'Task', [['', 'Choose a task']].concat(data.tasks.map(function (task) {
          return [task.id, withMark(task.emoji, task.title)];
        })), ui.task || '', ui.busy, function (id) { ui.task = id; draw(); }));
        ui.minutes = ui.minutes || '60';
        fields.appendChild(dropdown('minutes', 'How long', [15, 30, 45, 60, 90, 120, 180, 240, 300, 360, 420, 480].map(function (n) {
          return [String(n), hours(n * 60)];
        }), ui.minutes, ui.busy, function (n) { ui.minutes = n; }));
        if (ui.problem) add(what, 'p', 'note problem', ui.problem);
        var ends = add(panel, 'div', 'buttons');
        ends.appendChild(hold(button('Ignore', 'ghost', 'ignore', function () { ui.day = null; draw(); }), ui.busy));
        ends.appendChild(hold(button(ui.busy ? 'Adding' : 'Add time', 'main', 'add', function () { logTime(ui.day); }), ui.busy || !ui.task));
      }
      if (data.total_is_minimum) add(body, 'p', 'note', 'Only some of the entries were read, so the totals may be higher.');
    }
  };

  // --- what people answered -----------------------------------------------

  function bars(into, question) {
    var most = question.answered;
    question.options.forEach(function (option) {
      var row = add(into, 'div', 'answer');
      if (option.count) add(row, 'i').style.width = (option.count / most * 100) + '%';
      add(row, 'span', '', option.label);
      add(row, 'b', '', option.count);
    });
  }

  VIEWS.form = {
    icon: 'form',
    tool: 'workel_show_form_results',
    badge: function () { return data.total ? plural(data.total, 'answer') : ''; },
    draw: function (body) {
      if (!data.read) { sentence(body, ['Nobody has answered yet.']); return; }
      var parts = [[data.total === 1 ? 'One person' : data.total + ' people'], ' answered.'];
      var scale = data.questions.filter(function (one) { return one.kind === 'scale'; })[0];
      var choice = data.questions.filter(function (one) {
        return one.kind === 'choice' && (one.options.length === 1 || one.options[0].count > one.options[1].count);
      })[0];
      if (scale) parts.push(' “' + scale.label + '” got ', [scale.average + ' of ' + scale.top], ' on average.');
      else if (choice) parts.push(' For “' + choice.label + '”, most said ', [choice.options[0].label], '.');
      sentence(body, parts);

      var counted = data.questions.filter(function (one) { return one.kind !== 'text'; });
      if (counted.length) {
        var grid = add(body, 'div', 'pair answers');
        counted.forEach(function (question) {
          var box = add(grid, 'section', 'question');
          var title = add(box, 'h2', '', question.label);
          if (question.kind === 'scale') add(title, 'span', 'count', question.average + ' of ' + question.top);
          bars(box, question);
          if (question.several) add(box, 'p', 'note', 'People could pick more than one.');
          if (question.more_options) add(box, 'p', 'note', 'And ' + plural(question.more_options, 'other answer') + '.');
        });
      }
      data.questions.filter(function (one) { return one.kind === 'text'; }).forEach(function (question) {
        var box = add(body, 'section', 'question written');
        add(box, 'h2', '', question.label);
        list(box, 'said-' + question.label, question.comments, 2, function (one) {
          var item = el('li', 'said');
          add(item, 'p', '', one.text);
          add(item, 'small', '', [one.name, one.at ? dayName(dayOf(new Date(one.at))) : ''].filter(Boolean).join(' · '));
          return item;
        });
      });
      if (!data.questions.length) add(body, 'p', 'quiet', 'None of the questions can be counted. Ask in the chat to read the answers one by one.');
      if (data.read < data.total) add(body, 'p', 'note', 'Counted from the newest ' + data.read + ' answers.');
      if (data.more_questions) add(body, 'p', 'note', 'And ' + plural(data.more_questions, 'more question') + ' in Workel.');
    }
  };
`;
