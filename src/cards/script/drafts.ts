/** Views of what does not exist yet: draft tasks, and a message to a chat or a person. */
export const DRAFT_VIEWS = String.raw`
  // --- draft tasks --------------------------------------------------------

  function chosen() {
    if (ui.failed.length) return ui.failed;
    return data.tasks.filter(function (task, i) { return !ui.off[i]; });
  }

  function create() {
    var sending = chosen();
    var target = ui.project;
    if (ui.busy || !sending.length || !(target || data.new_project_name)) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    // One key per draft, whatever is ticked: the first press that reached
    // Workel is the only one that creates. A second round is only ever for
    // what the first one reported as not created.
    var key = data.draft_id + (ui.tries ? '-' + (ui.tries + 1) : '');
    var ready = target ? Promise.resolve() : callTool('workel_create_project', {
      name: data.new_project_name, idempotency_key: data.draft_id + '-project'
    }).then(function (result) {
      var made = structured(result) || {};
      if (!made.id) throw new Error('Workel did not say which project it created.');
      ui.project = { id: made.id, name: made.name || data.new_project_name };
      tell('created the project "' + ui.project.name + '" (' + made.id + ').');
    });
    ready.then(function () {
      var args = { tasks: sending, idempotency_key: key };
      if (data.column) args.column_id = data.column.id;
      else args.project_id = ui.project.id;
      return callTool('workel_create_tasks', args);
    }).then(function (result) {
      var saved = structured(result) || {};
      var missed = (saved.errors || []).map(function (one) { return one.index; });
      var made = saved.tasks || [];
      sending.filter(function (task, i) { return missed.indexOf(i) === -1; }).forEach(function (task, i) {
        ui.made.push({ task: task, url: (made[i] || {}).url });
      });
      ui.failed = sending.filter(function (task, i) { return missed.indexOf(i) !== -1; });
      ui.tries += 1;
      ui.busy = false;
      tell('created ' + plural(made.length, 'task') + ' from the draft: ' + made.map(function (task) {
        return '"' + task.title + '" (' + task.id + ')';
      }).join(', ') + '.' + (ui.failed.length ? ' ' + plural(ui.failed.length, 'task') + ' could not be created.' : '') +
        ' Do not create them again.');
      draw();
    }).catch(function (error) {
      ui.busy = false;
      if (usedBefore(error)) ui.closed = 'Tasks were already created from this draft. Ask in the chat to add others.';
      else ui.problem = 'That did not go through. ' + (error.message || '');
      draw();
    });
  }

  function draftText(task, url) {
    var what = el('div', 'what');
    what.appendChild(name(task.title, url));
    if (task.description) add(what, 'div', 'detail', task.description);
    var meta = taskMeta({
      due_date: task.due_date, due_time: task.due_time, priority: task.priority,
      assignees: (task.assignee_ids || []).map(function (id) { return data.assignees[id] || 'A member'; })
    });
    if (task.recurrence) {
      var every = { daily: 'day', weekdays: 'weekday', weekly: 'week', monthly: 'month', yearly: 'year' }[task.recurrence];
      var step = task.recurrence_interval || 1;
      add(meta, 'span', '', 'Every ' + (step > 1 ? step + ' ' + every + 's' : every));
    }
    if (meta.childNodes.length) what.appendChild(meta);
    return what;
  }

  VIEWS.review = {
    icon: 'tasks',
    badge: function () { return ui.made && ui.made.length ? '' : String(data.tasks.length); },
    draw: function (body, foot) {
      if (!ui.off) { ui.off = {}; ui.project = data.project || null; ui.tries = 0; ui.made = []; ui.failed = []; }
      var done = ui.made.length > 0;
      var old = !done && !fresh(data.drafted_at);
      var able = may('can_create') && !old && !ui.closed;
      var settled = done || !able;
      var place = ui.project ? ui.project.name : data.new_project_name;

      var choosing = !data.project && !data.new_project_name;
      if (data.call && !done) {
        sentence(body, rich(data.summary));
        if (choosing) add(body, 'p', 'quiet', 'Which project are these for?');
      } else if (done) sentence(body, [[plural(ui.made.length, 'task')], ' created' + (place ? ' in ' : '.'), place ? [place] : '', place ? '.' : '']);
      else if (data.new_project_name) sentence(body, [[plural(data.tasks.length, 'task')], ' for a new project, ', [place], '.']);
      else if (data.project) {
        sentence(body, [[plural(data.tasks.length, 'task')], place ? ' for ' : ' to add', place ? [place] : '',
          data.column && data.column.name ? ', in ' + data.column.name + '.' : '.']);
      } else sentence(body, ['Which project ' + (data.tasks.length === 1 ? 'is this' : 'are these') + ' for?']);

      if (data.projects && !settled) {
        var group = add(body, 'div', 'choices');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', 'Project');
        data.projects.forEach(function (project) {
          var choice = add(group, 'label', 'btn');
          var button = tick('radio', 'project-' + project.id, '', ui.project && ui.project.id === project.id, ui.busy, function () {
            ui.project = project;
            ready();
          });
          button.name = 'project';
          choice.appendChild(button);
          add(choice, 'span', '', withMark(project.emoji, project.name));
        });
        if (data.more_projects) add(body, 'p', 'note', 'For another project, name it in the chat.');
        add(body, 'div', 'gap');
      }

      // Every task is listed, with no "show more": nobody should create what they did not see.
      if (done) {
        list(column(body, 'green', 'Created', ui.made.length), 'made', ui.made, ui.made.length, function (one) {
          var item = el('li');
          add(item, 'div', 'task').appendChild(draftText(one.task, one.url));
          return item;
        });
        if (ui.failed.length) {
          list(column(body, 'red', 'Not created', ui.failed.length), 'failed', ui.failed, ui.failed.length, function (task) {
            var item = el('li');
            add(item, 'div', 'task').appendChild(draftText(task));
            return item;
          });
        }
      } else {
        list(column(body, 'violet', 'To add', data.tasks.length), 'draft', data.tasks, data.tasks.length, function (task, i) {
          var item = el('li');
          var row = add(item, settled ? 'div' : 'label', 'task' + (ui.off[i] ? ' off' : ''));
          if (!settled) {
            // In place, not a redraw: that would read the whole card out again.
            row.appendChild(tick('pick', 'pick-' + i, task.title, !ui.off[i], ui.busy, function (on) {
              ui.off[i] = !on;
              row.className = 'task' + (on ? '' : ' off');
              ready();
            }));
          }
          row.appendChild(draftText(task));
          return item;
        });
      }

      var hint = el('span', 'hint');
      var press = button('Create', 'main', 'create', create);
      function ready() {
        var n = chosen().length;
        var placed = ui.project || data.new_project_name;
        press.firstChild.textContent = ui.busy ? 'Creating' : done ? 'Try ' + plural(n, 'task') + ' again'
          : 'Create ' + (!ui.project && data.new_project_name ? 'project and ' : '') + plural(n, 'task');
        hold(press, ui.busy || !n || !placed);
        hint.className = 'hint' + (ui.problem ? ' problem' : '');
        hint.textContent = ui.problem || (ui.busy ? '' : !n ? 'Tick at least one task.' : !placed ? 'Pick a project first.'
          : done ? '' : 'Nothing is created until you press this.');
      }
      if (able && (!done || ui.failed.length)) {
        ready();
        foot.appendChild(hint);
        foot.appendChild(press);
      } else if (!done || ui.closed) {
        hint.textContent = ui.closed || (old ? 'This draft is from an earlier day. Ask in the chat for a new one.' : 'To create these, say so in the chat.');
        foot.appendChild(hint);
      }
    }
  };

  // The same draft, opened with what was agreed on a call.
  VIEWS.call_review = {
    icon: 'call',
    badge: function () {
      var minutes = Math.round((data.call.duration_seconds || 0) / 60);
      return minutes ? minutes + ' min' : '';
    },
    draw: VIEWS.review.draw
  };

  // --- a message ----------------------------------------------------------

  function send() {
    var text = ui.text.trim();
    if (ui.busy || !text || !ui.chat) return;
    ui.busy = true;
    ui.problem = '';
    draw();
    var sending = data.person
      ? callTool('workel_send_direct_message', { user_id: data.person.id, text: text, idempotency_key: data.draft_id })
      : callTool('workel_post_chat_message', { chat_id: ui.chat.id, text: text, idempotency_key: data.draft_id });
    sending.then(function () {
      ui.sent = text;
      tell('sent this ' + (data.person ? 'direct message to "' : 'message to the chat "') + ui.chat.name + '" (' + ui.chat.id + '): "' + text + '". Do not send it again.');
    }).catch(function (error) {
      if (usedBefore(error)) ui.closed = 'A message was already sent from this draft. Ask in the chat to write another.';
      else ui.problem = 'Not sent. ' + (error.message || '');
    }).then(function () { ui.busy = false; draw(); });
  }

  VIEWS.message = {
    icon: 'message',
    title: function () { return data.person ? 'Direct message' : 'Message to your team'; },
    draw: function (body, foot) {
      if (ui.text === undefined) { ui.text = data.text; ui.chat = data.person || data.chat || null; }
      var old = !fresh(data.drafted_at);
      var able = may('can_send') && !old && !ui.closed;
      if (ui.sent) {
        sentence(body, ['Sent to ', [ui.chat.name], '.']);
        add(body, 'p', 'sent', ui.sent);
        return;
      }
      var box = add(body, 'div', 'composer');
      var to = add(box, 'div', 'to', 'To');
      if (able && data.chats.length > 1) {
        var options = data.chats.map(function (chat) { return [chat.id, withMark(chat.emoji, chat.name)]; });
        to.appendChild(dropdown('chat', 'Chat to send to', (ui.chat ? [] : [['', 'Choose a chat']]).concat(options), ui.chat ? ui.chat.id : '', ui.busy, function (id) {
          ui.chat = data.chats.filter(function (chat) { return chat.id === id; })[0];
          ready();
        }));
      } else add(to, 'b', '', ui.chat ? withMark(ui.chat.emoji, ui.chat.name) : 'Any project chat');

      if (!able) add(box, 'p', 'sent', ui.text);
      else {
        var area = add(box, 'textarea');
        area.value = ui.text;
        area.maxLength = 4000;
        area.readOnly = !!ui.busy;
        area.setAttribute('aria-label', 'Message');
        area.setAttribute('data-key', 'text');
        var grow = function () { area.style.height = 'auto'; area.style.height = area.scrollHeight + 2 + 'px'; };
        // In place: a redraw while typing would lose the cursor.
        area.addEventListener('input', function () { ui.text = area.value; grow(); ready(); });
        requestAnimationFrame(grow);
      }

      var hint = add(foot, 'span', 'hint');
      if (!able) {
        hint.textContent = ui.closed || (old ? 'This draft is from an earlier day. Ask in the chat for a new one.' : 'To send this, say so in the chat.');
        return;
      }
      var press = button(ui.busy ? 'Sending' : 'Send', 'main', 'send', send, 'send');
      foot.appendChild(press);
      function ready() {
        hold(press, ui.busy || !ui.text.trim() || !ui.chat);
        hint.className = 'hint' + (ui.problem ? ' problem' : '');
        hint.textContent = ui.problem || (!ui.chat ? 'Choose a chat first.' : ui.text.length > 3500 ? 4000 - ui.text.length + ' characters left.' : 'Sent as you, once you press Send.');
      }
      ready();
    }
  };
`;
