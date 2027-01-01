/**
 * Undo (`write:undo`): what this connection changed on tasks in the last seven
 * days (`GET /changes`), and putting it back (`POST /changes/undo`).
 *
 * The API keeps the list per connection, so it never holds what another app,
 * or a person in Workel, did. It decides field by field: where somebody changed
 * a thing again since, their change is kept and the answer says so.
 */

import { z } from 'zod';
import type { WireAppChange, WireCursorPage, WireUndoResult } from '../api/types';
import { CARD_URI } from '../cards/page';
import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';
import { CARD_NOTE, NOTHING_ELSE } from './show';

const SCOPE = 'write:undo';

export const workelShowChanges: ToolFactory = (client) =>
  defineTool({
    name: 'workel_show_changes',
    description:
      'Show the person what this connection changed on tasks, to put any of it back from the card: tasks it created and ' +
      'every field it changed, from what to what. Use it when they say something you did is wrong ("undo that", "put ' +
      'those back"). By default only the last request\'s changes; set latest to false for everything from the last ' +
      'seven days. Only tasks are covered: not docs, chat messages, events or sheets. After calling it, stop and let ' +
      'them press Undo. ' +
      CARD_NOTE + UNTRUSTED_CONTENT_NOTE,
    inputSchema: { latest: z.boolean().default(true) },
    annotations: { ...READ_ANNOTATIONS, title: 'Show what was changed' },
    scope: SCOPE,
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { latest } = args as { latest: boolean };
      const result = await client.get<WireCursorPage<WireAppChange>>('/changes', latest ? { latest: true } : {});
      return jsonToolResult({
        card: 'changes',
        can_undo: context.can('workel_undo_changes'),
        ...(context.workspace !== undefined ? { workspace: context.workspace } : {}),
        latest,
        changes: result.data.data,
      });
    },
  });

export const workelUndoChanges: ToolFactory = (client) =>
  defineTool({
    name: 'workel_undo_changes',
    description:
      'Put back changes this connection made to tasks, by the ids from workel_show_changes. A task it created goes to ' +
      'the Trash, unless somebody worked on it since; a changed field returns to what it was, unless somebody changed ' +
      'it again. Each result says whether it was undone, and note says what was kept and why: pass that on. Prefer ' +
      'the card, where the person presses Undo; call this yourself only when they said yes to these changes. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: { ids: z.array(z.number().int().min(1)).min(1).max(100) },
    annotations: {
      title: 'Undo changes',
      readOnlyHint: false,
      destructiveHint: true,
      // What was put back already is left alone the second time.
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: SCOPE,
    handler: async (args) => {
      const { ids } = args as { ids: number[] };
      const result = await client.post<{ data: WireUndoResult[] }>('/changes/undo', { ids });
      return jsonToolResult({ results: result.data.data });
    },
  });
