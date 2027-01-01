/** The card tools over the real protocol: a client and `buildServer`, joined in memory. */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { WorkelApiClient } from '../api/client';
import { buildServer, buildWorkspaceServer } from '../server';
import { READ_TOOLS } from '../tools';
import { WRITE_TOOLS } from '../tools/registration';
import { createWorkspaceRegistry } from '../workspaces';
import { CARD_MIME_TYPE, CARD_PAGE, CARD_URI } from './page';

const api = {
  get: jest.fn(async () => ({ data: { data: [], meta: { next_cursor: null } } })),
} as unknown as WorkelApiClient;

async function connect(server: McpServer): Promise<Client> {
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(ours), client.connect(theirs)]);
  return client;
}

it('points each card tool, and no other, at a page the server serves', async () => {
  const client = await connect(buildServer(api, { scopes: ['read:tasks', 'read:events', 'read:projects', 'write:tasks'] }, [...READ_TOOLS, ...WRITE_TOOLS]));
  const { tools } = await client.listTools();
  const withCard = tools.filter((tool) => tool._meta?.ui !== undefined);

  expect(withCard.map((tool) => tool.name).sort()).toEqual(['workel_review_call', 'workel_review_tasks', 'workel_show_board', 'workel_show_day', 'workel_show_late_tasks', 'workel_show_project_status', 'workel_show_tasks', 'workel_show_team_load']);
  for (const tool of withCard) expect(tool._meta).toEqual({ ui: { resourceUri: CARD_URI }, 'ui/resourceUri': CARD_URI });

  const { contents } = await client.readResource({ uri: CARD_URI });
  expect(contents).toEqual([{ uri: CARD_URI, mimeType: CARD_MIME_TYPE, text: CARD_PAGE, _meta: { ui: { prefersBorder: false } } }]);
});

it('still answers the address a client kept from before a deploy', async () => {
  const client = await connect(buildServer(api, { scopes: ['read:tasks'] }, READ_TOOLS));
  const uri = 'ui://workel/cards/000000000000';
  const { contents } = await client.readResource({ uri });

  expect(contents[0]).toMatchObject({ uri, mimeType: CARD_MIME_TYPE, text: CARD_PAGE });
});

it('offers no page to a connection with no card tool', async () => {
  const client = await connect(buildServer(api, { scopes: ['read:notes'] }, READ_TOOLS));

  expect(client.getServerCapabilities()?.resources).toBeUndefined();
});

it('turns the buttons on only when the update tool is offered and this workspace\'s key may use it', async () => {
  const canUpdate = async (server: McpServer, args = {}) => {
    const result = await (await connect(server)).callTool({ name: 'workel_show_tasks', arguments: args });
    return result.structuredContent as { can_update: boolean; workspace?: string };
  };
  const both = ['read:tasks', 'write:tasks'];

  expect((await canUpdate(buildServer(api, { scopes: both }, [...READ_TOOLS, ...WRITE_TOOLS]))).can_update).toBe(true);
  // The scope alone is not enough: writes are switched off, so the tool is not there.
  expect((await canUpdate(buildServer(api, { scopes: both }, READ_TOOLS))).can_update).toBe(false);

  const two = () => buildWorkspaceServer(
    createWorkspaceRegistry([
      { id: 'a', name: 'Acme', keyName: 'a', scopes: both, client: api },
      { id: 'b', name: 'Beta', keyName: 'b', scopes: ['read:tasks'], client: api },
    ]),
    [...READ_TOOLS, ...WRITE_TOOLS]
  );
  expect(await canUpdate(two(), { workspace: 'Acme' })).toMatchObject({ can_update: true, workspace: 'Acme' });
  expect(await canUpdate(two(), { workspace: 'Beta' })).toMatchObject({ can_update: false, workspace: 'Beta' });
});
