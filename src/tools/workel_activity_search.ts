/**
 * `workel_list_activity` — `GET /activity` (`read:activity`), and
 * `workel_search` — `GET /search` (no scope of its own).
 *
 * ACTIVITY is the workspace's feed: what happened to tasks, their comments
 * and projects, newest first. It is what "what did I miss" and "what did the
 * team do this week" are answered from. It does not cover docs, files,
 * events or chat (the API leaves them out), and the description says so, so
 * a quiet feed is not read as a quiet workspace.
 *
 * SEARCH looks in projects, tasks, docs and files, each only when the key
 * holds that kind's read scope. The API reports the kinds it could not
 * search; this tool passes that through as `not_searched`, because "no
 * match" and "not allowed to look" must not read the same to a model. The
 * tool is offered when the key holds at least one of the four scopes
 * (`anyScope`), since with none the API refuses it.
 */

import { z } from 'zod';
import type { WireActivity, WireCursorPage, WireSearchResponse } from '../api/types';
import { listEnvelope, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import {
  READ_ANNOTATIONS,
  UNTRUSTED_CONTENT_NOTE,
  jsonToolResult,
  limitSchema,
  PAGINATION_NOTE,
  isoDateOrDateTimeSchema,
} from './conventions';

export const SEARCH_KINDS = ['project', 'task', 'doc', 'file'] as const;

export const SEARCH_SCOPES = ['read:projects', 'read:tasks', 'read:docs', 'read:files'];

const ACTIVITY_DESCRIPTION =
  'The workspace\'s activity feed, NEWEST FIRST: who did what and when, for tasks, task ' +
  'comments and projects (created, moved, completed, assigned, commented, renamed). Each row ' +
  'has action (a sentence for a person, not a code), actor (id and name), subject (type task, ' +
  'comment or project, and its id) and occurred_at. Narrow by project_id, by actor_id (a member ' +
  'id, or "me" for the person this connection acts as) and with since (at or after) and until ' +
  '(before); each is a date (midnight UTC) or a date-time. For "what did I miss", pass since and ' +
  'page until next_cursor is null. It does not cover docs, files, calendar events or chat, and ' +
  'the plan may limit how far back it goes. For one task\'s own history use ' +
  'workel_list_task_activity. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const SEARCH_DESCRIPTION =
  'Search the workspace by words: projects and tasks by title, docs by title or body, files by ' +
  'name or the words inside. Use this FIRST when the person names something and you do not ' +
  'have its id. Each result has type (project, task, doc or file), id, title, project_id and ' +
  'url (null for a file: workel_get_file has its download link); open one with the matching ' +
  'tool (workel_get_task, workel_get_doc, workel_get_file, workel_get_project). types narrows ' +
  'the kinds; limit is per kind (default 10, at most 25), most recently updated first. ' +
  'not_searched lists kinds this connection may not read: for those, "no result" means "could ' +
  'not look", so say that rather than "nothing found". Chat messages, comments and calendar ' +
  'events are not searched. ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelListActivity: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_activity',
    description: ACTIVITY_DESCRIPTION,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      project_id: z.string().optional(),
      actor_id: z.string().min(1).optional(),
      since: isoDateOrDateTimeSchema.optional(),
      until: isoDateOrDateTimeSchema.optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List workspace activity' },
    scope: 'read:activity',
    handler: async (args) => {
      const { limit, cursor, project_id, actor_id, since, until } = args as {
        limit: number;
        cursor?: string;
        project_id?: string;
        actor_id?: string;
        since?: string;
        until?: string;
      };
      const result = await client.get<WireCursorPage<WireActivity>>('/activity', {
        limit,
        cursor,
        project_id,
        actor_id,
        since,
        until,
      });
      const items = result.data.data.map((row) => ({
        ...row,
        action: row.action === null ? null : truncateText(row.action),
      }));
      return jsonToolResult(listEnvelope(items, result.data.meta.next_cursor));
    },
  });

export const workelSearch: ToolFactory = (client) =>
  defineTool({
    name: 'workel_search',
    description: SEARCH_DESCRIPTION,
    inputSchema: {
      query: z.string().min(2).max(200),
      types: z.array(z.enum(SEARCH_KINDS)).min(1).max(SEARCH_KINDS.length).optional(),
      limit: z.number().int().min(1).max(25).default(10),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Search workspace' },
    anyScope: SEARCH_SCOPES,
    handler: async (args) => {
      const { query, types, limit } = args as { query: string; types?: string[]; limit: number };
      const result = await client.get<WireSearchResponse>('/search', {
        q: query,
        types: types === undefined ? undefined : [...new Set(types)],
        limit,
      });
      return jsonToolResult({
        results: result.data.data,
        searched: result.data.meta.searched,
        not_searched: result.data.meta.not_searched,
      });
    },
  });
