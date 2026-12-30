/**
 * Turns a Public API v1 error response into text an LLM tool-caller can act
 * on. Pure and network-free — it only inspects the `status`/`body` a caller
 * already received; it never makes a request.
 *
 * The one other wire value this module reports is `error.param` — the name of
 * the request field the server rejected — and only after it has been reduced
 * to the safe token charset (`sanitizeUntrustedToken`), so it can name a field
 * but never carry prose. Without it a model was told "a field failed
 * validation" with no way to know which (MCP audit 2026-12-14).
 *
 * Matches on `error.code` ONLY, never on `error.message` (which one code passes on: see `SPOKEN_CODE`). The upstream
 * `message` is documented as "not intended for stable string matching —
 * match on `code`" (OpenAPI spec, ErrorEnvelope.code description) and is
 * never read by this module for ANY purpose — not for matching, and not
 * for interpolation into the text this module produces. `message` (and any
 * unrecognized `code`, which is untrusted input the same way) could contain
 * attacker- or record-controlled text (e.g. a workspace name laundered into
 * a validation message); the tool-facing text this module emits never
 * repeats it back verbatim (D8).
 *
 * `API_ERROR_CODES` below is a hand-derived snapshot of every
 * `ErrorEnvelope::make(...)` call site in
 * `backend/services/laravel-backend/app/` as of the commit this file was
 * written against (grepped directly, then cross-checked against the `code`
 * enum documented in
 * `backend/services/laravel-backend/docs/openapi/public-api-v1.yaml:445-457`,
 * which itself is explicitly "non-exhaustive — new codes may be added
 * without a version bump"). The test suite proves every code in that array
 * has a message mapped — it proves internal consistency of this file, NOT
 * that the array still matches the live API. Re-derive it by re-running the
 * grep in this file's header the next time this module is touched.
 *
 * The one response shape this module must also tolerate is NOT the
 * envelope at all: an uncaught `\Throwable` inside the Laravel app never
 * reaches `ErrorEnvelope::make()` (`app/Exceptions/Handler.php:429-432`
 * returns `null` for anything that isn't a `ValidationException` or an
 * `HttpException`, which is Laravel's signal to fall through to its own
 * default JSON rendering — `{"message":"Server Error"}` in production, with
 * no `error` key and, because `AttachRequestId`'s post-`$next()` header
 * write never runs on an exception-unwound path either, typically no
 * `X-Request-Id` header). `mapApiError` must produce a sane result for that
 * shape too, without throwing.
 */

/** Character class an untrusted string is reduced to before ever appearing in output text. */
const SAFE_TOKEN_PATTERN = /[^A-Za-z0-9_.:-]/g;

/** Shared cap for both an unrecognized `code` and a `request_id` — see `sanitizeUntrustedToken`. */
const MAX_TOKEN_LENGTH = 64;

/**
 * Strips `value` to `SAFE_TOKEN_PATTERN` and truncates to `MAX_TOKEN_LENGTH`.
 * Used for anything that reaches this module from the wire and is destined
 * to be interpolated into a tool-facing message: an unrecognized `code`, and
 * a `request_id` (caller-supplied header OR envelope body — both are just as
 * untrusted as any other wire value, regardless of how well-behaved the
 * server that is supposed to have generated them is meant to be).
 * Returns `null` when `value` isn't a non-empty string, or when nothing
 * survives stripping (e.g. a value made entirely of disallowed characters).
 */
function sanitizeUntrustedToken(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const stripped = value.replace(SAFE_TOKEN_PATTERN, '');
  if (stripped.length === 0) return null;
  return stripped.length > MAX_TOKEN_LENGTH ? stripped.slice(0, MAX_TOKEN_LENGTH) : stripped;
}

// ---------------------------------------------------------------------------
// The code inventory. One entry per distinct `code` string passed to
// `ErrorEnvelope::make(...)` anywhere under `backend/services/laravel-backend/app/`.
// `status`/`type` are read from the same call site as the code (`type` is
// the envelope's broad category — `authentication_error` / `permission_error`
// / `invalid_request_error` / `rate_limit_error` / `idempotency_error` — per
// the OpenAPI ErrorEnvelope.type description, cross-checked against every
// citation below and consistent in every case).
// ---------------------------------------------------------------------------

