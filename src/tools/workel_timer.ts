/**
 * The live timer: `GET /time-entries/running` (`read:time`) and
 * `POST /time-entries/start`, `POST /time-entries/{id}/stop`,
 * `PATCH /time-entries/{id}` (`write:time`).
 *
 * All four act on the entries of the person who owns this connection, never
 * a teammate's. `workel_log_time` remains the tool for time that already
 * happened; these are for "start a timer on X" and "stop my timer".
 *
 * A person has ONE timer across all their workspaces. Starting one stops
 * whatever was running, here or elsewhere, exactly as the app does: the
 * result says so (`stopped_another_timer`), and carries the stopped entry
 * when it is one this connection can read.
 */

import { z } from 'zod';
import type { WireItem, WireTimeEntry } from '../api/types';
import { mapTimeEntryFromWire } from '../api/mapping';
import { truncateText } from '../output';
import { defineTool, type ToolFactory, type ToolResult } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, IDEMPOTENCY_NOTE } from './conventions';

const OWN_ENTRY_NOT_FOUND = 'An entry that is a teammate\'s, on a project this key cannot see or nonexistent returns not found.';

const RUNNING_DESCRIPTION =
  'See whether the person who owns this connection has a timer running in this workspace. Returns ' +
  'running: true with the entry (task_id, project_id, started_at; elapsed = now minus started_at), ' +
  'or running: false with entry: null. It never shows a teammate\'s timer; for those, list time ' +
  'entries. ' +
  UNTRUSTED_CONTENT_NOTE;

const START_DESCRIPTION =
  'Start a timer on a task, as the person who owns this connection. A person has one timer: if ' +
  'another is running (on another task, or in another workspace), it is stopped first and ' +
  'stopped_another_timer is true, with stopped_entry when it can be shown. If a timer is already ' +
  'running on this task, it is returned unchanged with already_running: true. For time that ' +
  'already happened, use workel_log_time instead. A task this key cannot see fails validation on ' +
  'task_id. ' +
  IDEMPOTENCY_NOTE + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const STOP_DESCRIPTION =
  'Stop a running timer of the person who owns this connection, by the entry\'s id (from ' +
  'workel_get_running_timer). Returns the finished entry with its duration_seconds. Stopping one ' +
  'that is already stopped changes nothing. A timer stopped in the second it started holds no time ' +
  'and is removed: discarded is true and entry is null. ' +
  OWN_ENTRY_NOT_FOUND + ' ' +
  UNTRUSTED_CONTENT_NOTE;

const UPDATE_DESCRIPTION =
  'Correct a time entry of the person who owns this connection: its note, whether it is billable, ' +
  'when it started (started_at, ISO 8601) and, for a stopped entry, how long it lasted ' +
  '(duration_minutes, up to 24 hours). A new length alone keeps when the work ended and moves its ' +
  'start. Time cannot end in the future, and a running timer\'s length cannot be set: stop it ' +
  'first. Send note: null to clear the note. ' +
  OWN_ENTRY_NOT_FOUND + ' ' +
  UNTRUSTED_CONTENT_NOTE;

function rejection(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function shapeEntry(entry: WireTimeEntry): Record<string, unknown> {
  const mapped = mapTimeEntryFromWire(entry);
  return { ...mapped, note: mapped.note === null ? null : truncateText(mapped.note) };
}

interface WireTimerStart {
  data: WireTimeEntry;
  meta: { already_running: boolean; stopped_another_timer: boolean; stopped_entry: WireTimeEntry | null };
}

interface WireTimerStop {
  data: WireTimeEntry | null;
  meta: { discarded: boolean };
}

export const workelGetRunningTimer: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_running_timer',
    description: RUNNING_DESCRIPTION,
    inputSchema: {},
    annotations: { ...READ_ANNOTATIONS, title: 'My running timer' },
    scope: 'read:time',
    handler: async () => {
      const result = await client.get<{ data: WireTimeEntry | null }>('/time-entries/running');
      const entry = result.data.data;
      return jsonToolResult({ running: entry !== null, entry: entry === null ? null : shapeEntry(entry) });
    },
  });

export const workelStartTimer: ToolFactory = (client) =>
  defineTool({
    name: 'workel_start_timer',
    description: START_DESCRIPTION,
    inputSchema: {
      task_id: z.string().min(1),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Start timer',
      readOnlyHint: false,
      // It can end a timer that was running on something else.
      destructiveHint: true,
      // Starting twice on the same task leaves one timer, not two.
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'write:time',
    handler: async (args) => {
      const { task_id, idempotency_key } = args as { task_id: string; idempotency_key?: string };
      const result = await client.post<WireTimerStart>('/time-entries/start', { task_id }, { idempotencyKey: idempotency_key });
      const { data, meta } = result.data;
      return jsonToolResult({
        entry: shapeEntry(data),
        already_running: meta.already_running,
        stopped_another_timer: meta.stopped_another_timer,
        stopped_entry: meta.stopped_entry === null ? null : shapeEntry(meta.stopped_entry),
        replayed: result.replayed ?? false,
      });
    },
  });

export const workelStopTimer: ToolFactory = (client) =>
  defineTool({
    name: 'workel_stop_timer',
    description: STOP_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    annotations: {
      title: 'Stop timer',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'write:time',
    handler: async (args) => {
      const { id } = args as { id: string };
      const result = await client.post<WireTimerStop>(`/time-entries/${encodeURIComponent(id)}/stop`, {});
      const { data, meta } = result.data;
      return jsonToolResult({ entry: data === null ? null : shapeEntry(data), discarded: meta.discarded });
    },
  });

export const workelUpdateTimeEntry: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_time_entry',
    description: UPDATE_DESCRIPTION,
    inputSchema: {
      id: z.string().min(1),
      note: z.string().max(500).nullable().optional(),
      billable: z.boolean().optional(),
      started_at: z.string().optional(),
      duration_minutes: z.number().int().min(1).max(1440).optional(),
    },
    annotations: {
      title: 'Correct time entry',
      readOnlyHint: false,
      // It overwrites recorded time.
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    scope: 'write:time',
    handler: async (args) => {
      const { id, note, billable, started_at, duration_minutes } = args as {
        id: string;
        note?: string | null;
        billable?: boolean;
        started_at?: string;
        duration_minutes?: number;
      };
      const body: Record<string, unknown> = {};
      if (note !== undefined) body.note = note;
      if (billable !== undefined) body.billable = billable;
      if (started_at !== undefined) body.started_at = started_at;
      if (duration_minutes !== undefined) body.duration_seconds = duration_minutes * 60;
      if (Object.keys(body).length === 0) {
        return rejection('Nothing to change: send note, billable, started_at or duration_minutes.');
      }
      const result = await client.patch<WireItem<WireTimeEntry>>(`/time-entries/${encodeURIComponent(id)}`, body);
      return jsonToolResult(shapeEntry(result.data.data));
    },
  });
