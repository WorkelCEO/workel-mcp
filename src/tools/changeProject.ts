/**
 * `workel_update_project`, `workel_update_project_column` and
 * `workel_delete_project_column`: the writes under `write:project_changes`.
 *
 * wire authority (Laravel, `Api/PublicApi/V1/ProjectsController`):
 * - `PATCH /projects/{id}`: `name`, `description`, `archived`. The one route
 *   that finds an archived project by id, so what it archives it can bring back.
 * - `PATCH /projects/{id}/cards/{cardId}`: `name`, `position` (from 1).
 * - `DELETE /projects/{id}/cards/{cardId}`: 204. Refused while the column
 *   holds tasks (`column_not_empty`) and at two columns (`last_columns`).
 *
 * `write:projects` was granted for creating, so it covers none of this. There
 * is no route that deletes a project.
 */

import { z } from 'zod';
import type { WireItem, WireProject, WireProjectColumn } from '../api/types';
import { mapProjectColumnFromWire, mapProjectFromWire } from '../api/mapping';
import { truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { NOT_FOUND_NOTE, UNTRUSTED_CONTENT_NOTE, jsonToolResult, rejection } from './conventions';

const SCOPE = 'write:project_changes';

/** It changes what the whole team sees, so apps are told to ask first. */
const CHANGE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const UPDATE_PROJECT_DESCRIPTION =
  'Rename a project, change its description, archive it or bring it back. Only the fields given ' +
  'change; description null clears it. Archiving hides the project and all its tasks from everyone\'s ' +
  'lists and from these tools until it is brought back with archived: false, so say so and get a clear ' +
  'yes first. Find archived projects with workel_list_projects archived: true. A project cannot be ' +
  'deleted from here. ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_COLUMN_DESCRIPTION =
  'Rename a project board column, or move it: position is its place counted from 1, and a place past ' +
  'the end is the end. Its tasks stay in it. Get column ids from workel_list_project_columns. ' +
  NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const DELETE_COLUMN_DESCRIPTION =
  'Remove an empty column from a project board. This cannot be undone, so name the column and get a ' +
  'clear yes first. Refused while tasks are in it (move them with workel_update_task) and when the ' +
  'project has only two columns. ' +
  NOT_FOUND_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const columnPath = (projectId: string, columnId: string) =>
  `/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(columnId)}`;

export const workelUpdateProject: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_project',
    description: UPDATE_PROJECT_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      name: z.string().trim().min(1).max(255).optional(),
      description: z.string().max(500).nullable().optional(),
      archived: z.boolean().optional(),
    },
    annotations: { ...CHANGE_ANNOTATIONS, title: 'Change project' },
    scope: SCOPE,
    handler: async (args) => {
      const { id, ...changes } = args as { id: string; name?: string; description?: string | null; archived?: boolean };
      if (Object.values(changes).every((value) => value === undefined)) {
        return rejection('Nothing to change. Give at least one of name, description or archived.');
      }
      const result = await client.patch<WireItem<WireProject>>(`/projects/${encodeURIComponent(id)}`, changes);
      const project = mapProjectFromWire(result.data.data);
      return jsonToolResult({
        ...project,
        description: project.description === null ? null : truncateText(project.description),
      });
    },
  });

export const workelUpdateProjectColumn: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_project_column',
    description: UPDATE_COLUMN_DESCRIPTION,
    inputSchema: {
      project_id: z.string().min(1),
      column_id: z.string().min(1),
      name: z.string().trim().min(1).max(255).optional(),
      position: z.number().int().min(1).optional(),
    },
    annotations: { ...CHANGE_ANNOTATIONS, title: 'Change project column' },
    scope: SCOPE,
    handler: async (args) => {
      const { project_id, column_id, ...changes } = args as {
        project_id: string;
        column_id: string;
        name?: string;
        position?: number;
      };
      if (Object.values(changes).every((value) => value === undefined)) {
        return rejection('Nothing to change. Give at least one of name or position.');
      }
      const result = await client.patch<WireItem<WireProjectColumn>>(columnPath(project_id, column_id), changes);
      return jsonToolResult({ ...mapProjectColumnFromWire(result.data.data), project_id });
    },
  });

export const workelDeleteProjectColumn: ToolFactory = (client) =>
  defineTool({
    name: 'workel_delete_project_column',
    description: DELETE_COLUMN_DESCRIPTION,
    inputSchema: { project_id: z.string().min(1), column_id: z.string().min(1) },
    annotations: { ...CHANGE_ANNOTATIONS, title: 'Remove project column' },
    scope: SCOPE,
    handler: async (args) => {
      const { project_id, column_id } = args as { project_id: string; column_id: string };
      await client.delete(columnPath(project_id, column_id));
      return jsonToolResult({ deleted: true, id: column_id, project_id });
    },
  });