export const API_ERROR_CODES = [
  // auth:api-key guard itself has no token / an unparseable one — the ONLY
  // interception point for that failure on /api/public/v1/* per the
  // docblock on Authenticate::unauthenticated() (Laravel's exception
  // Handler special-cases HttpResponseException and returns this verbatim
  // before Handler.php is ever consulted).
  { code: 'invalid_api_key', status: 401, type: 'authentication_error' }, // app/Http/Middleware/Authenticate.php:44-52

  // A key resolved by the guard, but it isn't a WorkspaceApiKey instance —
  // i.e. no usable key at all. Two independent middleware emit the same code.
  { code: 'api_key_required', status: 401, type: 'authentication_error' }, // app/Http/Middleware/PublicApi/RequireAnyApiKey.php:31-39, app/Http/Middleware/EnsureApiKeyScope.php:34-36

  // The key resolved fine but WorkspaceApiKey::isActive() is false (revoked/disabled).
  { code: 'api_key_disabled', status: 403, type: 'permission_error' }, // app/Http/Middleware/PublicApi/RequireAnyApiKey.php:41-49, app/Http/Middleware/EnsureApiKeyScope.php:38-40

  // Per-route scope assertion: the key's token doesn't carry the ability this route requires.
  { code: 'scope_required', status: 403, type: 'permission_error' }, // app/Http/Middleware/EnsureApiKeyScope.php:48-50

  // Default-deny terminal: a route that asserted no scope middleware at all.
  { code: 'scope_not_asserted', status: 403, type: 'permission_error' }, // app/Http/Middleware/RequireAssertedApiKeyScope.php:26-29

  // Plan rules (config/plan_features.php): a hand-made key on a plan without
  // the Public API, and a connected AI tool trying to write on Free.
  { code: 'plan_required', status: 403, type: 'permission_error' }, // app/Http/Middleware/EnsureApiKeyScope.php (plan_required)
  { code: 'plan_read_only', status: 403, type: 'permission_error' }, // app/Http/Middleware/EnsureApiKeyScope.php (plan_read_only)

  // Authenticated + correctly scoped, but denied at the per-project permission layer.
  { code: 'forbidden', status: 403, type: 'permission_error' }, // app/Http/Controllers/Api/PublicApi/V1/TasksController.php:243-252

  // FormRequest field validation failure. Emitted from every write FormRequest's failedValidation().
  { code: 'validation_error', status: 422, type: 'invalid_request_error' }, // app/Http/Requests/PublicApi/V1/StorePublicTaskRequest.php:88-91, UpdatePublicTaskRequest.php:82-85, StorePublicTaskCommentRequest.php:58-61, StorePublicEventRequest.php:125-128

  { code: 'no_open_column', status: 422, type: 'invalid_request_error' }, // app/Http/Controllers/Api/PublicApi/V1/TasksController.php:254-270

  { code: 'invalid_assignee', status: 422, type: 'invalid_request_error' }, // app/Http/Controllers/Api/PublicApi/V1/TasksController.php:273-286

  { code: 'inbox_project', status: 422, type: 'invalid_request_error' }, // app/Http/Controllers/Api/PublicApi/V1/TasksController.php:345-356

  { code: 'invalid_date', status: 422, type: 'invalid_request_error' }, // app/Http/Controllers/Api/PublicApi/V1/EventsController.php:183-195

  { code: 'window_too_large', status: 422, type: 'invalid_request_error' }, // app/Http/Controllers/Api/PublicApi/V1/EventsController.php:198-207

  // Resource lookup miss OR the caller's key can't see it — no existence oracle by design.
  { code: 'not_found', status: 404, type: 'invalid_request_error' }, // app/Http/Controllers/Api/PublicApi/V1/TasksController.php:466-469, TaskCommentsController.php:135-138, ProjectsController.php:95-98

  { code: 'idempotency_key_reuse', status: 409, type: 'idempotency_error' }, // app/Http/Middleware/PublicApi/PublicApiIdempotency.php:86-95

  { code: 'key_rate_limited', status: 429, type: 'rate_limit_error' }, // app/Providers/RouteServiceProvider.php:179-184
  { code: 'workspace_rate_limited', status: 429, type: 'rate_limit_error' }, // app/Providers/RouteServiceProvider.php:185-190
  { code: 'write_rate_limited', status: 429, type: 'rate_limit_error' }, // app/Providers/RouteServiceProvider.php:206-214
  { code: 'anonymous_rate_limited', status: 429, type: 'rate_limit_error' }, // app/Providers/RouteServiceProvider.php:236-243

  // Added 2026-12-14 from a fresh grep of every ErrorEnvelope::make() call site.
  { code: 'column_required', status: 422, type: 'invalid_request_error' }, // TasksController.php (update: card_id cleared)
  { code: 'invalid_column', status: 422, type: 'invalid_request_error' }, // TasksController.php (update: card_id not visible)
  { code: 'project_limit_reached', status: 403, type: 'permission_error' }, // ProjectsController.php (store)
  { code: 'subscription_required', status: 403, type: 'permission_error' }, // Concerns/RefusesLockedWorkspaces.php
  { code: 'storage_quota_exceeded', status: 403, type: 'permission_error' }, // TaskAttachmentsController.php
  { code: 'upload_failed', status: 500, type: 'api_error' }, // TaskAttachmentsController.php
  // Editing a doc and direct messages, 2026-12-28. The doc codes come from the
  // collaboration server (yjs-server src/doc-edit.ts) through DocsController.php (update).
  { code: 'text_not_found', status: 422, type: 'invalid_request_error' },
  { code: 'text_not_unique', status: 422, type: 'invalid_request_error' },
  { code: 'line_break', status: 422, type: 'invalid_request_error' },
  { code: 'place_not_found', status: 422, type: 'invalid_request_error' },
  { code: 'place_not_unique', status: 422, type: 'invalid_request_error' },
  { code: 'doc_not_editable', status: 422, type: 'invalid_request_error' },
  { code: 'doc_too_large', status: 422, type: 'invalid_request_error' },
  { code: 'editor_unavailable', status: 503, type: 'api_error' }, // DocsController.php (update)
  { code: 'invalid_recipient', status: 422, type: 'invalid_request_error' }, // DirectMessagesController.php, GroupChatsController.php
  // Bookings, project changes, forms, group chats and the Trash, 2026-12-29.
  { code: 'conflict', status: 409, type: 'invalid_request_error' }, // BookingsController.php, DelegatesToWebActions.php
  { code: 'time_not_free', status: 409, type: 'invalid_request_error' }, // BookingsController.php (reschedule)
  { code: 'column_not_empty', status: 409, type: 'invalid_request_error' }, // ProjectsController.php (destroyCard)
  { code: 'last_columns', status: 409, type: 'invalid_request_error' }, // ProjectsController.php (destroyCard)
  { code: 'name_mismatch', status: 409, type: 'invalid_request_error' }, // TrashController.php
  // Calls, sheets, automations, mail and alerts, 2026-12-30.
  { code: 'feature_unavailable', status: 403, type: 'permission_error' }, // Concerns/ReadsApiKeyContext.php
  { code: 'automation_refused', status: 422, type: 'invalid_request_error' }, // AutomationsController.php (403 for what the key may not do itself)
  { code: 'limit_reached', status: 409, type: 'invalid_request_error' }, // AlertsController.php
  { code: 'callback_failed', status: 422, type: 'invalid_request_error' }, // AlertsController.php; `param` is the reason
] as const;

