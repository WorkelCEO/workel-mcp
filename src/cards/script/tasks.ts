/** Views of tasks: a list, a board, a day, late ones, who is busy, how a project is going. */
export const TASK_VIEWS = String.raw`
  // --- one task -----------------------------------------------------------

  function change(task, fields, line) {
    if ((state[task.id] || {}).busy) return;
    state[task.id] = { busy: true, wants: fields.completed };
    draw();
    callTool('workel_update_task', Object.assign({ id: task.id }, fields)).then(function (result) {
      settle(task, fields, structured(result) || {});
      tell(line);
      draw();
    }).catch(function (error) {
      state[task.id] = { error: 'Not saved. ' + (error.message || '') };
      draw();
    });
  }

  function settle(task, fields, saved) {
    state[task.id] = {};
    // A repeating task that is finished comes back open, on its next day.
    if (fields.completed && saved.completed === false && saved.due_date) {
      state[task.id].note = 'Done. Next: ' + dayName(saved.due_date);
    }
    ['completed', 'due_date', 'due_time', 'column_id'].forEach(function (key) {
      if (saved[key] !== undefined) task[key] = saved[key];
      else if (fields[key] !== undefined) task[key] = fields[key];
    });
  }

  function isDone(task) { return !!(task.completed || (state[task.id] || {}).note); }
  function isLate(task) { return !!task.due_date && !isDone(task) && daysAway(task.due_date) < 0; }
  function labelled(task) { return 'the task "' + task.title + '" (' + task.id + ')'; }

  function taskMeta(task, withProject) {
    var meta = el('div', 'meta');
    var now = state[task.id] || {};
    if (task.completed) add(meta, 'span', 'good', 'Done');
    else if (now.note) add(meta, 'span', 'good', now.note);
    else {
      if (isLate(task)) add(meta, 'span', 'late', daysLate(task.due_date));
      else if (task.due_date) add(meta, 'span', '', dayName(task.due_date) + (task.due_time ? ', ' + clock(task.due_time) : ''));
      if (task.priority === 'urgent') meta.appendChild(dot('var(--late)', 'Urgent'));
      if (task.priority === 'high') meta.appendChild(dot('var(--risk)', 'High'));
    }
    if (withProject && task.project) add(meta, 'span', '', withMark(task.emoji, task.project));
    if (task.assignees && task.assignees.length) {
      var more = task.assignees.length - 1;
      add(meta, 'span', '', task.assignees[0] + (more ? ' +' + more : ''));
    }
    if (now.error) add(meta, 'span', 'problem', now.error);
    return meta;
  }

  function taskRow(task, withProject, tickBox) {
    var item = el('li');
    var row = add(item, 'div', 'task' + (isDone(task) ? ' finished' : ''));
    var now = state[task.id] || {};
    if (tickBox) row.appendChild(tickBox);
    else if (may('can_update')) {
      row.appendChild(tick('done', 'done-' + task.id, 'Done: ' + task.title, now.busy && now.wants !== undefined ? now.wants : isDone(task),
        now.busy || now.note, function (checked) {
          change(task, { completed: checked }, (checked ? 'marked done ' : 'reopened ') + labelled(task) + '.');
        }));
    }
    var what = add(row, 'div', 'what');
    what.appendChild(name(task.title || 'Untitled', task.url));
    var meta = taskMeta(task, withProject);
    if (meta.childNodes.length) what.appendChild(meta);
    return item;
  }

  // --- a list -------------------------------------------------------------

  // Decided once: a row must not jump to another column when it is ticked.
  function groupOf(task) {
    if (!task.group) {
      var away = task.due_date ? daysAway(task.due_date) : null;
      task.group = task.completed ? 'done' : task.only_you ? 'own' : away === null ? 'undated' : away < 0 ? 'late' : away === 0 ? 'today' : 'later';
    }
    return task.group;
  }
  var GROUPS = [
    ['late', 'red', 'Overdue'], ['today', 'violet', 'Today'], ['later', '', 'Coming up'],
    ['undated', '', 'No date'], ['own', '', 'Only you can see these'], ['done', 'green', 'Done']
  ];

  function taskSentence() {
    if (data.total > data.tasks.length) return ['The first ', [data.tasks.length + ' of ' + data.total + (data.total_is_minimum ? ' or more' : '')], ', soonest first.'];
    var left = data.tasks.filter(function (task) { return !isDone(task); });
    var late = left.filter(isLate).length;
    var due = left.filter(function (task) { return task.due_date && daysAway(task.due_date) === 0; }).length;
    if (!left.length) return [[data.tasks.length === 1 ? 'It is done.' : 'All of these are done.']];
    if (late && due) return [[late === 1 ? 'One is late' : spelled(late) + ' are late'], ' and ', [spelled(due).toLowerCase() + (due === 1 ? ' is' : ' are') + ' due today'], '.'];
    if (late) return [[late === 1 ? 'One is late.' : spelled(late) + ' are late.'], left.length > late ? ' Nothing else is due today.' : ''];
    if (due) return [[due === 1 ? 'One task' : spelled(due) + ' tasks'], (due === 1 ? ' is' : ' are') + ' due today.'];
    var next = left.filter(function (task) { return task.due_date; })[0];
    return next ? ['Nothing is late. The next one is due ', [onDay(next.due_date)], '.'] : ['Nothing here has a due date yet.'];
  }

  // From their own Inbox and private projects, where the person let this connection see them.
  function ownWords(tasks) {
    var own = tasks.filter(function (task) { return task.only_you && !task.completed; }).length;
    return own ? [' ' + spelled(own) + (own === 1 ? ' is' : ' are') + ' only visible to you.'] : [];
  }

  VIEWS.tasks = {
    icon: 'tasks',
    tool: 'workel_show_tasks',
    badge: function () { return data.total ? data.total + (data.total_is_minimum ? '+' : '') : ''; },
    draw: function (body) {
      if (!data.tasks.length) { sentence(body, ['Nothing here. You are all caught up.']); return; }
      sentence(body, taskSentence().concat(ownWords(data.tasks)));
      GROUPS.forEach(function (group) {
        var here = data.tasks.filter(function (task) { return groupOf(task) === group[0]; });
        if (here.length) list(column(body, group[1], group[2], here.length), group[0], here, 6, function (task) { return taskRow(task, true); });
      });
      if (data.total > data.tasks.length) add(body, 'p', 'note', 'Ask in the chat to narrow it down.');
    }
  };

  // --- a day --------------------------------------------------------------

  function eventRow(item) {
    var line = el('li');
    var row = add(line, 'div', 'row');
    add(row, 'div', 'time', !item.all_day && item.start_time ? clock(item.start_time) : 'All day');
    add(row, 'span', 'bar');
    var what = add(row, 'div', 'what');
    add(what, 'span', 'name', item.title || 'Untitled');
    var meta = el('div', 'meta');
    if (!item.all_day && item.end_time) add(meta, 'span', '', 'Until ' + clock(item.end_time));
    if (item.end_day && item.end_day !== item.date) add(meta, 'span', '', shortDay(item.date) + ' to ' + shortDay(item.end_day));
    if (item.location) add(meta, 'span', '', item.location);
    if (meta.childNodes.length) what.appendChild(meta);
    return line;
  }

  VIEWS.day = {
    icon: 'calendar',
    tool: 'workel_show_day',
    title: function () {
      if (data.title) return data.title;
      var full = format(toDate(data.date), { weekday: 'long', month: 'long', day: 'numeric' });
      return Math.abs(daysAway(data.date)) < 2 ? dayName(data.date) + ', ' + full : full;
    },
    draw: function (body) {
      var tasks = data.tasks || [];
      var events = data.events;
      var parts = [];
      if (events.length) {
        var timed = events.filter(function (one) { return !one.all_day && one.start_time; })[0];
        parts.push([spelled(events.length) + (events.length === 1 ? ' event' : ' events')]);
        if (timed && events.length > 1) parts.push(', the first at ' + clock(timed.start_time));
      }
      if (tasks.length) {
        var due = data.total + (data.total_is_minimum ? ' or more' : '') + (data.total === 1 ? ' task' : ' tasks');
        parts.push(events.length ? ', and ' : '', [due], ' due');
      }
      sentence(body, parts.length ? parts.concat('.', ownWords(tasks)) : ['Nothing on this day.']);
      if (events.length) list(add(body, 'div', tasks.length ? 'events' : ''), 'events', events, 8, eventRow);
      if (tasks.length) {
        var own = tasks.filter(function (task) { return task.only_you; });
        var shared = tasks.filter(function (task) { return !task.only_you; });
        var rowOf = function (task) { return taskRow(task, true); };
        if (shared.length) list(column(body, 'violet', 'Tasks due', data.total - own.length + (data.total_is_minimum ? '+' : '')), 'tasks', shared, 6, rowOf);
        if (own.length) list(column(body, '', 'Only you can see these', own.length), 'own', own, 6, rowOf);
        if (data.total > tasks.length) add(body, 'p', 'note', 'Here are the first ' + tasks.length + '. Ask in the chat to narrow it down.');
      }
      if (data.repeats_missing) add(body, 'p', 'note', 'Repeating events may be missing from this day.');
    }
  };

  // --- a board ------------------------------------------------------------

  function moveButton(task, target, way) {
    var node = button('', 'ghost icon', way + '-' + task.id, function () {
      change(task, { column_id: target.id }, 'moved ' + labelled(task) + ' to "' + target.name + '".');
    }, way);
    node.title = 'Move to ' + target.name;
    node.setAttribute('aria-label', 'Move to ' + target.name + ': ' + task.title);
    return hold(node, (state[task.id] || {}).busy);
  }

  VIEWS.board = {
    icon: 'board',
    tool: 'workel_show_board',
    draw: function (body) {
      if (!data.columns.length) { sentence(body, ['This project has no columns yet.']); return; }
      var working = data.columns.filter(function (one) { return !one.is_done; });
      var hidden = working.reduce(function (sum, one) { return sum + one.not_shown; }, 0);
      var atLeast = working.some(function (one) { return one.at_least; });
      var left = data.tasks.filter(function (task) { return !isDone(task); });
      var late = left.filter(isLate).length;
      var total = left.length + hidden;
      if (!total) sentence(body, ['Nothing is open on this board.']);
      else {
        // Each column sends its soonest, so with some left out the late ones are a minimum.
        sentence(body, [[plural(total, 'open task') + (atLeast ? ' or more' : '')], late ? ', ' : ', none of them late.',
          late ? [(hidden && late > 7 ? 'at least ' : '') + late + ' late'] : '', late ? '.' : '']);
      }

      var board = add(body, 'div', 'board');
      // Reachable by keyboard: the columns scroll sideways.
      board.tabIndex = 0;
      board.setAttribute('role', 'group');
      board.setAttribute('aria-label', 'Columns');
      data.columns.forEach(function (one) {
        var here = data.tasks.filter(function (task) { return task.column_id === one.id; });
        // What was counted but not sent, corrected for what was moved since.
        var count = one.not_shown + here.length;
        var at = working.indexOf(one);
        var box = column(board, one.is_done ? 'green' : at < 1 ? '' : ['violet', 'amber', 'blue'][(at - 1) % 3], one.name, count + (one.at_least ? '+' : ''));
        if (here.length) {
          list(box, 'column-' + one.id, here, 4, function (task) {
            var item = taskRow(task);
            if (may('can_update') && !isDone(task)) {
              var moves = el('div', 'moves');
              if (at > 0) moves.appendChild(moveButton(task, working[at - 1], 'back'));
              if (at > -1 && at < working.length - 1) moves.appendChild(moveButton(task, working[at + 1], 'on'));
              if (moves.childNodes.length) item.firstChild.appendChild(moves);
            }
            return item;
          });
        }
        if (one.not_shown && !one.is_done) add(box, 'p', 'note', 'And ' + one.not_shown + ' more in Workel.');
        if (!here.length && one.is_done) add(box, 'p', 'quiet', count ? 'Finished tasks are counted, not listed.' : 'Nothing finished yet.');
        else if (!count) add(box, 'p', 'quiet', 'No tasks.');
      });
    }
  };

  // --- late tasks ---------------------------------------------------------

  function planned() { return data.tasks.filter(function (task) { return ui.plan[task.id]; }); }
  function newDay(plan) { return plan === 'today' ? today() : nextMonday(); }

  function savePlan() {
    var rows = planned();
    if (ui.busy || !rows.length) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    var saved = [];
    // One after the other, so each row can say what became of it.
    rows.reduce(function (before, task) {
      return before.then(function () {
        var plan = ui.plan[task.id];
        var fields = plan === 'done' ? { completed: true } : { due_date: newDay(plan) };
        return callTool('workel_update_task', Object.assign({ id: task.id }, fields)).then(function (result) {
          settle(task, fields, structured(result) || {});
          if (plan !== 'done') state[task.id].note = 'Moved to ' + dayName(task.due_date);
          delete ui.plan[task.id];
          ui.saved += 1;
          saved.push(plan === 'done' ? 'marked done ' + labelled(task) : 'moved ' + labelled(task) + ' to ' + task.due_date);
        }).catch(function (error) {
          state[task.id] = { error: 'Not saved. ' + (error.message || '') };
          ui.problem = 'Some changes were not saved. You can try those again.';
        });
      });
    }, Promise.resolve()).then(function () {
      ui.busy = false;
      if (saved.length) tell(saved.join('; ') + '.');
      draw();
    });
  }

  VIEWS.late = {
    icon: 'tasks',
    tool: 'workel_show_late_tasks',
    title: function () { return 'Late tasks'; },
    badge: function () { return data.total ? data.total + (data.total_is_minimum ? '+' : '') : ''; },
    draw: function (body, foot) {
      if (!data.tasks.length) { sentence(body, ['Nothing is late. You are all caught up.']); return; }
      if (!ui.plan) { ui.plan = {}; ui.saved = 0; }
      var act = may('can_update');
      var left = data.tasks.filter(function (task) { return !(state[task.id] || {}).note && !task.completed; });
      var count = left.length + data.total - data.tasks.length;
      if (!count) sentence(body, [['All sorted.'], ' Nothing is late any more.']);
      else {
        sentence(body, [[spelled(count) + (data.total_is_minimum ? ' or more' : '') + (count === 1 ? ' task' : ' tasks')],
          (ui.saved ? (count === 1 ? ' is' : ' are') + ' still late.' : ' slipped.') + (act ? ' Pick a new day, or tick what is already done.' : '')]);
      }
      var box = column(body, count ? 'red' : 'green', count ? 'Overdue' : 'Sorted', data.total + (data.total_is_minimum ? '+' : ''));
      list(box, 'late', data.tasks, data.tasks.length, function (task) {
        var over = task.completed || (state[task.id] || {}).note;
        var plan = ui.plan[task.id];
        var set = function (value) {
          ui.plan[task.id] = ui.plan[task.id] === value ? null : value;
          draw();
        };
        var box = act ? tick('done', 'done-' + task.id, 'Done: ' + task.title, task.completed || plan === 'done', ui.busy || over, function () { set('done'); }) : null;
        var item = taskRow(task, true, box);
        // Only a ticked task reads as finished; a moved one is still to do.
        item.firstChild.className = 'task' + (task.completed || plan === 'done' || /^Done/.test((state[task.id] || {}).note || '') ? ' finished' : '');
        if (act && !over) {
          item.firstChild.appendChild(segments('day-' + task.id, 'New day for ' + task.title,
            [['today', 'Today'], ['next', 'Next week', shortDay(nextMonday())]], plan, ui.busy, set));
        }
        return item;
      });
      if (data.total > data.tasks.length) add(body, 'p', 'note', 'Here are the ' + data.tasks.length + ' most recent. Refresh for the rest once these are sorted.');
      if (!act || !left.length) return;
      var n = planned().length;
      var stay = left.length - n;
      add(foot, 'span', 'hint' + (ui.problem ? ' problem' : ''), ui.problem || (!n ? 'Nothing changes until you press Save.'
        : stay ? spelled(stay) + (stay === 1 ? ' task stays as it is.' : ' tasks stay as they are.') : ''));
      foot.appendChild(hold(button(ui.busy ? 'Saving' : n ? 'Save ' + plural(n, 'change') : 'Save', 'main', 'save', savePlan), ui.busy || !n));
    }
  };

  // --- who is busy --------------------------------------------------------

  var LOAD = {
    late: ['var(--late)', 'Late'], at_risk: ['var(--risk)', 'At risk'],
    on_track: ['var(--accent)', 'On track'], room: ['var(--done)', 'Has room']
  };

  function hand() {
    var plan = data.suggestion;
    var chosen = plan.tasks.filter(function (task) { return !ui.off[task.id] && !ui.moved[task.id]; });
    if (ui.busy || !chosen.length) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    chosen.reduce(function (before, task) {
      return before.then(function () {
        // Who it belongs to may have changed since the card was drawn.
        return callTool('workel_get_task', { id: task.id }).then(function (result) {
          var ids = (structured(result) || {}).assignee_ids || [];
          if (ids.indexOf(plan.from.id) === -1) throw new Error(plan.from.name + ' no longer has "' + task.title + '".');
          var next = ids.filter(function (id) { return id !== plan.from.id && id !== plan.to.id; }).concat(plan.to.id);
          return callTool('workel_update_task', { id: task.id, assignee_ids: next });
        }).then(function () {
          ui.moved[task.id] = true;
          tell('moved ' + labelled(task) + ' from ' + plan.from.name + ' to ' + plan.to.name + '.');
        }).catch(function (error) { ui.problem = 'Not everything was moved. ' + (error.message || ''); });
      });
    }, Promise.resolve()).then(function () {
      var kept = ui;
      kept.busy = false;
      if (kept.problem) { draw(); return; }
      // The counts behind the bars have changed; the answer to the press stays.
      return fetchAgain().then(function (result) {
        var next = structured(result);
        if (next && next.card === 'load') { next.suggestion = plan; data = next; }
      }).catch(function () {}).then(draw);
    });
  }

  function suggestion(body) {
    var plan = data.suggestion;
    var all = data.people.map(function (one) { return one.name; });
    var from = called(plan.from.name, all);
    var to = called(plan.to.name, all);
    var moved = plan.tasks.filter(function (task) { return ui.moved[task.id]; });
    var panel = add(body, 'div', 'panel');
    var what = add(panel, 'div', 'what');
    if (moved.length && !ui.busy && !ui.problem) {
      add(what, 'h3', 'success', 'Moved ' + plural(moved.length, 'task') + ' from ' + from + ' to ' + to + '.');
      return;
    }
    var picked = plan.tasks.filter(function (task) { return !ui.off[task.id] && !ui.moved[task.id]; }).length;
    add(what, 'h3', '', 'Move ' + (plan.tasks.length === 1 ? 'a task' : plural(plan.tasks.length, 'task')) + ' from ' + from + ' to ' + to + '?');
    plan.tasks.forEach(function (task) {
      var row = add(what, 'label');
      row.appendChild(tick('pick', 'pick-' + task.id, '', ui.moved[task.id] || !ui.off[task.id], ui.busy || ui.moved[task.id], function (on) {
        ui.off[task.id] = !on;
        draw();
      }));
      var text = add(row, 'span', '', task.title);
      add(text, 'span', 'soft', ' · ' + (ui.moved[task.id] ? 'moved' : daysAway(task.due_date) < 0 ? daysLate(task.due_date) : 'due ' + onDay(task.due_date)));
    });
    if (ui.problem) add(what, 'p', 'note problem', ui.problem);
    var ends = add(panel, 'div', 'buttons');
    ends.appendChild(hold(button('Ignore', 'ghost', 'ignore', function () { ui.ignored = true; draw(); }), ui.busy));
    ends.appendChild(hold(button(ui.busy ? 'Moving' : picked === 2 ? 'Move both' : 'Move', 'main', 'move', hand), ui.busy || !picked));
  }

  VIEWS.load = {
    icon: 'people',
    tool: 'workel_show_team_load',
    title: function () { return 'Team'; },
    badge: function () { return data.total + (data.total_is_minimum ? '+' : ''); },
    draw: function (body) {
      if (!ui.off) { ui.off = {}; ui.moved = {}; }
      var all = data.people.map(function (one) { return one.name; });
      var behind = data.people.filter(function (one) { return one.state === 'late'; });
      var room = data.people.filter(function (one) { return one.state === 'room'; });
      var parts = !behind.length ? ['Nobody is behind.']
        : [[called(behind[0].name, all)], ' has ' + plural(behind[0].late, 'late task')
          + (behind.length > 1 ? ', and ' + spelled(behind.length - 1).toLowerCase() + ' more ' + (behind.length === 2 ? 'person is' : 'people are') + ' behind' : '') + '.'];
      if (room.length > 3) parts.push(' ', [spelled(room.length) + ' people'], ' have room.');
      else if (room.length) parts = parts.concat(' ', names(room.map(function (one) { return called(one.name, all); })), room.length === 1 ? ' has room.' : ' have room.');
      else parts.push(' Nobody has much room.');
      sentence(body, parts);

      if (data.suggestion && may('can_move') && !ui.ignored) suggestion(body);

      var most = Math.max.apply(null, data.people.map(function (one) { return one.open; }).concat(1));
      var people = add(body, 'div', 'people');
      data.people.forEach(function (one) {
        var box = add(people, 'div', 'person');
        box.appendChild(avatar(one.name));
        var what = add(box, 'div', 'what');
        add(what, 'span', 'name', one.name);
        var meta = add(what, 'div', 'meta');
        meta.appendChild(dot(LOAD[one.state][0], LOAD[one.state][1]));
        add(meta, 'span', '', (one.late ? one.late + ' late · ' : '') + one.open + ' open');
        meter(what, '', [['var(--late)', one.late], ['var(--accent)', one.open - one.late]], most);
      });
      if (data.at_least) add(body, 'p', 'note', 'Only some of the open tasks were counted. Ask about one project for exact numbers.');
      else if (data.total > data.people.length) add(body, 'p', 'note', 'Here are the busiest and the least busy of ' + data.total + ' people.');
    }
  };

  function meter(into, className, parts, whole) {
    var bar = add(into, 'div', 'meter ' + className);
    bar.setAttribute('aria-hidden', 'true');
    parts.forEach(function (part) {
      if (!part[1]) return;
      var piece = add(bar, 'i');
      piece.style.setProperty('--fill', part[0]);
      piece.style.width = (part[1] / whole * 100) + '%';
    });
  }

  // --- how a project is going ---------------------------------------------

  // The counts as they are after what was ticked on this card.
  function standing() {
    var lateNow = data.late_tasks.filter(function (task) { return task.completed; }).length;
    var nextNow = data.next_tasks.filter(function (task) { return task.completed; }).length;
    var late = data.late - lateNow;
    var next = data.next - nextNow;
    var done = data.done + lateNow + nextNow;
    return { done: done, late: late, next: next, all: done + late + next, sure: !data.done_is_minimum && !data.open_is_minimum };
  }

  // Workspace text inside a doc: what Markdown would read as a mark gets a backslash.
  function plain(text) { return String(text).replace(/\s+/g, ' ').replace(/[\\*_\[\]<>#|~!\x60]/g, '\\$&'); }

  function statusDoc(now) {
    var lines = [now.done + (data.done_is_minimum ? ' or more' : '') + ' done, ' + now.late + ' late, ' + now.next + (data.open_is_minimum ? ' or more' : '') + ' to go.'];
    var part = function (title, tasks, total) {
      if (!tasks.length) return;
      lines.push('', '## ' + title, '');
      tasks.forEach(function (task) {
        var who = (task.assignees || []).join(', ');
        lines.push('- ' + plain(task.title || 'Untitled') + (task.due_date ? ', due ' + shortDay(task.due_date) : '') + (who ? ' (' + plain(who) + ')' : ''));
      });
      if (total > tasks.length) lines.push('- and ' + (total - tasks.length) + ' more');
    };
    var left = function (task) { return !isDone(task); };
    part('Overdue', data.late_tasks.filter(left), now.late);
    part('Next', data.next_tasks.filter(left), now.next);
    part('Finished in the last 7 days', data.finished_tasks, data.finished_lately);
    return lines.join('\n');
  }

  function saveDoc(now) {
    if (ui.busy) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    var title = (data.title + ': status on ' + shortDay(today())).slice(0, 255);
    callTool('workel_create_doc', {
      name: title, text: statusDoc(now), project_id: data.project_id, idempotency_key: data.card_id + '-doc'
    }).then(function (result) {
      ui.doc = structured(result) || {};
      tell('saved this status as the doc "' + title + '"' + (ui.doc.id ? ' (' + ui.doc.id + ')' : '') + '.');
    }).catch(function (error) {
      ui.problem = usedBefore(error) ? 'This status was already saved as a doc. Refresh to save a new one.' : 'Not saved. ' + (error.message || '');
    }).then(function () { ui.busy = false; draw(); });
  }

  VIEWS.status = {
    icon: 'board',
    tool: 'workel_show_project_status',
    draw: function (body, foot) {
      var now = standing();
      if (!now.all) { sentence(body, ['No tasks in this project yet.']); return; }
      if (now.done === now.all) sentence(body, [['All ' + now.all + (now.sure ? '' : ' or more') + ' tasks'], ' are done.']);
      else {
        var soon = data.next_tasks.filter(function (task) { return !isDone(task) && task.due_date; })[0];
        sentence(body, [[now.sure ? now.done + ' of ' + now.all : now.done + (data.done_is_minimum ? ' or more' : '')], (now.done === 1 && !now.sure ? ' task is' : ' tasks are') + ' done. ',
          now.late ? [now.late === 1 ? 'One is late' : spelled(now.late) + ' are late'] : 'Nothing is late',
          soon ? ', and the next is due ' + onDay(soon.due_date) + '.' : '.']);
      }
      meter(body, 'big', [['var(--done)', now.done], ['var(--late)', now.late]], now.all);
      var legend = add(body, 'div', 'legend');
      legend.appendChild(dot('var(--done)', now.done + (data.done_is_minimum ? '+' : '') + ' done'));
      if (now.late) legend.appendChild(dot('var(--late)', now.late + ' late'));
      legend.appendChild(dot('var(--track)', now.next + (data.open_is_minimum ? '+' : '') + ' to go'));

      var part = function (into, tone, title, tasks, total, sure) {
        if (!tasks.length) return;
        var box = column(into, tone, title, total + (sure ? '' : '+'));
        list(box, title, tasks, tasks.length, function (task) { return taskRow(task); });
        if (total > tasks.length) add(box, 'p', 'note', 'And ' + (total - tasks.length) + ' more in Workel.');
      };
      if (data.late_tasks.length || data.next_tasks.length) {
        var pair = add(body, 'div', 'pair');
        part(pair, 'red', 'Overdue', data.late_tasks, data.late, !data.open_is_minimum);
        part(pair, 'violet', 'Next', data.next_tasks, data.next, !data.open_is_minimum);
      }
      if (data.finished_tasks.length) {
        var box = column(body, 'green', 'Finished in the last 7 days', data.finished_lately + (data.done_is_minimum ? '+' : ''));
        list(box, 'finished', data.finished_tasks, data.finished_tasks.length, function (task) {
          var item = el('li');
          var what = add(add(item, 'div', 'task finished'), 'div', 'what');
          what.appendChild(name(task.title || 'Untitled', task.url));
          if (task.assignees.length) add(add(what, 'div', 'meta'), 'span', '', task.assignees.join(', '));
          return item;
        });
      }

      if (!may('can_save')) return;
      if (ui.doc) {
        add(foot, 'span', 'hint success', 'Saved as a doc in this project.');
        if (ui.doc.url) {
          var link = name('Open doc', ui.doc.url);
          link.className = 'btn';
          foot.appendChild(link);
        }
      } else if (!fresh(data.made_at)) add(foot, 'span', 'hint', 'This is from an earlier day. Refresh to save it as a doc.');
      else {
        add(foot, 'span', 'hint' + (ui.problem ? ' problem' : ''), ui.problem || 'Share this update with your team.');
        foot.appendChild(hold(button(ui.busy ? 'Saving' : 'Save as a doc', 'main', 'doc', function () { saveDoc(now); }, 'doc'), ui.busy));
      }
    }
  };
`;
