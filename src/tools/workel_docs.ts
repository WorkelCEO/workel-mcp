/**
 * Docs: `GET /docs`, `GET /docs/{id}` (`read:docs`) and `POST /docs`
 * (`write:docs`).
 *
 * The API returns docs shared with the team, on a visible project or on the
 * workspace itself. A private doc is never returned, whoever made the key.
 * A list carries no bodies; one doc comes with its words as `text`, close
 * to Markdown.
 *
 * There is deliberately no update tool: the API has no such endpoint. A
 * doc's body belongs to the live editor once people have it open, and an
 * edit from outside would overwrite, or be overwritten by, whoever is
 * typing. The create description says so, so a model writes a NEW doc
 * rather than promising to change one.
 */

import { z } from 'zod';
import type { WireCursorPage, WireDoc, WireItem } from '../api/types';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import {
  READ_ANNOTATIONS,
  UNTRUSTED_CONTENT_NOTE,
  jsonToolResult,
  limitSchema,
  PAGINATION_NOTE,
  NOT_FOUND_NOTE,
  IDEMPOTENCY_NOTE,
} from './conventions';

/** A doc is the one place a long read is the point; still bounded, and said so. */
export const DOC_TEXT_CAP = 40000;

/** The API's own limit on a new doc's Markdown. */
const MAX_DOC_CHARS = 100000;

const LIST_DESCRIPTION =
  'List docs (the workspace\'s written pages: plans, notes, reports) shared with the team. ' +
  'Narrow by project_id, or find by query, which matches words in the title OR in the body. ' +
  'Each row has name, project_id (null for a workspace doc) and url, its page in Workel; bodies ' +
  'are not included, so read one with workel_get_doc. Private docs are never listed. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Read one doc: its name, url and text, the body in a form close to Markdown. A very long ' +
  'body is cut, with a marker at the end and text_truncated: true. ' +
  NOT_FOUND_NOTE + ' A private doc is not found either. ' +
  UNTRUSTED_CONTENT_NOTE;

const CREATE_DESCRIPTION =
  'Create a doc shared with the team. name is its title; text is the body as Markdown ' +
  '(headings, lists, bold, italic, links, quotes, code; raw HTML is dropped). Give project_id ' +
  'to put it in a project, or omit it for a workspace doc. Returns the doc with its url. A ' +
  'doc cannot be changed with these tools afterwards: write the whole body now, and to revise ' +
  'one, create a new doc and say so. It counts toward the plan\'s doc limit. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

function shapeDoc(doc: WireDoc): Record<string, unknown> {
  const { text, ...rest } = doc;
  if (text === undefined) {
    return { ...rest, description: rest.description === null ? null : truncateText(rest.description) };
  }
  return {
    ...rest,
    description: rest.description === null ? null : truncateText(rest.description),
    text: truncateText(text, DOC_TEXT_CAP),
    text_truncated: text.length > DOC_TEXT_CAP,
  };
}

export const workelListDocs: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_docs',
    description: LIST_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      project_id: z.string().optional(),
      query: z.string().min(1).max(200).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List docs' },
    scope: 'read:docs',
    handler: async (args) => {
      const { limit, cursor, project_id, query } = args as { limit: number; cursor?: string; project_id?: string; query?: string };
      const result = await client.get<WireCursorPage<WireDoc>>('/docs', { limit, cursor, project_id, q: query });
      return jsonToolResult(listEnvelope(result.data.data.map(shapeDoc), result.data.meta.next_cursor));
    },
  });

export const workelGetDoc: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_doc',
    description: GET_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    annotations: { ...READ_ANNOTATIONS, title: 'Read doc' },
    scope: 'read:docs',
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireDoc>>(`/docs/${encodeURIComponent(id)}`);
      return jsonToolResult(shapeDoc(result.data.data));
    },
  });

export const workelCreateDoc: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_doc',
    description: CREATE_DESCRIPTION,
    inputSchema: {
      name: z.string().min(1).max(255),
      text: z.string().max(MAX_DOC_CHARS).optional(),
      project_id: z.string().min(1).optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Create doc',
      readOnlyHint: false,
      destructiveHint: false,
      // Two calls without an idempotency_key make two docs.
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:docs',
    handler: async (args) => {
      const { name, text, project_id, idempotency_key } = args as {
        name: string;
        text?: string;
        project_id?: string;
        idempotency_key?: string;
      };
      const body: Record<string, unknown> = { name };
      if (text !== undefined) body.text = text;
      if (project_id !== undefined) body.project_id = project_id;

      const result = await client.post<WireItem<WireDoc>>('/docs', body, { idempotencyKey: idempotency_key });
      return jsonToolResult({ ...shapeDoc(result.data.data), replayed: result.replayed ?? false });
    },
  });