export type KnownApiErrorCode = (typeof API_ERROR_CODES)[number]['code'];

/**
 * One model-actionable message per known code. Deliberately never reads
 * `error.message` from the wire — every string below is fully static,
 * written from the code's own call site, so a compromised or merely
 * confusing upstream message can never reach this module's output even for
 * a code we recognize.
 *
 * `Record<KnownApiErrorCode, string>` makes an entry missing for any member
 * of `API_ERROR_CODES` a TypeScript compile error (belt) in addition to the
 * runtime totality test in errors.test.ts (suspenders).
 */
const ERROR_CODE_MESSAGES: Record<KnownApiErrorCode, string> = {
  invalid_api_key:
    'The API key was rejected — it is missing, malformed, or not recognized by the server. ' +
    'This will not succeed by retrying the same request: the configured API key needs to be replaced ' +
    'with a valid, current workspace API key before this tool can be used again.',

  api_key_required:
    'No usable API key was presented with this request. This will not succeed by retrying: ' +
    "check that the server's API key configuration is actually set before trying again.",

  api_key_disabled:
    'This API key has been disabled and can no longer authenticate requests. This will not succeed ' +
    'by retrying — a new or re-enabled API key is required before this tool can be used again.',

  scope_required:
    "The current API key does not carry the scope this operation requires. A key's scopes can be " +
    'narrowed after the key was issued, so this can appear even for a key that used to work. ' +
    "Restarting the MCP server re-probes the key's currently available scopes; if the scope is " +
    'still missing after a restart, a key with the necessary scope is required — this is not something ' +
    'retrying the same request can fix on its own.',

  scope_not_asserted:
    'This route requires an explicitly asserted API key scope, and the server found none asserted for ' +
    'it. This points at a server-side routing or tool-definition problem rather than anything the caller ' +
    'did wrong, and should not occur through the tools this MCP server exposes.',

  plan_required:
    "This workspace's plan does not include API access, so API keys cannot be used on it (the Public " +
    'API comes with the Max and Team plans). This will not succeed by retrying. The hosted connector at ' +
    'mcp.workel.com, which signs in with OAuth instead of a key, works on every plan.',

  plan_read_only:
    "This workspace's plan lets connected AI tools read but not make changes, so this write was refused. " +
    'This will not succeed by retrying: tell the user that creating or changing things from here needs a ' +
    'paid Workel plan, and that reading still works.',

  forbidden:
    "The request was authenticated and the API key's scope was sufficient, but access to this specific " +
    'project or resource was denied. This is a per-project authorization failure, not a problem with the ' +
    'API key itself — the same key may still work for other projects in this workspace.',

  validation_error:
    'The request was rejected because one or more fields failed validation. Retrying the exact same ' +
    'request will fail the same way — the offending field(s) need to be corrected first.',

  no_open_column:
    'This project has no open (not-done) column to receive a new task. Either specify an existing ' +
    'column explicitly, or create/open one in the project before creating a task without one.',

  invalid_assignee:
    'One or more of the requested assignees are not members of this workspace. Confirm the assignee ' +
    "id(s) against the workspace's member list before retrying.",

  inbox_project:
    'This project is an inbox project and cannot receive tasks created through the API. Choose a ' +
    'different, non-inbox project and retry.',

  invalid_date:
    'One of the date parameters supplied could not be parsed as a valid date. Check its format and ' +
    'value before retrying.',

  window_too_large:
    'The requested date window is larger than the server allows. Narrow the from/to range and retry.',

  not_found:
    'No matching resource was found for this request — OR it exists but is not visible to this API key ' +
    '(a project in a different workspace, a private or archived project, or an inbox project all produce ' +
    'this exact same response, by design, so that a caller cannot use this response to distinguish "does ' +
    'not exist" from "not yours" from "not visible right now"). A 404 here does NOT prove the resource ' +
    'does not exist, and its absence should not be treated or cached as permanent nonexistence — it may ' +
    'become reachable later (e.g. if workspace access changes) with no change on the caller\'s side at all.',

  idempotency_key_reuse:
    'The Idempotency-Key supplied for this request was already used with a different request body. Use ' +
    'a fresh Idempotency-Key for a genuinely new request, or resend the exact original request body to ' +
    'get back the original result.',

  key_rate_limited:
    "This API key has exceeded its per-minute request budget. This is transient — it's reasonable to " +
    'wait and retry with backoff.',

  workspace_rate_limited:
    "This workspace has exceeded its per-minute request budget across all of its API keys. This is " +
    "transient — it's reasonable to wait and retry with backoff.",

  write_rate_limited:
    "This API key has exceeded its per-minute WRITE-request budget specifically. This is transient — " +
    "it's reasonable to wait and retry with backoff, and to prefer fewer, larger write requests where " +
    'possible.',

  anonymous_rate_limited:
    'Too many requests have been made from this network address without a valid API key being ' +
    "recognized. If a key is configured, verify it; if it's valid, this is transient and it's " +
    'reasonable to wait and retry with backoff.',
  column_required:
    'A task must always sit in a column, so its column cannot be cleared. To move the task, pass the id ' +
    'of another column (workel_list_project_columns lists them); to leave it where it is, omit the field.',

  invalid_column:
    'That column id does not exist in a project this connection can see. Call workel_list_project_columns ' +
    'for the project to get a valid column id, then retry.',

  project_limit_reached:
    "This workspace has reached the number of projects its plan includes, so a new project was refused. " +
    'This will not succeed by retrying: tell the user they need to archive a project or upgrade the plan.',

  subscription_required:
    "This workspace cannot add anything new right now: its trial has ended, or it has more people or " +
    'projects than its plan includes. This will not succeed by retrying. Tell the user that someone needs ' +
    'to subscribe, or bring the workspace back within its plan, in Workel Settings → Billing. Reading still works.',

  storage_quota_exceeded:
    "This workspace's file storage is full, so the upload was refused. This will not succeed by retrying: " +
    'tell the user to free up space or add storage before uploading again.',

  upload_failed:
    'The server could not store the file. This is a server-side problem, not a problem with the request — ' +
    'retrying once shortly is reasonable.',

  text_not_found:
    'The doc does not say those words in one piece, so nothing was changed. Read the doc again and copy ' +
    'find exactly as it reads now, without Markdown marks (#, -, **, link brackets), from inside a single ' +
    'paragraph, heading, list item or table cell.',

  text_not_unique:
    'The doc says those words more than once, so nothing was changed. Quote more of the words around the ' +
    'place you mean, so that find is there exactly once.',

  line_break:
    'A replacement stays inside its paragraph, so it cannot hold a line break. Nothing was changed. Use ' +
    'add, with add_after, for new paragraphs.',

  place_not_found:
    'Nothing in the doc says what add_after says, so nothing was changed. Copy a heading or a few words of ' +
    'one paragraph exactly, or leave add_after out to add at the end.',

  place_not_unique:
    'More than one part of the doc says what add_after says, so nothing was changed. Give a whole heading, ' +
    'or more of the words of the one paragraph you mean.',

  doc_not_editable:
    'This doc is in an old format that cannot be edited, here or in the app. Nothing was changed, and ' +
    'retrying will not help. A new doc can be created instead, if the user wants that.',

  doc_too_large:
    'This doc has reached its size limit, so it takes no changes. Nothing was changed, and retrying will ' +
    'not help. Suggest continuing in a new doc.',

  editor_unavailable:
    "The doc's editor did not answer, so it is NOT known whether this edit was made. Read the doc before " +
    'trying again: sending the same edit twice could add the same text twice.',

  invalid_recipient:
    'Nothing was done: somebody named here is not an active member of this workspace, is already in the ' +
    'chat, or is the person this connection acts as. Call workel_list_members for valid ids.',

  conflict:
    'Nothing was changed: it is no longer in a state where this can be done. A booking may already be ' +
    'answered, cancelled or over, or still wait to be accepted before it can move; a form may have been ' +
    'changed by someone at the same moment; a sheet may have been changed since it was read; a call may still ' +
    'be recorded or saved. Read it again and tell the user what it says now.',

  time_not_free:
    'The booking was not moved: that time is not one its booking page offers. Call workel_list_booking_times ' +
    'and let the user pick one of those.',

  column_not_empty:
    'The column was not removed because tasks are in it. Ask the user where they should go, move them with ' +
    'workel_update_task, then try again.',

  last_columns:
    'The column was not removed: a project keeps at least two columns. This will not succeed by retrying.',

  name_mismatch:
    'Nothing was deleted: the item with that id is called something else. Read it again, tell the user its ' +
    'exact name, and ask before trying once more.',

  feature_unavailable:
    'This workspace does not have that part of Workel: its plan, its type or an admin leaves it out, or it is not ' +
    'open to everybody yet. This will not succeed by retrying. Tell the user.',

  automation_refused:
    'Nothing was turned on: this automation cannot be made from here as it is. Correct it with what ' +
    'workel_list_automation_options lists, or tell the user what is in the way.',

  limit_reached:
    'This connection already watches as many things as it can. One has to be stopped before another is added.',

  callback_failed:
    'The address given for alerts did not confirm that it takes them, so nothing is watched.',
};

