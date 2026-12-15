/**
 * `workel_create_project` and `workel_add_project_column` — the two writes
 * under `write:projects`.
 *
 * wire authority (Laravel, `Api/PublicApi/V1/ProjectsController`):
 * - `POST /projects` (`StorePublicProjectRequest`): `name` (required, unique
 *   among the workspace's live projects) and `description` (optional, at most
 *   500 characters). The project is always public and starts as one made in
 *   the app does: To Do / In Progress / Completed columns, a root folder and a
 *   chat. Refused with 403 `forbidden` when the connection's owner may not
 *   create projects, `project_limit_reached` at the plan's cap, and
 *   `subscription_required` on a lapsed trial.
 * - `POST /projects/{id}/cards` (`StorePublicCardRequest`): `name` only. The
 *   column goes last and open. 404 for a project this key cannot see.
 *
 * Neither endpoint deletes, renames or reorders anything: there is no such
 * route on the Public API, so there is no such tool.
 */

import { z } from 'zod';
import type { WireItem, WireProject, WireProjectColumn } from '../api/types';
import { mapProjectColumnFromWire, mapProjectFromWire } from '../api/mapping';
import { truncateText } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import { IDEMPOTENCY_NOTE, NOT_FOUND_NOTE, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';

const SCOPE = 'write:projects';

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const CREATE_PROJECT_DESCRIPTION =
  'Create a project in the workspace. name must not match an existing project. description is ' +
  'optional (at most 500 characters). The project is public to the workspace and starts with To Do, ' +
  'In Progress and Completed columns: call workel_list_project_columns for their ids, or ' +
  'workel_add_project_column for more. Refused when the connection owner may not create projects or ' +
  "the plan's project limit is reached. There is no tool to rename, archive or delete a project. " +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const ADD_COLUMN_DESCRIPTION =
  'Add a column (a kanban list) to the end of a project board. Returns its id, usable as column_id ' +
  'when creating or moving a task. The new column is open (not the done column). Names need not be ' +
  'unique, so check workel_list_project_columns first to avoid a duplicate. There is no tool to ' +
  'rename, reorder or delete a column. ' +
  NOT_FOUND_NOTE + ' ' + IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelCreateProject: ToolFactory = (client) =>
  defineTool({
    name: 'workel_create_project',
    description: CREATE_PROJECT_DESCRIPTION,
    inputSchema: {
      name: z.string().trim().min(1).max(255),
      description: z.string().max(500).optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: { ...WRITE_ANNOTATIONS, title: 'Create project' },
    scope: SCOPE,
    handler: async (args) => {
      const input = args as { name: string; description?: string; idempotency_key?: string };

      const wireBody: { name: string; description?: string } = { name: input.name };
      if (input.description !== undefined) wireBody.description = input.description;

      const result = await client.post<WireItem<WireProject>>('/projects', wireBody, {
        idempotencyKey: input.idempotency_key,
      });
      const project = mapProjectFromWire(result.data.data);

      return jsonToolResult({
        ...project,
        description: project.description === null ? null : truncateText(project.description),
        replayed: result.replayed ?? false,
      });
    },
  });

export const workelAddProjectColumn: ToolFactory = (client) =>
  defineTool({
    name: 'workel_add_project_column',
    description: ADD_COLUMN_DESCRIPTION,
    inputSchema: {
      project_id: z.string().min(1),
      name: z.string().trim().min(1).max(255),
      idempotency_key: z.string().optional(),
    },
    annotations: { ...WRITE_ANNOTATIONS, title: 'Add project column' },
    scope: SCOPE,
    handler: async (args) => {
      const input = args as { project_id: string; name: string; idempotency_key?: string };

      const result = await client.post<WireItem<WireProjectColumn>>(
        `/projects/${encodeURIComponent(input.project_id)}/cards`,
        { name: input.name },
        { idempotencyKey: input.idempotency_key }
      );

      return jsonToolResult({
        ...mapProjectColumnFromWire(result.data.data),
        project_id: input.project_id,
        replayed: result.replayed ?? false,
      });
    },
  });
