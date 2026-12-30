/**
 * The page behind every Workel card: one self-contained HTML document that a
 * client supporting MCP Apps (Claude, ChatGPT) shows in a sandboxed frame
 * under a `workel_show_*` or `workel_review_*` call. This file joins its parts:
 * `style.ts`, `icons.ts` and the script in `script/`.
 *
 * It draws what the tool returned (`structuredContent`, built in
 * `../tools/show*.ts` and `../tools/review*.ts`) and talks to the client only through the MCP Apps bridge:
 * JSON-RPC over postMessage, spec 2026-01-26. It makes no network request and
 * loads nothing, so it declares no CSP origins and the client's default policy
 * (no outside connections at all) stays in force. A button asks the client to
 * call one of this server's own tools, with the same scopes and the same
 * approval prompt as when the model calls it: the card adds no authority.
 *
 * Titles, names, answers and messages are typed by people. They reach the page only as
 * text nodes, never as markup, and a link is followed only when it is https.
 *
 * Kept as strings rather than an .html file because the hosted server runs on
 * Workers, which has no filesystem, and a build step for one page is not worth
 * having. `String.raw`, so a backslash means what it says; the script must
 * contain no backtick and no dollar-brace.
 */

import { createHash } from 'node:crypto';
import { ICONS } from './icons';
import { CORE, START } from './script/core';
import { DRAFT_VIEWS } from './script/drafts';
import { MORE_VIEWS } from './script/more';
import { TASK_VIEWS } from './script/tasks';
import { WORK_VIEWS } from './script/work';
import { STYLE } from './style';

const SCRIPT =
  '(function () {\n  var ICONS = ' + JSON.stringify(ICONS) + ';\n' +
  CORE + TASK_VIEWS + DRAFT_VIEWS + WORK_VIEWS + MORE_VIEWS + START + '}());\n';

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
  '<main id="card" aria-live="polite"><div class="rim"><div class="sheet"><div class="body">' +
  '<div class="bone" style="width:40%"></div><div class="bone"></div><div class="bone"></div>' +
  '<div class="bone" style="width:70%"></div></div></div></div></main>' +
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

/** The card draws its own frame, so the client is asked not to put a second one around it. */
export const CARD_RESOURCE_META = { ui: { prefersBorder: false } };