/**
 * The one code whose `message` is passed on. What is wrong with an automation cannot be said by a field name, and
 * these sentences are written in the Workel API itself (AutomationRules, AutomationsController), about a rule this
 * caller just sent. Still only plain characters, cut short and in quotes.
 */
const SPOKEN_CODE = 'automation_refused';

function withReason(message: string, code: string, body: unknown): string {
  if (code !== SPOKEN_CODE) return message;
  const said = (body as { error?: { message?: unknown } }).error?.message;
  if (typeof said !== 'string') return message;
  // eslint-disable-next-line no-control-regex
  const plain = said.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/"/g, "'").trim().slice(0, 300);
  return plain === '' ? message : `${message} Workel says: "${plain}"`;
}

/** True for status codes worth an automatic retry (rate limits, server errors) — false for everything else. */
function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function withRequestIdSuffix(message: string, requestId: string | null): string {
  const suffix = requestId ? `(request_id: ${requestId})` : '(no request_id available)';
  return `${message} ${suffix}`;
}

interface ExtractedEnvelopeError {
  code: string;
  requestId: string | null;
  /** The request field the server blamed, exactly as sent on the wire — untrusted until sanitized. */
  param: string | null;
}

/**
 * Recognizes the `{error:{code, request_id, ...}}` envelope shape and pulls
 * out only `code`/`request_id` — never `message` or `type` (this module has
 * no use for either, and touching `message` here would be exactly the
 * interpolation this module exists to avoid). Returns `null` for anything
 * that isn't that shape: a string, `null`, an array, a plain object with no
 * `error` key (the uncaught-`\Throwable` `{"message":"Server Error"}` body),
 * or an `error` object whose `code` isn't a non-empty string. Never throws —
 * `body` is `unknown` and may be genuinely anything a JSON.parse (or a
 * JSON.parse failure represented as raw text) could hand back.
 */
