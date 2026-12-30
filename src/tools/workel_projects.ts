/**
 * `workel_list_projects` / `workel_get_project` — `GET /projects` and
 * `GET /projects/{id}` (`read:projects` scope).
 *
 * Both tools operate on the bound workspace only — there is no workspace
 * argument to either tool, because the server derives the workspace from
 * the API key itself and ignores anything a caller could send (D3); this
 * client has no notion of "which workspace" to ask for.
 *
 * A project reachable through this endpoint is never an inbox project or a
 * private one, and never an archived one unless the list asks for those —
 * `ProjectsController::visibleProjects` filters them out server-side; a project outside that set simply
 * cannot be listed or fetched by id (a foreign/private/archived/nonexistent
 * id all collapse to the same `not_found` — see `errors.ts`'s
 * `not_found` message for why that's by design, not a bug).
 */

import { z } from 'zod';
import type { WireCursorPage, WireItem, WireProject } from '../api/types';
import { mapProjectFromWire } from '../api/mapping';
import { MAX_LIST_ITEMS, listEnvelope, omitLongText, truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema, PAGINATION_NOTE, NOT_FOUND_NOTE } from './conventions';

const SCOPE = 'read:projects';

const LIST_DESCRIPTION =
  'List the projects this connection can reach: private projects and the person\'s own Inbox only where they allowed it (private: true, inbox: true), and ' +
  'archived ones only with archived: true, which lists those instead. Results are NOT in creation order (ids are random), so a new project can be on any ' +
  'page: while next_cursor is not null, keep paging before concluding a project is missing. ' +
  'description is left out here; workel_get_project returns it. ' +
  PAGINATION_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const GET_DESCRIPTION =
  'Fetch one project by id, with its description (truncated when very long). ' +
  NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelListProjects: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_projects',
    description: LIST_DESCRIPTION,
    inputSchema: {
      // A full page by default: workspaces rarely have more projects than one
      // page holds, and a model that reads only the first page of 25 reported
      // projects as "missing" when they sorted onto page two.
      limit: limitSchema.removeDefault().default(MAX_LIST_ITEMS),
      cursor: z.string().optional(),
      archived: z.boolean().optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List projects' },
    scope: SCOPE,
    handler: async (args) => {
      const { limit, cursor, archived } = args as { limit: number; cursor?: string; archived?: boolean };
      const result = await client.get<WireCursorPage<WireProject>>('/projects', { limit, cursor, archived });
      const items = result.data.data.map((project) =>
        omitLongText(mapProjectFromWire(project) as unknown as Record<string, unknown>)
      );
      return jsonToolResult(listEnvelope(items, result.data.meta.next_cursor));
    },
  });

export const workelGetProject: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_project',
    description: GET_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Get project' },
    scope: SCOPE,
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.get<WireItem<WireProject>>(`/projects/${encodeURIComponent(id)}`);
      const project = mapProjectFromWire(result.data.data);
      return jsonToolResult({
        ...project,
        description: project.description === null ? null : truncateText(project.description),
      });
    },
  });
