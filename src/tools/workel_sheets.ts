/**
 * Sheets (`read:sheets`, `write:sheets`): `GET /sheets`, `GET /sheets/{id}`,
 * `POST /sheets/{id}/rows`, `PATCH /sheets/{id}/cells`, and the card that shows
 * new rows in place before they are added.
 *
 * Cells come back with what their formulas come to. The few formulas only the
 * app can work out are listed in `not_calculated`: their value is unknown here,
 * which is not the same as empty.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SheetValue, WireCursorPage, WireItem, WireSheet, WireSheetSummary } from '../api/types';
import { CARD_URI } from '../cards/page';
import { listEnvelope } from '../output';
import { defineTool, type ToolFactory } from './defineTool';
import {
  IDEMPOTENCY_NOTE, PAGINATION_NOTE, READ_ANNOTATIONS, UNTRUSTED_CONTENT_NOTE, jsonToolResult, limitSchema,
} from './conventions';
import { NOTHING_ELSE } from './show';

const READ = 'read:sheets';
const WRITE = 'write:sheets';

const MAX_NEW_ROWS = 200;
/** On the card everybody must be able to see what is added. */
const MAX_REVIEW_ROWS = 20;
const ROWS_ABOVE = 12;
const ROWS_BELOW = 6;

const VALUES_NOTE =
  'A value is text, a number, true or false, or null for an empty cell; text starting with = is a formula, such as =B2*C2. ';
const REVISION_NOTE = 'Pass the revision you read, so that a change somebody made since is not written over. ';

const valueSchema = z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]);
const tabSchema = z.string().min(1).max(64).optional().describe('A tab\'s name or id. The first tab when left out.');
const rowsOf = (max: number) => z.array(z.array(valueSchema).min(1).max(100)).min(1).max(max)
  .describe('Each row is its values from column A on.');
const beforeRow = z.number().int().min(1).optional()
  .describe('The row number to insert above, such as the row that holds the total. After the last row when left out.');

const sheetPath = (id: string) => `/sheets/${encodeURIComponent(id)}`;

export const workelListSheets: ToolFactory = (client) =>
  defineTool({
    name: 'workel_list_sheets',
    description:
      'List the sheets (spreadsheets) this person can open, last changed first, by words in the name (query) or by ' +
      'project. Read one with workel_get_sheet. ' +
      PAGINATION_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      limit: limitSchema,
      cursor: z.string().optional(),
      query: z.string().min(1).max(200).optional(),
      project_id: z.string().min(1).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'List sheets' },
    scope: READ,
    handler: async (args) => {
      const { limit, cursor, query, project_id } = args as { limit: number; cursor?: string; query?: string; project_id?: string };
      const result = await client.get<WireCursorPage<WireSheetSummary>>('/sheets', { limit, cursor, q: query, project_id });
      return jsonToolResult(listEnvelope(result.data.data, result.data.meta.next_cursor));
    },
  });

export const workelGetSheet: ToolFactory = (client) =>
  defineTool({
    name: 'workel_get_sheet',
    description:
      'Read one tab of a sheet: its rows by row number, each cell by its column letter, with what its formulas come ' +
      'to. formulas has them as typed. A cell in not_calculated could not be worked out here: say so, and never treat ' +
      'it as empty or zero. While next_row is not null there are more rows: pass it as from_row before adding ' +
      'anything up yourself. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      id: z.string().min(1),
      tab: tabSchema,
      from_row: z.number().int().min(1).default(1),
      rows: z.number().int().min(1).max(500).default(200),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Read a sheet' },
    scope: READ,
    handler: async (args) => {
      const { id, tab, from_row, rows } = args as { id: string; tab?: string; from_row: number; rows: number };
      const result = await client.get<WireItem<WireSheet>>(sheetPath(id), { tab, from_row, rows });
      return jsonToolResult(result.data.data);
    },
  });

