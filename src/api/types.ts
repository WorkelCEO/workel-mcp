/**
 * Wire response shapes for the Workel Public API v1, and the tool-facing
 * shapes `mapping.ts` translates them into.
 *
 * `Wire*` types mirror `docs/openapi/public-api-v1.yaml` exactly — same
 * field names, same required/nullable shape — because that file (plus the
 * FormRequests under `app/Http/Requests/PublicApi/V1/` for the write side)
 * is the authority for wire vocabulary, not this comment or any design doc.
 * The tool-facing types (no `Wire` prefix) are what every MCP tool speaks;
 * keeping the two families textually distinct means a `WireTask` leaking
 * into code that expects a `Task` is a compile error, not a runtime bug.
 *
 * Types only — no runtime code, no functions. The translation itself lives
 * in `mapping.ts`.
 */

// ---------------------------------------------------------------------------
// Project
// spec: backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:477-492
// ---------------------------------------------------------------------------

export interface WireProject {
  id: string;
  name: string;
  description: string | null;
  /** The project's mark. Optional: an API from before 2026-12-24 does not send it. */
  emoji?: string | null;
  /** Optional: an API from before 2026-12-29 does not send it. */
  archived?: boolean;
  /** Only the person this connection acts as can see it. Sent only where they let the connection use private things. */
  private?: boolean;
  /** Their own Inbox, which is a project of its own. */
  inbox?: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export interface Project {
  id: string;
  name: string;
  description: string | null;
  archived?: boolean;
  private?: boolean;
  inbox?: boolean;
  created_at: string | null;
  updated_at: string | null;
}

// ---------------------------------------------------------------------------
// Column (a Workel "card" — a board column such as "To Do"/"In Progress",
// not a task, per the Card schema's own description).
//
// This is deliberately the narrower shape embedded in a Task response
// (TaskCardSummary — id/name/is_done only), not the full board-column
// listing shape (Card, which additionally has `order`). The full listing
// shape belongs to whichever future task builds the `GET
// /projects/{id}/cards` tool; this task only needs the shape a Task's
// nested `card` object carries.
// spec (TaskCardSummary): backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:508-517
// spec (full Card, for reference/out of scope): backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:494-506
// ---------------------------------------------------------------------------

export interface WireCard {
  id: string;
  name: string;
  is_done: boolean;
}

export interface Column {
  id: string;
  name: string;
  is_done: boolean;
}

// ---------------------------------------------------------------------------
// ProjectColumn — the FULL board-column listing shape referenced above
// (`GET /projects/{id}/cards`, T7). Distinct from `WireCard`/`Column`
// (the narrower shape nested inside a Task response) rather than an
// extension of it: `order` is meaningful only for the standalone listing
// of a project's columns (it drives the display order of the board), and
// keeping the two types textually separate means a `Column` embedded in a
// `Task` can never be mistaken for a listing row that also carries `order`.
// `order` is a non-nullable `integer default 0` at the DB column level
// (no cast on the model) — never rendered null.
// spec: backend/services/laravel-backend/app/Http/Resources/PublicApi/V1/CardResource.php
// (this endpoint predates the OpenAPI spec's own Card schema at
// public-api-v1.yaml:494-506, which this resource matches field-for-field)
// ---------------------------------------------------------------------------

export interface WireProjectColumn {
  id: string;
  name: string;
  is_done: boolean;
  order: number;
}

export interface ProjectColumn {
  id: string;
  name: string;
  is_done: boolean;
  order: number;
}

// ---------------------------------------------------------------------------
// Member
// spec: backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:651-672
// ---------------------------------------------------------------------------

export type MemberRole = 'owner' | 'admin' | 'member' | null;

export interface WireMember {
  id: string;
  name: string;
  email: string;
  role: MemberRole;
  joined_at: string | null;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  role: MemberRole;
  joined_at: string | null;
}

// ---------------------------------------------------------------------------
// Task
//
// The wire shape's `card` field (a nullable WireCard) becomes `column` +
// a derived `column_id` on the tool-facing Task — see `mapTaskFromWire` in
// mapping.ts. Every other field keeps its name: the OpenAPI Task schema
// already uses tool-natural names (`title`, `due_date`, `due_time`,
// `assignee_ids`, ...) on read — only the WRITE endpoints (StorePublicTaskRequest
// / UpdatePublicTaskRequest) use the differently-named wire fields
// (`title_text`, `end_date`, `end_time`, `user_ids`).
//
// `priority` is freeform on read (whatever is stored), unlike the write
// endpoints which constrain it to a fixed enum — so it is typed as a bare
// nullable string here, not a union of the write-side literals.
// spec: backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:519-577
// cross-checked against the actual serializer:
// backend/services/laravel-backend/app/Http/Resources/PublicApi/V1/TaskResource.php:43-66
// ---------------------------------------------------------------------------

/**
 * A task's cover image, or null when it has none. Read-only over this API:
 * covers are created by file upload, so there is no way to SET one from a
 * tool call — only to see the one that exists.
 */
export interface WireTaskCover {
  url: string | null;
  name: string | null;
  type: string | null;
  size: number | null;
}

export interface WireTaskAttachmentUploader {
  id: string;
  name: string;
}

export interface WireTaskAttachment {
  id: string;
  name: string | null;
  url: string | null;
  type: string | null;
  size: number | null;
  uploaded_by: WireTaskAttachmentUploader | null;
  created_at: string | null;
}

export interface WireTask {
  id: string;
  title: string;
  description: string | null;
  project_id: string | null;
  card: WireCard | null;
  priority: string | null;
  due_date: string | null;
  due_time: string | null;
  progress: number | null;
  completed: boolean;
  assignee_ids: string[];
  // Present on GET /tasks/{id} and the PATCH response; ABSENT from the
  // listing, which omits both so a page of tasks costs no extra queries.
  cover_image?: WireTaskCover | null;
  attachments?: WireTaskAttachment[];
  created_at: string | null;
  updated_at: string | null;
  // Added to the API on 2026-12-16. Optional here so an API that predates
  // them (an older self-hosted or staging server) still maps:
  // `mapTaskFromWire` reads a missing one as null / 0.
  start_date?: string | null;
  recurrence?: TaskRecurrence | null;
  recurrence_interval?: number | null;
  parent_task_id?: string | null;
  subtask_count?: number;
  url?: string;
  // Added on 2026-12-24, read by the project status card only.
  completed_at?: string | null;
}

/** How a task repeats. `weekdays` is Monday to Friday. */
export type TaskRecurrence = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly';

/**
 * One row of a task's history. `action` is human-readable prose ("created a
 * new task", "updated progress", "commented on", suffixed " via API" when the
 * change came through this API) — deliberately NOT an enum, so never branch
 * on its exact text.
 */
export interface WireTaskActivity {
  id: string;
  action: string | null;
  actor: WireTaskAttachmentUploader | null;
  occurred_at: string | null;
}

export interface TaskCover {
  url: string | null;
  name: string | null;
  type: string | null;
  size: number | null;
}

export interface TaskAttachmentUploader {
  id: string;
  name: string;
}

export interface TaskAttachment {
  id: string;
  name: string | null;
  url: string | null;
  type: string | null;
  size: number | null;
  uploaded_by: TaskAttachmentUploader | null;
  created_at: string | null;
}

export interface TaskActivity {
  id: string;
  action: string | null;
  actor: TaskAttachmentUploader | null;
  occurred_at: string | null;
}

export interface Task {
  id: string;
  title: string;
  description: string | null;
  project_id: string | null;
  column: Column | null;
  column_id: string | null;
  priority: string | null;
  due_date: string | null;
  due_time: string | null;
  progress: number | null;
  completed: boolean;
  assignee_ids: string[];
  // Detail-only, mirroring the wire shape: undefined on a listed task,
  // present (possibly null / empty) on a fetched one.
  cover_image?: TaskCover | null;
  attachments?: TaskAttachment[];
  created_at: string | null;
  updated_at: string | null;
  start_date: string | null;
  recurrence: TaskRecurrence | null;
  recurrence_interval: number | null;
  parent_task_id: string | null;
  subtask_count: number;
  /** The task's page in the Workel web app; null from an API that predates it. */
  url: string | null;
}

// ---------------------------------------------------------------------------
// TaskComment
// spec (TaskCommentAuthor): backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:579-586
// spec (TaskComment): backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:588-600
// ---------------------------------------------------------------------------

export interface WireTaskCommentAuthor {
  id: string;
  name: string;
}

export interface TaskCommentAuthor {
  id: string;
  name: string;
}

export interface WireTaskComment {
  id: string;
  body: string;
  author: WireTaskCommentAuthor | null;
  created_at: string | null;
}

export interface TaskComment {
  id: string;
  body: string;
  author: TaskCommentAuthor | null;
  created_at: string | null;
}

// ---------------------------------------------------------------------------
// Event
//
// The read shape is deliberately thinner than the create-event write
// request — it has no `reminder_at`, `timezone`, `reminder_minutes_before`,
// `repeat_interval`, `meet_link`, `order`, or `invited_users`. Those are
// write-only fields on this surface; there is nothing to rename here since
// nothing on this shape differs from its tool-facing name.
// spec: backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:602-649
// ---------------------------------------------------------------------------

export type EventRepeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | null;

export interface WireEvent {
  id: string;
  title: string;
  description: string | null;
  date: string | null;
  /** The event's last day; equal to `date` for an event on one day. Absent on an API older than 2026-12. */
  end_day?: string | null;
  all_day?: boolean;
  /** Invited user ids, without the organiser. Absent on an API older than 2026-12. */
  invited_user_ids?: string[];
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  project_id: string | null;
  workspace_id: string | null;
  color: string | null;
  repeat: EventRepeat;
  created_at: string | null;
  updated_at: string | null;
}

export interface Event {
  id: string;
  title: string;
  description: string | null;
  date: string | null;
  end_day: string | null;
  all_day: boolean;
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  project_id: string | null;
  workspace_id: string | null;
  color: string | null;
  repeat: EventRepeat;
  /** `null` when the API did not say (an older API), never a guessed empty list. */
  invited_user_ids: string[] | null;
  created_at: string | null;
  updated_at: string | null;
}

// ---------------------------------------------------------------------------
// Pagination envelope (T7)
//
// Every list endpoint on this surface wraps its rows in this exact shape —
// `{data: [...], meta: {next_cursor}}` — never a bare array and never the
// tool-facing `{items, next_cursor}` shape `output.ts`'s `listEnvelope`
// produces (those are two different envelopes for two different layers: this
// one is what the wire sends, that one is what a tool hands back). `T` is
// always one of the `Wire*` response types above.
// spec: backend/services/laravel-backend/app/Http/Responses/PublicApi/CursorPage.php
// ---------------------------------------------------------------------------

export interface WireCursorPage<T> {
  data: T[];
  meta: {
    next_cursor: string | null;
  };
}

// ---------------------------------------------------------------------------
// Single-resource envelope
//
// The sibling of `WireCursorPage` for endpoints that return ONE record rather
// than a page: `{data: {...}}`, with no `meta`. Every single-object endpoint on
// this surface wraps its record this way — a `show()` response and the body a
// `store()`/`update()` echoes back alike — because they are all Laravel API
// Resources, and a Resource always wraps.
//
// This type exists to make that wrapping impossible to forget. Declaring a
// handler's response as the bare `Wire*` type instead type-checks perfectly
// while handing the envelope to the mapper, which then reads every field off
// the wrapper and finds nothing: `workel_get_task` threw
// "Cannot read properties of undefined (reading 'length')" on the absent
// `description`, and `workel_update_task` reported `column_id: null` for a
// board move that had in fact succeeded. Both were invisible to the suite
// because the fixtures mocked a bare record rather than a wrapped one.
//
// `workel_whoami` is the one endpoint that does NOT wrap — it is a plain JSON
// response, not a Resource — so it correctly reads `result.data` directly.
// spec: Laravel `JsonResource` / `$wrap = 'data'`
// ---------------------------------------------------------------------------

export interface WireItem<T> {
  data: T;
}

// ---------------------------------------------------------------------------
// Time entries (`read:time` / `write:time`)
//
// One block of time someone tracked on a task: a timer they ran, or time they
// logged by hand. A running timer has `ended_at` and `duration_seconds` null
// and `running` true. `project_id` is the task's project today (a task can
// move). `note` is the tracker's own free text.
// spec: backend/services/laravel-backend/app/Http/Resources/PublicApi/V1/TimeEntryResource.php
// ---------------------------------------------------------------------------

export interface WireTimeEntry {
  id: string;
  task_id: string;
  project_id: string | null;
  user: WireTaskAttachmentUploader | null;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  running: boolean;
  billable: boolean;
  note: string | null;
  source: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface TimeEntry {
  id: string;
  task_id: string;
  project_id: string | null;
  user: TaskAttachmentUploader | null;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  running: boolean;
  billable: boolean;
  note: string | null;
  source: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/** The body `POST /time-entries` accepts. */
export interface WireCreateTimeEntry {
  task_id: string;
  duration_seconds: number;
  started_at?: string;
  note?: string;
  billable?: boolean;
}

/** `GET /availability`: when one member is busy, never what with. */
export interface WireAvailability {
  user_id: string;
  time_zone: string;
  working_hours: { start?: string; end?: string; days?: number[] } | null;
  busy: { start: string; end: string }[];
}

/** `POST /tasks/batch`: what was created, and the entries that were not. */
export interface WireTaskBatchResult {
  data: WireTask[];
  errors: { index: number; message: string }[];
}

// ─── Docs, project chat, project files, activity, search (2026-12-16) ────

/** A person as these endpoints give one: never an email or a picture. */
export interface WirePerson {
  id: string;
  name: string;
}

export interface WireDoc {
  id: string;
  name: string;
  description: string | null;
  project_id: string | null;
  created_by: string | null;
  /** On `GET /docs/{id}` and the create response only. */
  text?: string;
  url: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface WireChat {
  id: string;
  name: string | null;
  project_id: string;
  updated_at: string | null;
}

export interface WireChatMessage {
  id: string;
  chat_id: string;
  author: WirePerson | null;
  text: string;
  attachments: { id: string; name: string | null; type: string | null; size: number | null }[];
  reply_to_message_id: string | null;
  thread_root_id: string | null;
  edited: boolean;
  created_at: string | null;
}

export interface WireFile {
  id: string;
  name: string | null;
  type: string | null;
  size: number | null;
  project_id: string | null;
  folder_id: string | null;
  url: string | null;
  uploaded_by: WirePerson | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface WireFileText {
  id: string;
  name: string | null;
  readable: boolean;
  text: string | null;
  truncated: boolean;
}

export interface WireActivity {
  id: string;
  action: string | null;
  actor: WirePerson | null;
  subject: { type: 'task' | 'comment' | 'project'; id: string } | null;
  occurred_at: string | null;
}

export interface WireSearchResult {
  type: 'project' | 'task' | 'doc' | 'file';
  id: string;
  title: string | null;
  project_id: string | null;
  url: string | null;
  updated_at: string | null;
}

export interface WireSearchResponse {
  data: WireSearchResult[];
  meta: { searched: string[]; not_searched: string[] };
}

// ---------------------------------------------------------------------------
// Contacts (`read:contacts` / `write:contacts`)
//
// Only contacts shared with the whole workspace. `notes` and `history` are
// present on one contact, never in a list.
// spec: backend/services/laravel-backend/app/Http/Resources/PublicApi/V1/ContactResource.php
// ---------------------------------------------------------------------------

export interface WireContactEntry {
  label?: string | null;
  value: string;
}

export interface WireContactActivity {
  id: string;
  contact_id: string;
  kind: string;
  body: string | null;
  happened_at: string | null;
  author: WirePerson | null;
  created_at: string | null;
}

export interface WireContact {
  id: string;
  name: string;
  first_name: string;
  last_name: string | null;
  job_title: string | null;
  company: { id: string; name: string } | null;
  emails: WireContactEntry[];
  phones: WireContactEntry[];
  tags: string[];
  owner: WirePerson | null;
  last_contact: { at: string; by: WirePerson | null } | null;
  follow_up: { on: string; note: string | null } | null;
  notes?: string | null;
  history?: WireContactActivity[];
  created_at: string | null;
  updated_at: string | null;
}

// Notes (`read:notes` / `write:notes`): the key creator's own, nobody else's.
// spec: .../PublicApi/V1/NoteResource.php
export interface WireNote {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  archived: boolean;
  remind_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

// Forms (`read:forms`): the forms the key's creator made. `questions` is
// present on one form, never in a list.
// spec: .../PublicApi/V1/FormResource.php and FormsController::responses
export interface WireForm {
  id: string;
  title: string;
  description: string | null;
  status: string;
  response_count: number;
  last_response_at: string | null;
  /** `options` (the choices, as words) only from an API since 2026-12-24. */
  questions?: { id: string; label: string; type: string; required: boolean; options?: string[]; rows?: string[] }[];
  /** Where people answer it, and where its maker changes it. On one form only, from an API since 2026-12-29. */
  url?: string;
  edit_url?: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface WireFormResponse {
  id: string;
  form_id: string;
  respondent: { name: string | null; email: string | null };
  answers: { question_id: string; question: string; type: string; answer: string; file_url?: string }[];
  submitted_at: string | null;
}

// Bookings (`read:bookings`): the ones whose host is the key's creator.
// spec: .../PublicApi/V1/BookingResource.php
export interface WireBooking {
  id: string;
  status: string;
  type: { id: string; title: string; duration_minutes: number } | null;
  starts_at: string | null;
  ends_at: string | null;
  guest: { name: string; email: string; time_zone: string | null };
  note: string | null;
  event_id: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  created_at: string | null;
}

// Group chats (`write:group_chats`): who is in them, never what was said.
// spec: .../PublicApi/V1/GroupChatResource.php
export interface WireGroupChat {
  id: string;
  name: string | null;
  members: WirePerson[];
  created_at: string | null;
}

// What a delete or a restore answers with (`delete:items`).
// spec: .../PublicApi/V1/TrashController.php
export interface WireTrashedItem {
  id: string;
  name: string;
  deleted: boolean;
  /** After a delete: false only for a blank note, which leaves nothing to bring back. */
  can_restore?: boolean;
}

// ---------------------------------------------------------------------------
// Recorded calls (`read:calls`)

export interface WireCall {
  id: string;
  title: string;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  started_by: { id: string; name: string } | null;
  transcript_status: string;
  /** What writing it down would cost, for a call nobody has had written down yet. */
  transcript_credits: number | null;
}

export interface WireCallWithWords extends WireCall {
  transcript: { status: string; text: string | null; partial: boolean; reason: string | null };
}

// ---------------------------------------------------------------------------
// What this connection changed on tasks (`write:undo`)

export interface WireAppChange {
  id: number;
  kind: 'created' | 'updated';
  task_id: string;
  /** Null for a task that is gone, or out of reach now. */
  title: string | null;
  url: string | null;
  project: string | null;
  changes: Array<{ field: string; from: string | null; to: string | null }>;
  at: string | null;
}

export interface WireUndoResult {
  id: number;
  task_id: string;
  title: string;
  undone: boolean;
  note: string | null;
}

// ---------------------------------------------------------------------------
// Sheets (`read:sheets` / `write:sheets`)

export type SheetValue = string | number | boolean | null;

export interface WireSheetSummary {
  id: string;
  name: string;
  project: { id: string; name: string } | null;
  private: boolean;
  can_edit: boolean;
  revision: number;
  url: string;
  updated_at: string | null;
}

export interface WireSheet extends WireSheetSummary {
  tabs: Array<{ id: string; name: string; last_row: number }>;
  tab: { id: string; name: string };
  /** Cells by column letter; an empty one is left out. */
  rows: Array<{ row: number; cells: Record<string, SheetValue> }>;
  formulas: Record<string, string>;
  not_calculated: string[];
  next_row: number | null;
}

// ---------------------------------------------------------------------------
// Everything about one client (`read:contacts`). A part is null without its own scope.

export interface WireClientOverview {
  contact: WireContact;
  projects: Array<{ id: string; name: string; emoji: string | null; url: string }> | null;
  tasks: {
    total: number;
    done: number;
    late: number;
    open: Array<{
      id: string; title: string; project_id: string; priority: string | null; due_date: string | null;
      late: boolean; assignees: string[]; url: string;
    }>;
  } | null;
  time: { month: string; seconds: number } | null;
  bookings: Array<{
    id: string; title: string | null; status: string; guest: string | null; starts_at: string | null; ends_at: string | null; past: boolean;
  }> | null;
  form_answers: Array<{ id: string; form_id: string; form: string; submitted_at: string | null }> | null;
}

// ---------------------------------------------------------------------------
// Automations (`write:automations`)

export interface AutomationWords {
  when: string;
  only_if: string[];
  /** Whether one of only_if is enough. */
  any: boolean;
  then: string[];
}

export interface WireAutomation {
  id: string;
  name: string;
  enabled: boolean;
  stopped_reason: string | null;
  words: AutomationWords;
  last_run_at: string | null;
  url: string;
  created_at: string | null;
}

export interface WireAutomationPreview {
  words: AutomationWords;
  rule: Record<string, unknown>;
  /** Up to five that would have set it off lately, newest first. Null for one that runs at set times. */
  recent: Array<{ title: string; at: string | null; task_id: string | null }> | null;
}

// ---------------------------------------------------------------------------
// The person's own mail (`read:mail` / `write:mail_drafts`)

export interface WireMailPerson {
  name: string | null;
  email: string | null;
}

export interface WireMailThread {
  id: string;
  subject: string;
  from: WireMailPerson | null;
  snippet: string;
  mailbox: string | null;
  unread: boolean;
  message_count: number;
  last_message_at: string | null;
  url: string;
  waiting_for?: string | null;
}

export interface WireMailThreadWithMessages extends WireMailThread {
  messages: Array<{
    id: string; from: WireMailPerson; to: WireMailPerson[]; sent_at: string | null; text: string; cut: boolean; attachments: string[];
  }>;
  earlier_messages: number;
}

export interface WireMailDraft {
  id: string;
  thread_id: string;
  to: unknown;
  cc: unknown;
  subject: string | null;
  text: string;
  sent: boolean;
  url: string;
}

// ---------------------------------------------------------------------------
// Alerts to an app's own address (`read:alerts`)

export interface WireAlertEvent {
  name: string;
  description: string;
  argument: string | null;
  argument_required: boolean;
}

export interface WireAlert {
  id: string;
  event: string;
  arguments: Record<string, string>;
  expires_at: string;
  created_at: string | null;
}
