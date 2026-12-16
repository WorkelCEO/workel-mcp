/**
 * Notes: `GET /notes`, `GET /notes/{id}` (`read:notes`) and `POST /notes`,
 * `PATCH /notes/{id}` (`write:notes`).
 *
 * A note in Workel belongs to the person who wrote it: there is no shared
 * note. So these tools reach exactly the notes of the person who owns this
 * connection, and nobody else's. That is the one place this server reads
 * something the owner's teammates cannot see, which is why notes have
 * scopes of their own and the descriptions say whose notes these are.
 *
 * A note has no title of its own: `title` is its first line.
 */

import { z } from 'zod';
import type { WireCursorPage, WireItem, WireNote } from '../api/types';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import {
  READ_ANNOTATIONS,
  UNTRUSTED_CONTENT_NOTE,
  jsonToolResult,
  limitSchema,
  PAGINATION_NOTE,
  IDEMPOTENCY_NOTE,
} from './conventions';

/** The API's own limit on a note. */
const MAX_NOTE_CHARS = 20000;

/** One note read on its own may be long; a list row is cut much shorter. */
export const NOTE_TEXT_CAP = 20000;
export const NOTE_LIST_CAP = 500;

const OWN_NOTE = 'Notes are personal: these are the notes of the person who owns this connection, never a teammate\'s.';

const NOTE_NOT_FOUND_NOTE = 'A note that is someone else\'s, deleted, in another workspace or nonexistent returns not found.';

const LIST_DESCRIPTION =
  'List the notes of the person who owns this connection, newest first. Find by query, which ' +
  'matches words in the note; pass archived: true for the archive instead of the board. Each row ' +
  'has title (the note\'s first line), body (cut short in a list, with body_truncated: true; read ' +
  'the whole note with workel_get_note), pinned, archived and remind_at. ' +
  OWN_NOTE + ' ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Read one whole note of the person who owns this connection. ' +
  NOTE_NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const CREATE_DESCRIPTION =
  'Write a note for the person who owns this connection: plain text, on top of their notes board. ' +
  'Its first line serves as the title. pinned keeps it at the top. Only they see it; for something ' +
  'the team should read, create a doc or a task instead. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_DESCRIPTION =
  'Change one of the owner\'s notes. body REPLACES the whole note, so to add a line, read the note ' +
  'first and send the old text with the new line. pinned pins or unpins it; archived: true moves ' +
  'it to the archive and archived: false brings it back. A note cannot be deleted from here. ' +
  NOTE_NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

function shapeNote(note: WireNote, cap: number): Record<string, unknown> {
  return {
    ...note,
    title: truncateText(note.title, 200),
    body: truncateText(note.body, cap),
    body_truncated: note.body.length > cap,
  };
}

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

const bodySchema = z
  .string()
  .max(MAX_NOTE_CHARS)
  .refine((value) => value.trim().length > 0, 'must not be blank');

export const workelListNotes: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_notes',
    description: LIST_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      query: z.string().min(1).max(200).optional(),
      archived: z.boolean().optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List my notes' },
    scope: 'read:notes',
    handler: async (args) => {
      const { limit, cursor, query, archived } = args as { limit: number; cursor?: string; query?: string; archived?: boolean };
      const result = await client.get<WireCursorPage<WireNote>>('/notes', {
        limit,
        cursor,
        q: query,
        archived: archived === undefined ? undefined : String(archived),
      });
      return jsonToolResult(
        listEnvelope(result.data.data.map((note) => shapeNote(note, NOTE_LIST_CAP)), result.data.meta.next_cursor),
      );
    },
  });

export const workelGetNote: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_note',
    description: GET_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    annotations: { ...READ_ANNOTATIONS, title: 'Read my note' },
    scope: 'read:notes',
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireNote>>(`/notes/${encodeURIComponent(id)}`);
      return jsonToolResult(shapeNote(result.data.data, NOTE_TEXT_CAP));
    },
  });

export const workelCreateNote: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_note',
    description: CREATE_DESCRIPTION,
    inputSchema: {
      body: bodySchema,
      pinned: z.boolean().optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Write a note',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:notes',
    handler: async (args) => {
      const { body, pinned, idempotency_key } = args as { body: string; pinned?: boolean; idempotency_key?: string };
      const wireBody: Record<string, unknown> = { body };
      if (pinned !== undefined) wireBody.pinned = pinned;

      const result = await client.post<WireItem<WireNote>>('/notes', wireBody, { idempotencyKey: idempotency_key });
      return jsonToolResult({ ...shapeNote(result.data.data, NOTE_TEXT_CAP), replayed: result.replayed ?? false });
    },
  });

export const workelUpdateNote: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_note',
    description: UPDATE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      body: bodySchema.optional(),
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
    },
    annotations: {
      title: 'Change a note',
      readOnlyHint: false,
      // body replaces what was written.
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'write:notes',
    handler: async (args) => {
      const { id, body, pinned, archived } = args as { id: string; body?: string; pinned?: boolean; archived?: boolean };
      const wireBody: Record<string, unknown> = {};
      if (body !== undefined) wireBody.body = body;
      if (pinned !== undefined) wireBody.pinned = pinned;
      if (archived !== undefined) wireBody.archived = archived;
      if (Object.keys(wireBody).length === 0) {
        return rejection('Nothing to change: send body, pinned or archived.');
      }
      const result = await client.patch<WireItem<WireNote>>(`/notes/${encodeURIComponent(id)}`, wireBody);
      return jsonToolResult(shapeNote(result.data.data, NOTE_TEXT_CAP));
    },
  });
