/**
 * Docs: `GET /docs`, `GET /docs/{id}` (`read:docs`), `POST /docs`
 * (`write:docs`) and `PATCH /docs/{id}` (`write:doc_edits`).
 *
 * The API returns docs shared with the team, on a visible project or on the
 * workspace itself. A private doc is never returned, whoever made the key.
 * A list carries no bodies; one doc comes with its words as `text`, close
 * to Markdown.
 *
 * An edit names the words it changes; there is no "replace the whole body".
 * The API makes it in the live document, beside whoever is typing, and `text`
 * leaves out images, comments and formatting, so writing it back whole would
 * delete them. Editing has a scope of its own: a connection approved for
 * creating docs does not hold it until it is approved again.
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
const MAX_EDITS = 50;
const MAX_EDIT_CHARS = 20000;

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
  'to put it in a project, or omit it for a workspace doc. Returns the doc with its url. It ' +
  'counts toward the plan\'s doc limit. To change a doc that exists, use workel_update_doc if it is ' +
  'offered, rather than creating a second one. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_DESCRIPTION =
  'Change a doc that exists: its words, what it holds, or its name. Read it with workel_get_doc ' +
  'first. edits changes words: find is copied exactly as the text reads now, WITHOUT Markdown marks ' +
  '(no #, -, ** or link brackets), from inside ONE paragraph, heading, list item or table cell, and ' +
  'must be there exactly once, so quote enough of the words around it; replace is plain text on one ' +
  'line. An empty replace removes the words, and the whole paragraph or list item when find is all of ' +
  'it. add is Markdown for new paragraphs, lists or sections; it goes at the end of the doc, or after ' +
  'the block that says add_after (for a heading, at the end of its section). To rewrite a section, ' +
  'edit or remove its paragraphs and add new ones. Edits are made in order, then add, and all of them ' +
  'or none. Images, comments and formatting elsewhere stay, and people with the doc open see the ' +
  'change at once. Everyone who can open the doc sees it, so unless the person asked for exactly this ' +
  'change, show it and get a yes first. The previous version stays in the doc\'s version history in ' +
  'Workel. After an error that says the result is not known, read the doc before trying again. Only ' +
  'docs the person could edit in the app. Returns the doc with its new text. ' +
  NOT_FOUND_NOTE + ' ' +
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

export const workelUpdateDoc: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_doc',
    description: UPDATE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      name: z.string().min(1).max(255).optional(),
      edits: z
        .array(z.object({ find: z.string().min(1).max(MAX_EDIT_CHARS), replace: z.string().max(MAX_EDIT_CHARS) }))
        .max(MAX_EDITS)
        .optional(),
      add: z.string().max(MAX_DOC_CHARS).optional(),
      add_after: z.string().max(2000).optional(),
    },
    annotations: {
      title: 'Edit doc',
      readOnlyHint: false,
      // It can remove words other people wrote.
      destructiveHint: true,
      // The same add twice is there twice.
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:doc_edits',
    handler: async (args) => {
      const { id, name, edits, add, add_after } = args as {
        id: string;
        name?: string;
        edits?: { find: string; replace: string }[];
        add?: string;
        add_after?: string;
      };
      const body: Record<string, unknown> = {};
      if (name !== undefined) body.name = name;
      if (edits !== undefined && edits.length > 0) body.edits = edits;
      if (add !== undefined && add.trim() !== '') {
        body.add = add;
        if (add_after !== undefined && add_after.trim() !== '') body.add_after = add_after;
      }
      if (Object.keys(body).length === 0) {
        return { content: [{ type: 'text', text: 'Nothing to change: send name, edits or add.' }], isError: true };
      }

      const result = await client.patch<WireItem<WireDoc>>(`/docs/${encodeURIComponent(id)}`, body);
      return jsonToolResult(shapeDoc(result.data.data));
    },
  });