function extractEnvelopeError(body: unknown): ExtractedEnvelopeError | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;

  const maybeError = (body as Record<string, unknown>).error;
  if (typeof maybeError !== 'object' || maybeError === null || Array.isArray(maybeError)) return null;

  const errorObj = maybeError as Record<string, unknown>;
  const code = typeof errorObj.code === 'string' && errorObj.code.length > 0 ? errorObj.code : null;
  if (code === null) return null;

  const requestId = typeof errorObj.request_id === 'string' && errorObj.request_id.length > 0
    ? errorObj.request_id
    : null;

  const param = typeof errorObj.param === 'string' && errorObj.param.length > 0 ? errorObj.param : null;

  return { code, requestId, param };
}

/** Sentinel `code` this module reports when the body wasn't the error envelope at all. */
/** Also used by client.ts when a 2xx body is empty/unparseable — same "no usable envelope" situation. */
export const NO_ENVELOPE_CODE = 'no_error_envelope';

export interface MappedApiError {
  /** The wire `error.code` (known or, sanitized, unrecognized), or `NO_ENVELOPE_CODE` when the body wasn't the envelope shape at all. */
  code: string;
  status: number;
  /** `true` when retrying this exact request is not expected to help — i.e. every status except 429 and 5xx. */
  terminal: boolean;
  /** The request id to hand back to a human for support, sanitized. `null` when none was available anywhere. */
  requestId: string | null;
  /**
   * The request field the server blamed (`error.param`), reduced to the same
   * safe token charset as an unrecognized `code`. `null` when the server named
   * none. Unlike `error.message` it is a field NAME from the API's own
   * validation rules, and after sanitizing it cannot carry prose.
   */
  param: string | null;
  /** Model-actionable text. Never contains upstream `error.message` or any other unsanitized wire content. */
  message: string;
}

