/**
 * `workel_whoami` — `GET /me` (no scope required; the `key.any` middleware
 * accepts any valid key). This is the "is my key working, and what can it
 * do" tool: it reports the key's own workspace, name, and effective
 * scopes, plus its remaining rate-limit budget for this minute across the
 * key/workspace/write buckets.
 *
 * `MeResource` (the backend serializer) is ALREADY minimal-disclosure by
 * design (D7) — no email, no avatar, no creator identity — so this handler
 * passes the response body straight through rather than re-mapping it
 * through a bespoke tool-facing type: there is nothing on the wire shape
 * here that needs renaming or narrowing further.
 */

import { defineTool, type ToolFactory } from './defineTool';
import { READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult } from './conventions';

const DESCRIPTION =
  'Report which workspace this connection reaches, the person it acts as (user: id and name; ' +
  'writes are made in their name, and "me" in workel_list_tasks means them), the name of its key, the scopes it holds, ' +
  'whether it may write (key.write_access, false on a read-only plan), and the rate-limit budget ' +
  'left this minute (key, workspace and write budgets). Call it first to see which other tools ' +
  'will work. Takes no arguments. ' +
  UNTRUSTED_CONTENT_NOTE;

export const workelWhoami: ToolFactory = (client) =>
  defineTool({
    name: 'workel_whoami',
    description: DESCRIPTION,
    inputSchema: {},
    annotations: { ...READ_ANNOTATIONS, title: 'Who am I' },
    handler: async () => {
      const result = await client.get('/me');
      return jsonToolResult(result.data);
    },
  });