export const workelReviewSheetRows: ToolFactory = (client) =>
  defineTool({
    name: 'workel_review_sheet_rows',
    description:
      'Show the person new rows in place in their sheet, to check BEFORE they are added; they press Add on the card. ' +
      'Read the sheet with workel_get_sheet first, and match its columns. When the last row is a total, set ' +
      'before_row to it, so that the total counts the new rows. summary is one short sentence on what it means, such ' +
      'as what is left of a budget after it, with **the parts that matter** between double asterisks. ' + VALUES_NOTE +
      'After calling it, stop and let them decide. If they say yes in the chat instead, call workel_add_sheet_rows ' +
      'with idempotency_key set to draft_id, so nothing is added twice. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      id: z.string().min(1), tab: tabSchema, rows: rowsOf(MAX_REVIEW_ROWS), before_row: beforeRow,
      summary: z.string().trim().min(1).max(300).optional(),
    },
    annotations: { ...READ_ANNOTATIONS, title: 'Review rows before adding' },
    // Reading the sheet needs read:sheets, checked in the handler.
    scope: WRITE,
    ui: { resourceUri: CARD_URI },
    handler: async (args, context = NOTHING_ELSE) => {
      const { id, tab, rows, before_row, summary } = args as {
        id: string; tab?: string; rows: SheetValue[][]; before_row?: number; summary?: string;
      };
      if (!context.can('workel_get_sheet')) {
        throw new Error('Showing the sheet needs the "read:sheets" scope, which this connection does not have.');
      }
      const read = async (from: number, count: number) =>
        (await client.get<WireItem<WireSheet>>(sheetPath(id), { tab, from_row: from, rows: count })).data.data;
      const top = await read(1, 1);
      if (!top.can_edit) throw new Error('This person can read that sheet but not change it.');
      const last = top.tabs.find((one) => one.id === top.tab.id)?.last_row ?? 0;
      const at = Math.min(before_row ?? last + 1, last + 1);
      const from = Math.max(2, at - ROWS_ABOVE);
      const near = last < 2 ? top : await read(from, ROWS_ABOVE + ROWS_BELOW);
      return jsonToolResult({
        card: 'sheet_rows',
        can_add: context.can('workel_add_sheet_rows'),
        ...(context.workspace !== undefined ? { workspace: context.workspace } : {}),
        draft_id: randomUUID(),
        drafted_at: new Date().toISOString(),
        added: false,
        sheet: { id: top.id, name: top.name, url: top.url, tab: top.tab, tab_count: top.tabs.length, revision: near.revision },
        ...(summary !== undefined ? { summary } : {}),
        head: top.rows[0] ?? null,
        rows: last < 2 ? [] : near.rows,
        not_calculated: near.not_calculated,
        at,
        last_row: last,
        new_rows: rows,
      });
    },
  });

export const workelAddSheetRows: ToolFactory = (client) =>
  defineTool({
    name: 'workel_add_sheet_rows',
    description:
      'Add up to ' + MAX_NEW_ROWS + ' rows to a sheet: after the last row, or above before_row. Rows below move down and ' +
      'formulas follow. New rows look like the row above them. ' + VALUES_NOTE + REVISION_NOTE +
      'Unless the person already said exactly what to add, show it first with workel_review_sheet_rows. Returns the ' +
      'new rows. ' +
      IDEMPOTENCY_NOTE + ' ' + UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      id: z.string().min(1), tab: tabSchema, rows: rowsOf(MAX_NEW_ROWS), before_row: beforeRow,
      revision: z.number().int().optional(),
      idempotency_key: z.string().optional(),
    },
    annotations: {
      title: 'Add rows to a sheet', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false,
    },
    scope: WRITE,
    handler: async (args) => {
      const { id, tab, rows, before_row, revision, idempotency_key: key } = args as {
        id: string; tab?: string; rows: SheetValue[][]; before_row?: number; revision?: number; idempotency_key?: string;
      };
      const result = await client.post<WireItem<WireSheet>>(`${sheetPath(id)}/rows`, { rows, tab, before_row, revision },
        key === undefined ? undefined : { idempotencyKey: key });
      return jsonToolResult({ ...result.data.data, replayed: result.replayed ?? false });
    },
  });

export const workelUpdateSheetCells: ToolFactory = (client) =>
  defineTool({
    name: 'workel_update_sheet_cells',
    description:
      'Change cells of a sheet, by their name: {"C4": 1200, "D4": "Paid"}. What was in a cell is replaced; null empties ' +
      'it. Read the sheet first, and say which cells change from what to what. ' + VALUES_NOTE + REVISION_NOTE +
      'Returns the rows that hold the changed cells. ' +
      UNTRUSTED_CONTENT_NOTE,
    inputSchema: {
      id: z.string().min(1), tab: tabSchema,
      cells: z.record(z.string().regex(/^[A-Za-z]{1,2}[1-9]\d{0,4}$/, 'must be a cell, such as C4'), valueSchema),
      revision: z.number().int().optional(),
    },
    annotations: {
      // It writes over what somebody typed.
      title: 'Change cells of a sheet', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false,
    },
    scope: WRITE,
    handler: async (args) => {
      const { id, tab, cells, revision } = args as { id: string; tab?: string; cells: Record<string, SheetValue>; revision?: number };
      const result = await client.patch<WireItem<WireSheet>>(`${sheetPath(id)}/cells`, { cells, tab, revision });
      return jsonToolResult(result.data.data);
    },
  });
