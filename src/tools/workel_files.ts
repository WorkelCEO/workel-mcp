/**
 * Project files: `GET /files`, `GET /files/{id}`, `GET /files/{id}/text`
 * (`read:files`) and `POST /files` (`write:files`).
 *
 * The API returns files shared in a visible project. Private files, files
 * at the workspace's root and files sent in chat are never returned.
 *
 * `workel_get_file` makes two requests on purpose: the file's details (with
 * its download url) and its words. A model asked "what does the contract
 * say" wants both, and one tool that answers the question beats two it has
 * to learn to chain. `include_text: false` skips the second request.
 *
 * Reading never looks at a picture (the API does not spend the workspace's
 * AI credits on an API read), so `readable: false` is a normal answer for
 * an image, a video or an archive, and the description says so.
 *
 * Uploading takes the file's CONTENT, like `workel_upload_task_attachment`
 * and for the same reason: an MCP server may not share a filesystem with
 * whoever is calling it.
 */

import { z } from 'zod';
import type { WireCursorPage, WireFile, WireFileText, WireItem } from '../api/types';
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

/** As much of a file's text as one answer carries. */
export const FILE_TEXT_CAP = 40000;

const MAX_CONTENT_CHARS = 1_000_000;

const FILES_NOTE =
  'Only files shared in a project: private files and files sent in chat are never available here.';

const LIST_DESCRIPTION =
  'List files in the workspace\'s projects: name, type (MIME), size in bytes, project_id, ' +
  'folder_id, who uploaded it and url, which downloads it. Narrow by project_id or folder_id, ' +
  'or find by query, which matches the file\'s name OR words inside it. To read what a file ' +
  'says, use workel_get_file. ' +
  FILES_NOTE + ' ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Get one file: its details, its download url, and text, the words inside it (a PDF, Word, ' +
  'Excel, PowerPoint, CSV or text file). readable: false with text: null means its words ' +
  'cannot be read here: a picture, a video, an archive, or a scan with no text layer. Say so ' +
  'and give the url instead of guessing what it contains. A long file is cut, with ' +
  'text_truncated: true. Pass include_text: false for the details alone. ' +
  NOT_FOUND_NOTE + ' ' +
  FILES_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPLOAD_DESCRIPTION =
  'Add a file to a project\'s files by passing its CONTENT in this call (markdown, CSV, JSON, ' +
  'text, code); there is no path argument, so it cannot read a file from disk. For a small ' +
  'binary (image, PDF) set encoding to base64; use the Workel app for anything large. ' +
  'filename names the file and its extension decides how it is shown (e.g. report.md). It ' +
  'lands in the project\'s root folder unless folder_id names one of that project\'s folders, ' +
  'and everyone on the project can see it. Uploads count against workspace storage, and types ' +
  'that can run as a page or script (.html, .svg, .js, .php and similar) are refused. To ' +
  'attach a file to one task instead, use workel_upload_task_attachment. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

function decodeContent(content: string, encoding: 'utf8' | 'base64'): Uint8Array {
  if (encoding === 'utf8') {
    return new Uint8Array(Buffer.from(content, 'utf8'));
  }

  const normalized = content.replace(/\s+/g, '');
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.toString('base64').replace(/=+$/, '') !== normalized.replace(/=+$/, '')) {
    throw new Error('content is not valid base64. Pass encoding "utf8" for text, or a correctly base64-encoded string.');
  }

  return new Uint8Array(decoded);
}

export const workelListFiles: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_files',
    description: LIST_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      project_id: z.string().optional(),
      folder_id: z.string().optional(),
      query: z.string().min(1).max(200).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List files' },
    scope: 'read:files',
    handler: async (args) => {
      const { limit, cursor, project_id, folder_id, query } = args as {
        limit: number;
        cursor?: string;
        project_id?: string;
        folder_id?: string;
        query?: string;
      };
      const result = await client.get<WireCursorPage<WireFile>>('/files', { limit, cursor, project_id, folder_id, q: query });
      return jsonToolResult(listEnvelope(result.data.data, result.data.meta.next_cursor));
    },
  });

export const workelGetFile: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_file',
    description: GET_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      include_text: z.boolean().default(true),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Get file' },
    scope: 'read:files',
    handler: async (args) => {
      const { id, include_text } = args as { id: string; include_text: boolean };
      const path = `/files/${encodeURIComponent(id)}`;

      const file = (await client.get<WireItem<WireFile>>(path)).data.data;
      if (!include_text) {
        return jsonToolResult(file);
      }

      const read = (await client.get<WireItem<WireFileText>>(`${path}/text`)).data.data;
      const text = read.text;

      return jsonToolResult({
        ...file,
        readable: read.readable,
        text: text === null ? null : truncateText(text, FILE_TEXT_CAP),
        // The API cuts at its own limit too; either cut means there is more.
        text_truncated: read.truncated || (text !== null && text.length > FILE_TEXT_CAP),
      });
    },
  });

export const workelUploadFile: ToolFactory = (client) =>
  defineTool({
    name: 'workel_upload_file',
    description: UPLOAD_DESCRIPTION,
    inputSchema: {
      project_id: z.string().min(1),
      filename: z.string().min(1).max(255),
      content: z.string().min(1).max(MAX_CONTENT_CHARS),
      encoding: z.enum(['utf8', 'base64']).optional(),
      content_type: z.string().min(1).max(255).optional(),
      folder_id: z.string().min(1).optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Upload file to project',
      readOnlyHint: false,
      destructiveHint: false,
      // Two calls without an idempotency_key store two copies.
      idempotentHint: false,
      openWorldHint: false,
    },
    scope: 'write:files',
    handler: async (args) => {
      const input = args as {
        project_id: string;
        filename: string;
        content: string;
        encoding?: 'utf8' | 'base64';
        content_type?: string;
        folder_id?: string;
        idempotency_key?: string;
      };
      const bytes = decodeContent(input.content, input.encoding ?? 'utf8');

      const fields: Record<string, string> = { project_id: input.project_id };
      if (input.folder_id !== undefined) fields.folder_id = input.folder_id;

      const result = await client.postFile<WireItem<WireFile>>(
        '/files',
        { fileName: input.filename, bytes, contentType: input.content_type, fields },
        { idempotencyKey: input.idempotency_key }
      );

      return jsonToolResult({ ...result.data.data, replayed: result.replayed ?? false });
    },
  });