/** The wire names a few fields differently from the tools; say both so the model can find the argument. */
const WIRE_FIELD_TOOL_NAMES: Record<string, string> = {
  title_text: 'title',
  end_date: 'due_date',
  end_time: 'due_time',
  user_ids: 'assignee_ids',
  card_id: 'column_id',
  invited_user_ids: 'invited_ids',
};

function withFieldSuffix(message: string, param: string | null): string {
  if (param === null) return message;
  const toolName = WIRE_FIELD_TOOL_NAMES[param.split('.')[0]];
  // `user_ids` keeps its own name everywhere but on tasks.
  const where = toolName === 'assignee_ids' ? ' of a task tool' : '';
  const alias = toolName !== undefined ? ` (the \`${toolName}\` argument${where})` : '';
  return `${message} The field the server rejected: \`${param}\`${alias}.`;
}

function withRetryAfterSuffix(message: string, status: number, retryAfterSeconds: number | null | undefined): string {
  if (status !== 429 || typeof retryAfterSeconds !== 'number' || !Number.isFinite(retryAfterSeconds)) return message;
  return `${message} The server asks to wait about ${Math.max(1, Math.ceil(retryAfterSeconds))} seconds first.`;
}

/**
 * Maps a Public API v1 HTTP response into text an LLM tool-caller can act
 * on. Pure — makes no network call, and never throws regardless of what
 * `body` turns out to be.
 *
 * `requestId`, when given, should be the response's `X-Request-Id` header —
 * it takes priority over any `request_id` found inside `body.error`, since
 * the header is set directly by `ErrorEnvelope::make()` on every envelope
 * response and, unlike the body, is also present on responses that bypass
 * `AttachRequestId`'s own header-write step (an exception-converted 401 —
 * see the file-level docblock). Falls back to `body.error.request_id`, then
 * to `null` when neither is available (the uncaught-`\Throwable` fallback
 * body has neither).
 */
