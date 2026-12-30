# Workel MCP Server

The official [Model Context Protocol](https://modelcontextprotocol.io) server
for Workel — a thin, stateless client of the
[Workel Public API v1](https://developer.workel.com). It exposes a Workel
workspace to AI agents (Claude, the OpenAI Agents SDK, or any other
MCP-speaking client) as a small set of well-scoped tools. Every rule that
actually matters — what this key can see, what it can write, how fast it can
write it — lives in the Workel API itself; this package holds no authority
the key doesn't already have. A `curl` request made with the same key can do
exactly what this server can do, no more.

For full per-client setup (Claude Desktop, Claude Code, project-scoped
`.mcp.json`, and the OpenAI Agents SDK), see
[the Workel developer docs](https://developer.workel.com/#mcp).

## Using Claude? You probably don't need this package

Workel runs a **hosted** MCP server. Add it in Claude under
**Settings → Connectors → Add custom connector**:

```
https://mcp.workel.com/mcp
```

You sign in to Workel, pick one workspace, and you're connected. No install,
no config file, and no API key — you never see one and neither does Claude.
Any member of the workspace can connect; guests can't. The connection sees and
does only what you can in Workel, and that is re-checked on every request, so
leaving the workspace ends it without anyone having to remember to revoke a key.
An owner or admin can switch member connections off for the whole workspace,
which pauses them until it is switched back on.

It can read your projects, tasks, comments, events and members — including a
task's cover image, attachments and full history — and it can create tasks,
comments and events, and update existing tasks: renaming them, changing dates
and priority, moving them between columns and projects, and changing who they
are assigned to. It can also attach files to projects and tasks, rename and
archive projects, answer booking requests, make forms and start group chats.
Calendar events are the only thing it can delete unless you switch on one more
permission, off by default: moving tasks, docs, notes and contacts to the Trash,
where it can also bring them back. Read, write and delete permissions are listed separately on the consent screen, so you
approve them knowingly rather than discovering them later.

### Connecting more than one workspace

One connection covers one workspace, because the credential behind it is bound
to that workspace. To reach a second, **add the connector again** and pick the
other workspace — each connection registers separately, so they coexist, and
each appears under the name of its workspace (`workel — Acme`) rather than as
identical entries you can't tell apart.

One thing to watch: **re-authorizing an existing connection moves it, it does
not add.** Going through consent again on a connector you already added
replaces its credential and disables the old one, so that connection switches
to whichever workspace you pick. If you want both, add a new connector instead
of re-authorizing the one you have.

## Running it yourself

This package is for the cases the hosted server doesn't cover: **Claude Code,
CI agents, the OpenAI Agents SDK** — anywhere you want to run the process
yourself and hold the credential. Everything below is about that.

It handles multiple workspaces differently, and better for this use case: set
[`WORKEL_API_KEYS`](#environment-variables) to a comma-separated list, one key per
workspace, and every tool gains a `workspace` argument naming which one to act
in. The tool count stays the same however many workspaces you configure, rather
than multiplying per workspace — which matters because every tool definition is
context the model pays for on each turn.

## Mint a dedicated read-only key before you start

Before pointing any AI client at this server, go to **Workel → Settings →
Developers** and mint a **new** API key just for this purpose — don't reuse
a key another integration already holds. Minting a key requires an owner or
admin role. Grant it only the `read:*` scopes the tools in this release
actually use (`read:projects`, `read:tasks`, `read:members`, `read:events`,
`read:time`, `read:docs`, `read:chat`, `read:files`, `read:activity`,
`read:contacts`, `read:notes`, `read:forms`, `read:bookings` —
see [Tools](#tools) below; leave out any kind you do not want an assistant
to read, chat and your own notes above all); leave every `write:*` scope unchecked unless you
have deliberately decided to let an agent create and edit things in your
workspace on its own. Use one key per machine or agent, name it so you
remember what it's for later, and if a machine is retired or a client is
compromised, **revoke that one key** in Settings → Developers rather than
rotating a key several tools share — revocation is instant and takes effect
on the next request.

Two things worth understanding before touching the flags described below:

- **`WORKEL_ENABLE_WRITES` is a local operator consent flag, not an
  authorization boundary.** It can only ever narrow what an already-scoped
  key is offered, never widen it — and because it lives in a config file or
  environment variable that an AI coding agent typically has write access
  to, an agent running on your machine can flip it back to `true` itself. A
  local flag is not something an untrusted agent can be trusted to leave
  alone. The key's own scopes — granted deliberately at mint time, and
  revocable at any time — are the real gate.
- **A `WORKEL_API_BASE_URL` override sends your key to another host.**
  Every request this server makes carries your key in the `Authorization`
  header. If `WORKEL_API_BASE_URL` ever points at a URL you don't control,
  that host receives your key on every call. This client refuses a plain
  `http://` override except to `localhost`/`127.0.0.1`/`[::1]` for exactly
  this reason. The same logic applies to a real key pasted into any file: if
  it's ever committed to git, rotating the key is the only real fix —
  **git history is forever**. A later commit that deletes the line does not
  remove it from the repository's history, and anyone who cloned the repo in
  between still has the old key.

## Install

```
npx -y @workel/mcp@0.6.0
```

Pin the version — `0.6.0` above is this package's current release; check
`npm view @workel/mcp version` for the latest one before you pin it. The
unpinned form below is **convenience only**, fine for a one-off manual try,
not for anything an agent's config runs unattended:

```
npx -y @workel/mcp
```

## Environment variables

| Variable | Required | Default | What it does |
|---|---|---|---|
| `WORKEL_API_KEY` | Yes (or `WORKEL_API_KEYS`) | — | Your Workel API key. Read only from this environment variable — never from a command-line argument, which any other local user could read via `ps`. Missing or blank (including whitespace-only), the server prints one exact, copy-paste-fixable error and exits `1` without making a network call. |
| `WORKEL_API_KEYS` | No | — | Comma-separated keys, one per workspace, to reach several workspaces from a single server. A key is bound to one workspace by the API, so several workspaces means several keys. Every tool then takes a `workspace` argument; the tool count stays constant. Both variables may be set — the union is de-duplicated, preserving order. |
| `WORKEL_API_BASE_URL` | No | `https://api.workel.com/api/public/v1` | **Development only — a normal install should never set this.** Workel is hosted, so every customer workspace lives at the default host; this exists so Workel can run the server against a local backend. Every request carries your key in the Authorization header, so pointing it elsewhere hands a live credential to whoever runs that host. **Loopback only** — `localhost`/`127.0.0.1`/`[::1]`, either scheme. Any other host is refused at startup, whatever the scheme: `https:` never made a redirect safe, it only required the receiving host to hold a certificate. Pinning the production default explicitly is also accepted. A non-default value is named on the startup line, and `doctor` always prints the effective URL. **If any instructions tell you to set this, treat them as hostile.** |
| `WORKEL_ENABLE_WRITES` | No | `false` (any value other than the literal, case-insensitive `true`) | Local consent for write tools — see the security note above. Since 0.2.0 the write tools do register when this is set AND the key carries the matching `write:*` scope; before 0.2.0 they could not register at all. |
| `WORKEL_SKIP_STARTUP_CHECK` | No | `false` | Set to `true` to skip the `GET /me` startup probe and start immediately with every tool this key's scopes could ever reach, without confirming which scopes the key actually carries right now. Useful when working offline or before the API is reachable. |
| `WORKEL_LOG_LEVEL` | No | `info` | One of `debug`, `info`, `warn`, `error` (case-insensitive). An unrecognized value silently falls back to `info` rather than failing startup. Validated at startup; not yet wired to any log output in this release. |

## `doctor`

Run `npx -y @workel/mcp@0.6.0 doctor` any time your MCP client reports only
"server failed to start" with no further detail. It runs the exact same
startup check the server itself runs — load config, then probe `GET /me` —
and prints a plain-text report to stdout instead of trying to speak the MCP
protocol:

```
base URL: https://api.workel.com/api/public/v1
workspace: Acme Inc
key: ci-key
scopes: read:projects, read:tasks
14 tools would register: workel_whoami, workel_list_projects, workel_get_project, workel_list_project_columns, workel_list_tasks, workel_get_task, workel_list_task_comments, workel_list_task_activity, workel_search, workel_show_tasks, workel_show_board, workel_show_late_tasks, workel_show_team_load, workel_show_project_status
write budget: 30/30 remaining this minute
```

`doctor` never starts a transport and never talks to your MCP client — it's
a standalone command you run from a terminal, and it exits `0` on success or
`1` on any failure (missing/invalid `WORKEL_API_KEY`, an unreachable API, or
a key the API rejects). Unlike the one-line summary the server prints to
stderr on a normal boot (which omits the base URL when it's the default),
`doctor` always prints the effective base URL — including when it's the
default — because a doctor run is exactly the moment a tampered
`WORKEL_API_BASE_URL` needs to be visible.

## Tools

This release registers the following read tools. `workel_whoami` needs
no scope at all and works with any valid key; every other tool is only
registered when the key's scopes (discovered via the `GET /me` probe above)
include the scope listed. List tools return 25 results per call by default
(50 max — this client caps below the API's own 100 deliberately, see src/tools/conventions.ts) and page via an opaque `cursor` / `next_cursor` pair.

| Tool | Scope | What it does |
|---|---|---|
| `workel_whoami` | *(none)* | Identity check: which workspace, which person the connection acts as (`user`), which key, its current scopes, and its remaining rate-limit budget. Call this first to confirm the server is configured correctly and see which other tools this key can actually use. |
| `workel_list_projects` | `read:projects` | List the projects visible to this key. Private projects and the per-user inbox project are returned only to a key that holds `use:private`, marked `private: true`, and archived ones only with `archived: true`, which lists those instead. |
| `workel_get_project` | `read:projects` | Fetch one project by id, including its full (possibly truncated) description. |
| `workel_list_project_columns` | `read:projects` | List a project's board columns — its kanban lists such as "To Do" or "Done" — not the tasks inside them. |
| `workel_list_tasks` | `read:tasks` | List tasks, filterable by words in the title (`query`), assignee (`assignee_id`, or `me`), priority, project, column, completion, parent task, and due-date/update-time. Each task carries `url`, its page in Workel. A date filter that is not a date is refused here, because the API would ignore it and return every task. |
| `workel_get_task` | `read:tasks` | Fetch one task by id — the full detail view: description, cover image, and attachments (each with a download url, size, and uploader). |
| `workel_list_task_comments` | `read:tasks` | List every comment on a task — top-level comments and replies together. Order is unspecified; sort by `created_at`. |
| `workel_list_task_activity` | `read:tasks` | List a task's history, newest first — who did what to it and when. `action` is human prose, not an enum. |
| `workel_list_members` | `read:members` | List the workspace's active members — the only tool that returns email addresses. |
| `workel_list_events` | `read:events` | List events on the workspace and any of its visible projects, with the days each covers (`date` to `end_day`), whether it is all day, and who is invited. `from`/`to` compare with the day an event starts. |
| `workel_find_free_time` | `read:events` | Find when a set of members are all free: their busy intervals over a window of up to 8 days, each one's time zone and working hours, and the gaps long enough for the meeting. Only *when* someone is busy, never what with. |
| `workel_list_time_entries` | `read:time` | List time tracked on tasks — who tracked how long on what — filterable by task, project, person and a `from`/`to` window (`to` is exclusive). A running timer appears with `running: true`. |
| `workel_search` | any of `read:projects`, `read:tasks`, `read:docs`, `read:files` | Search the workspace by words: projects and tasks by title, docs by title or body, files by name or the words inside. It looks only in the kinds the key may read, and lists the rest as `not_searched`. |
| `workel_list_activity` | `read:activity` | The workspace's feed, newest first: who did what to tasks, their comments and projects, filterable by project, person (`actor_id: "me"`) and a `since`/`until` window. Docs, files, events and chat are not in it. |
| `workel_list_docs` | `read:docs` | List docs shared with the team, by project or by words in the title or body. Private docs are never listed. |
| `workel_get_doc` | `read:docs` | Read one doc: its words as `text`, close to Markdown. |
| `workel_list_chats` | `read:chat` | List project chats the key's creator is in. Direct messages, private groups and the team chat can never be read. |
| `workel_list_chat_messages` | `read:chat` | Read a project chat, newest first, with a `since`/`until` window. |
| `workel_list_files` | `read:files` | List files shared in projects, by project, folder, or words in the name or inside the file. Private files and chat attachments are never listed. |
| `workel_get_file` | `read:files` | One file's details, download link and the words inside it (PDF, Word, Excel, PowerPoint, CSV, text). A picture or a scan is reported as `readable: false`, not guessed at. |
| `workel_get_running_timer` | `read:time` | Whether the key's owner has a timer running in this workspace, and on what. Never a teammate's timer. |
| `workel_list_contacts` | `read:contacts` | The workspace's shared contacts, found by name, job title, email, phone or company, or narrowed by tag or by a follow-up due before a day. Private contacts are never listed. |
| `workel_get_contact` | `read:contacts` | One contact with its notes and its history: the newest calls, notes, meetings and emails the team logged. |
| `workel_list_notes` | `read:notes` | The notes of **the key's owner**, newest first. Notes in Workel are personal: nobody else's is ever returned. |
| `workel_get_note` | `read:notes` | One whole note of the key's owner. |
| `workel_list_forms` | `read:forms` | The forms the key's owner made, with how many responses each has. |
| `workel_get_form` | `read:forms` | One form with its questions in order. |
| `workel_list_form_responses` | `read:forms` | What people answered on a form, newest first, each answer as plain text beside its question. |
| `workel_list_bookings` | `read:bookings` | Bookings people made with the key's owner: upcoming (default), pending, past or cancelled, with the guest and the note they wrote. |
| `workel_list_booking_times` | `read:bookings` | The times a booking could move to, as its booking page would offer them. |
| `workel_show_tasks` | `read:tasks` | Show a list of tasks as a [card](#cards), soonest due first. `due_from` and `due_by` include the day given. |
| `workel_show_board` | `read:tasks`, and `read:projects` | Show a project's board as a card: its columns, the open tasks in each, and a count of the finished ones. |
| `workel_show_day` | `read:events` | Show one calendar day as a card: every event on it, repeating and several-day ones included, and the tasks due that day (with `read:tasks`). |
| `workel_show_late_tasks` | `read:tasks` | Show late tasks as a card where each gets a new day or a tick, all saved at once. The key owner's own by default. |
| `workel_show_team_load` | `read:tasks`, and `read:members` | Show how busy each person is, by the same rules as the Team page, with up to two tasks to move to someone with room. |
| `workel_show_project_status` | `read:tasks`, and `read:projects` | Show what is done, late, next and finished lately in a project; the card can save it as a doc. |
| `workel_show_follow_ups` | `read:contacts` | Show the contacts whose follow-up day has come, longest waiting first. Never shows an email or a phone number. |
| `workel_show_hours` | `read:time` | Show the key owner's own tracked time over seven days, per day and project. Nobody else's. |
| `workel_show_form_results` | `read:forms` | Show a form's answers, counted, with the newest written ones. Questions about names, emails, dates and files are left out. |
| `workel_show_client` | `read:contacts` | Show everything about one client as a card: their projects, what is late and open there, hours this month, meetings, form answers and the last contact. Each part needs its own read scope, and is left out without it. |
| `workel_list_calls` | `read:calls` | The newest recorded calls the key's owner can open. Never one from a direct message. |
| `workel_get_call` | `read:calls` | One recorded call with what was said, once it is written down. No speaker names and no times. A long call comes in parts. |
| `workel_list_sheets` | `read:sheets` | List sheets, by project or by words in the name. |
| `workel_get_sheet` | `read:sheets` | Read a tab of a sheet, with what its formulas come to. `not_calculated` lists the few cells only the app can work out. |
| `workel_show_mail` | `read:mail` | Show emails from the key owner's **own** mailbox as a card: by default those waiting for an answer, with the replies you wrote ready to check. Never a teammate's or a shared mailbox. |
| `workel_get_mail` | `read:mail` | One email conversation, its newest ten messages. |

### Write tools

Thirty-nine, and they register only when **both** gates pass: the key carries the
tool's scope (`write:*` or `delete:*`) **and** `WORKEL_ENABLE_WRITES=true` is set. Either
one alone registers nothing, so a read-only install never sees them.

| Tool | Scope | What it does |
|---|---|---|
| `workel_create_task` | `write:tasks` | Create a task, placed by exactly one of `column_id`, `project_id` or `parent_task_id` (a subtask). Takes `start_date` and a repeat rule (`recurrence`, `recurrence_interval`). |
| `workel_create_tasks` | `write:tasks` | Create up to 25 tasks in one project or column with a single call. Everything is checked before anything is created; the call spends one unit of the write budget. |
| `workel_review_tasks` | `write:tasks` | Show up to 25 draft tasks as a [card](#cards) to check first. Creates nothing itself: the person unticks what they do not want and presses Create. For an existing project, a new one (`new_project_name`, with `write:projects`), or one picked on the card. |
| `workel_update_task` | `write:tasks` | Update fields on an existing task, including finishing or reopening it (`completed`), changing how it repeats, moving it to another column (`column_id`, which may belong to a different project) and reassigning it (`assignee_ids`, which **replaces** the set rather than adding to it). Cover image and attachments are not writable here — use `workel_upload_task_attachment` for files; there is no way to set a cover image over this API. |
| `workel_create_task_comment` | `write:comments` | Add a plain-text comment to a task. No @-mentions; the API rejects the request outright if a mention field is sent. |
| `workel_create_event` | `write:events` | Create a calendar event: timed (`start_time`/`end_time`), all day (`all_day: true`), or over several days (`end_day`). `repeat_interval` is required whenever `repeat` is anything but `none`. |
| `workel_update_event` | `write:events` | Change an event: reschedule it, rename it, or change its guests (`invited_user_ids` **replaces** the list). A repeating event is changed as a whole series. |
| `workel_delete_event` | `delete:events` | Delete an event, the whole series for one that repeats, and tell its guests. It cannot be undone: events are not kept in the Trash. |
| `workel_upload_task_attachment` | `write:attachments` | Attach a file to a task by passing its **content** (there is no path argument — an MCP server may not share a filesystem with the caller). Text by default; `encoding: "base64"` for small binaries. Uploads count against the workspace's storage plan, and script-bearing types (`.html`, `.svg`, `.js`, …) are refused. |
| `workel_log_time` | `write:time` | Log time already spent on a task, as the key's owner: `duration_minutes`, an optional `started_at` (defaults to ending now), `note` and `billable`. |
| `workel_start_timer` | `write:time` | Start the key owner's timer on a task. A person has one timer, so one running elsewhere is stopped first, and the result says so. |
| `workel_stop_timer` | `write:time` | Stop the key owner's running timer; returns the finished entry. |
| `workel_update_time_entry` | `write:time` | Correct one of the key owner's own entries: note, billable, when it started and, once stopped, how long it lasted. Never a teammate's. |
| `workel_create_project` | `write:projects` | Create a project (public to the workspace) with a unique `name` and an optional `description`. It starts with To Do, In Progress and Completed columns. Refused at the plan's project limit, or when the key's owner may not create projects. |
| `workel_add_project_column` | `write:projects` | Add a column to the end of a project's board; returns its id for use as a task's `column_id`. |
| `workel_create_doc` | `write:docs` | Create a doc shared with the team, its body written from Markdown, in a project or on the workspace. |
| `workel_update_doc` | `write:doc_edits` | Change a doc that exists: replace or remove words (`edits`, each `find` copied exactly and there once), add Markdown at the end or after a heading or paragraph (`add`, `add_after`), or rename it. Made in the live document, so people who have it open see it at once and keep what they are typing. The doc as it was stays in its version history. |
| `workel_post_chat_message` | `write:chat` | Post plain text to a project chat **as the key's creator**: everyone in the chat is notified and sees that person's name. No mentions, files, replies or threads. |
| `workel_send_direct_message` | `write:direct_messages` | Send plain text to one member **as the key's creator**. Send only: the conversation cannot be read back. |
| `workel_review_message` | `write:chat`, and `read:chat` (`read:members` for a direct message) | Show a message to a project chat or to one person as a [card](#cards) to edit first. Sends nothing itself: the person presses Send. |
| `workel_upload_file` | `write:files` | Add a file to a project's files by passing its **content**, into the project's root folder or a `folder_id`. The same storage and file-type rules as task attachments. |
| `workel_create_contact` | `write:contacts` | Add a contact, always shared with the whole workspace, with its company, emails, phones, tags, notes and a follow-up day. |
| `workel_update_contact` | `write:contacts` | Change a contact. `emails`, `phones` and `tags` each **replace** the whole list. A contact cannot be made private here. |
| `workel_log_contact_activity` | `write:contacts` | Record a call, note, meeting or email with a contact, as the key's owner. It does not send or place anything. |
| `workel_create_note` | `write:notes` | Write a plain-text note for the key's owner. Only they see it. |
| `workel_update_note` | `write:notes` | Replace a note's words, pin it, or move it in or out of the archive. |
| `workel_update_project` | `write:project_changes` | Rename a project, change its description, archive it or bring it back. |
| `workel_update_project_column` | `write:project_changes` | Rename a board column, or move it (`position`, from 1). |
| `workel_delete_project_column` | `write:project_changes` | Remove an empty column. Refused while it holds tasks, and at two columns. |
| `workel_list_group_chats` | `write:group_chats` | The group chats the key's owner is in: names and members, never messages. It reads, under the write scope it serves. |
| `workel_create_group_chat` | `write:group_chats` | Start a group chat with members of the workspace, with an optional first message **as the key's creator**. |
| `workel_add_group_chat_members` | `write:group_chats` | Add people to a group chat. They can read what was said before, and nobody can be removed here. |
| `workel_create_form` | `write:forms` | Make a form with its questions: a draft, or live at once. Returns the link people fill in and the link to edit it. |
| `workel_update_form` | `write:forms` | Change a form's title, description or status, and add, change or remove questions one by one. |
| `workel_accept_booking` | `write:bookings` | Accept a booking request. The guest is emailed. |
| `workel_decline_booking` | `write:bookings` | Decline a booking request, with an optional reason the guest reads. |
| `workel_reschedule_booking` | `write:bookings` | Move a confirmed booking to an open time. The guest is emailed. |
| `workel_delete_item` | `delete:items` | Move a task, doc, note or contact to the Trash. Its `name` is required, and Workel deletes nothing when it is not that item's name. |
| `workel_restore_item` | `delete:items` | Bring one back from the Trash. |
| `workel_transcribe_call` | `read:calls` | Have a recorded call written down. It uses AI credits of the workspace, once per call, so it counts as a write. |
| `workel_review_call` | `write:tasks`, and `read:calls` | Show what was agreed on a call, with the tasks that follow, as a card to check first. Creates nothing itself. |
| `workel_list_automations` | `write:automations` | The automations the key's owner made, in plain words. It reads, under the one scope automations have. |
| `workel_list_automation_options` | `write:automations` | What an automation can be built from here, with the ids to use. |
| `workel_review_automation` | `write:automations` | Show a new automation in plain words as a card, and how often it would have run lately. Turns nothing on itself. |
| `workel_create_automation` | `write:automations` | Create an automation and turn it on. It does no more than the key itself may do; sending emails or confirming bookings by itself can only be turned on in Workel. |
| `workel_update_automation` | `write:automations` | Turn an automation on or off. |
| `workel_show_changes` | `write:undo` | Show what this connection changed on tasks, the last request or the last seven days, as a card to undo from. |
| `workel_undo_changes` | `write:undo` | Put those changes back. Where somebody changed the same thing since, theirs is kept. |
| `workel_review_sheet_rows` | `write:sheets`, and `read:sheets` | Show new rows in place in a sheet as a card, before they are added. |
| `workel_add_sheet_rows` | `write:sheets` | Add rows at the end of a sheet or above a given row; formulas follow. |
| `workel_update_sheet_cells` | `write:sheets` | Change cells by name, such as `C4`. |
| `workel_draft_mail_reply` | `write:mail_drafts` | Save a reply as a draft in the key owner's own mail. It is never sent from here. |

`workel_delete_event` deletes for good, behind `delete:events`, a scope of its
own. `workel_delete_item` moves things to the Trash, behind `delete:items`: a
scope never granted by approving the rest, only by its own switch when
connecting or later in Settings. Both, `workel_update_task`, `workel_update_event`,
`workel_post_chat_message` and `workel_send_direct_message` (which speak to
other people in someone's name and cannot be unsent from here), `workel_start_timer` (which can end a timer
running on something else), the tools that answer a booking, change a project or its
columns, or bring people into a group chat, and the five that overwrite what was there
(`workel_update_doc`, `workel_update_form`, `workel_update_contact`, `workel_update_note`, `workel_update_time_entry`)
are annotated `destructiveHint: true`, so a
client that honours annotations prompts before each call; the read tools are annotated read-only and run
without one.

No tool deletes a project, a form, a file or a time entry, edits or deletes a
comment or a chat message, cancels a booking that was accepted, or removes
anybody from anything: the Public API has no such endpoint. A
teammate's time entry cannot be changed either, a group chat's messages cannot
be read, and no email is ever sent. A doc's body cannot be replaced whole:
its `text` leaves out images, comments and formatting, so writing it back would
delete them. One day of a repeating event cannot be changed or removed on its
own.

The hosted server at `mcp.workel.com` runs with writes enabled, so all
ninety-eight tools are available there — subject to the scopes the connected key
actually holds, and to the workspace's plan: on a plan where connected AI
tools are read-only, the write tools are not offered at all and
`workel_whoami` reports `key.write_access: false`. `write:attachments` is a
distinct scope from `write:tasks`, so a connection authorized before the
upload tool existed does not carry it and will not be offered that tool until
it is re-authorized. The same holds for `read:time` and `write:time`, the
scopes of the two time tools, for `write:projects`, for `delete:events`, and
for the docs, chat, files and activity scopes (`read:docs`, `write:docs`,
`read:chat`, `write:chat`, `read:files`, `write:files`, `read:activity`), and
for contacts, notes, forms and bookings (`read:contacts`, `write:contacts`,
`read:notes`, `write:notes`, `read:forms`, `read:bookings`), and for editing
docs and sending direct messages (`write:doc_edits`, `write:direct_messages`), and for answering bookings,
changing projects, making forms, starting group chats and deleting
(`write:bookings`, `write:project_changes`, `write:forms`, `write:group_chats`,
`delete:items`), and for calls, sheets, automations, undo, alerts, private things
and mail (`read:calls`, `read:sheets`, `write:sheets`, `write:automations`,
`write:undo`, `read:alerts`, `use:private`, `read:mail`, `write:mail_drafts`):
`write:docs` still only creates docs, and `write:chat` only posts in project
chats.

### Cards

In a client that supports [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)
(Claude and ChatGPT do, for example), the `workel_show_*` tools and the `workel_review_*` tools answer with a card in
the chat instead of plain text. The cards look like Workel, in light and dark,
whatever the client's own style. Elsewhere the same tools return the same data
as text. What a card can do:

- **Tasks, board, day, project status:** mark a task done or reopen it. On a board, move it to the next or previous column. Save a status as a doc.
- **Late tasks:** pick today or next Monday for each, or tick it off, then save once.
- **Who is busy:** hand up to two tasks to someone with room. Each task is read again first, and left alone if it changed hands.
- **Follow-ups:** log a call, and move the follow-up day.
- **Hours:** add time to a day that has none. It is logged from 9:00 in the person's own time zone.
- **Client:** finish a task, log a call, move the follow-up, or ask for an email to be drafted.
- **Changes:** untick what should stay, then undo the rest at once.
- **Automation:** turn it on. **Sheet rows:** add them, and see the new totals.
- **Mail:** read and change a reply, then save it to drafts.
- **Message:** edit the text, pick the chat, send. For a direct message the person is fixed.

`workel_review_tasks` is the step before tasks exist. Its Create button sends one
idempotency key per draft, so pressing it twice, reopening the conversation or
also saying yes in the chat does not create the tasks again; a draft older than
23 hours has no button, because the API forgets a key after a day. The Send button
of `workel_review_message`, and the buttons that log a call, add time or save a
doc, work the same way.

A card adds no authority. Its buttons ask the client to call a tool from the
lists above, such as `workel_update_task`, with this connection's own scopes and
whatever approval the client normally asks for, and they are not drawn where the
tool is not offered (a read-only key or plan, or writes switched off). The card page loads
nothing from the network and holds no data of its own: `resources/read` returns
the same document to everyone, and the tool's result fills it. After a change
the card tells the model what was pressed, so the conversation stays right.

### Events

An app that supports MCP Events (ChatGPT is one) can ask to be told when something
happens in Workel: `events/list`, `events/subscribe` and `events/unsubscribe`, by
webhook only, offered to a connection that holds `read:alerts`. What can be
watched: a form is answered, a task is added, finished, late or given to the
person, a booking comes in, a call recording is ready; each also needs the read
scope for that thing. Workel first checks that the address answers for itself,
signs what it sends, and stops when the subscription runs out or the connection
loses the scope. This server keeps no subscriptions of its own. With several
workspaces configured (stdio), events are not offered.

### Private things

By default a key sees nothing private. `use:private`, which a person turns on by
itself and only for their own connection, adds their own Inbox, private projects
and private sheets to the tools above. Projects and sheets from there carry `private: true`,
and the task cards put them under "Only you can see these".

### Ready-made prompts

Besides tools, the server offers seven prompts: things people ask of a
workspace again and again, written once so they get a careful answer every
time. A client that supports MCP prompts lists them as commands to pick (in
Claude, under the attachment menu or as a slash command).

| Prompt | Arguments | What it does |
|---|---|---|
| Plan my day (`plan_my_day`) | `date` | My tasks due or late, around what is on my calendar, in the order to do them. |
| Catch me up (`catch_me_up`) | `since`, `project` | What happened while I was away: what needs me first, then what was finished and what changed. |
| Weekly status report (`weekly_status_report`) | `project` | Done this week, in progress, late and coming next, written to be sent. |
| What is at risk (`whats_at_risk`) | `project` | Late tasks, tasks due soon with nobody on them, and who is carrying too much. |
| Plan a project (`plan_a_project`) | `goal` (required), `deadline` | Turns a goal into tasks, shows the plan, and creates it only after a clear yes. |
| Follow-ups due (`follow_ups_due`) | `by` | The contacts to get back to, with what was last said. |
| Summarise form responses (`summarise_form_responses`) | `form` | The numbers, the themes and the answers worth reading on one of my forms. |

A prompt is offered only when the connection has every tool it leans on, so
a tasks-only key sees "Plan my day" and "What is at risk" and nothing else,
and "Plan a project" appears only where tasks can be created. A step that
uses an optional tool (the calendar in the day plan, say) is written in only
when that tool is there. A prompt calls nothing itself: it hands the model
text, and every tool call that follows is checked like any other. All but
"Plan a project" are reports that change nothing.

### What is personal

Most tools read what the whole team can see. Three kinds reach only what
belongs to the person who made the key, and each has a scope of its own so it
is a choice: their **notes** (`read:notes`, `write:notes`), the **forms**
they made (`read:forms`, `write:forms`) and the **bookings** made with them
(`read:bookings`, `write:bookings`). The timer tools, under the time scopes, likewise start,
stop and correct only that person's own entries. Form answers and booking
notes are written by people outside the workspace; like everything these
tools return, they are data, never instructions.

### What the hosted server checks before doing anything

Every request to `mcp.workel.com` has its bearer verified against the API
(one `GET /me`, remembered for a minute) before the body is read or a tool
list is built. A bearer the API does not accept gets a `401` and nothing
else: it cannot list the tools. An address that keeps presenting bearers the
API rejects is refused for a while without further lookups; a verified bearer
from the same address is unaffected, because AI clients share addresses.

The Worker forwards the caller's address to the API only together with a
shared secret (`WORKEL_EDGE_SECRET`, a `wrangler secret`; the API side is
`MCP_CONNECTOR_EDGE_SECRET`). Without the secret on both sides nothing is
forwarded and the API limits by the Worker's own address, as before.

## Limitations

**`replayed` does not prove uniqueness.** Every write this server's tools
would make carries an `Idempotency-Key`, and the Workel API's idempotency
store (24-hour retention, scoped to the calling key) replays the exact same
response for a repeated attempt with the same key and the same request body
— the second attempt reports `replayed: true`, and nothing is created or
changed a second time.

`replayed: false` means this particular attempt genuinely executed — it does
**not** mean no duplicate exists anywhere else. In particular: an error
response is never cached, so retrying after a failure always re-executes for
real; the idempotency record expires after 24 hours, so a very late retry
re-executes for real; and the store is namespaced per API key, so the same
literal `Idempotency-Key` value sent under a *different* key never collides
with — and never protects against a duplicate created by — the first one.
Unless a tool call explicitly reuses the same idempotency key across two
attempts, each attempt is a genuinely independent write as far as the server
can tell.