export function mapApiError(
  status: number,
  body: unknown,
  requestId?: string | null,
  retryAfterSeconds?: number | null
): MappedApiError {
  const envelope = extractEnvelopeError(body);
  const suppliedRequestId = typeof requestId === 'string' && requestId.length > 0 ? requestId : null;
  const rawRequestId = suppliedRequestId ?? envelope?.requestId ?? null;
  const sanitizedRequestId = sanitizeUntrustedToken(rawRequestId);
  const terminal = !isTransientStatus(status);
  const param = sanitizeUntrustedToken(envelope?.param ?? null);

  if (envelope) {
    const known = ERROR_CODE_MESSAGES[envelope.code as KnownApiErrorCode] as string | undefined;

    if (known) {
      return {
        code: envelope.code,
        status,
        terminal,
        requestId: sanitizedRequestId,
        param,
        message: withRequestIdSuffix(
          withRetryAfterSuffix(withFieldSuffix(withReason(known, envelope.code, body), param), status, retryAfterSeconds),
          sanitizedRequestId
        ),
      };
    }

    const safeCode = sanitizeUntrustedToken(envelope.code) ?? 'unknown';
    const message =
      `The server returned an error with code \`${safeCode}\` (HTTP ${status}), which this tool has ` +
      'no specific guidance for. Treat this as a failure and do not assume it is safe to retry without ' +
      'understanding the cause first.';

    return {
      code: safeCode,
      status,
      terminal,
      requestId: sanitizedRequestId,
      param,
      message: withRequestIdSuffix(withFieldSuffix(message, param), sanitizedRequestId),
    };
  }

  const retryGuidance = terminal
    ? 'Given the HTTP status, retrying this exact request unchanged is unlikely to succeed.'
    : 'This looks transient; it is reasonable to wait and retry with backoff.';
  const message =
    `The server returned an error (HTTP ${status}) without the API's usual structured error body — ` +
    'most consistent with an unexpected server-side failure rather than a problem with the request ' +
    `itself. ${retryGuidance}`;

  return {
    code: NO_ENVELOPE_CODE,
    status,
    terminal,
    requestId: sanitizedRequestId,
    param: null,
    message: withRequestIdSuffix(message, sanitizedRequestId),
  };
}
