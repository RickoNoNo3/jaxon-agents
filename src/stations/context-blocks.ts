import type { CoordinationReservation } from './coordination.ts';
import { coordinationInstructions } from './member-instructions.ts';
import { contentSha256 } from '../pi-host/history-reader.ts';

export const LAZY_CONTEXT_PROMPT_VERSION = 3;
export const FREEZE_MEMBER_CONTEXT = '_freeze_member_context';
export const MEMBER_CONTEXT_SECTION = 'jaxon_station_context';

export type ContextBlock = { id: string; version: number; payload: string | null };
export type ContextAck = { id: string; version: number; state: 'present' | 'deleted'; self_write?: true };
export type ContextSnapshot = { revision: string; description: string; descriptionVersion: number; coordination: CoordinationReservation;
  master: { version: number; content: string }; own: { version: number; content: string } };

export function xml(value: string, attribute = false): string {
  return value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"'\r\n\t]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
      "'": '&apos;', '\r': '&#13;', '\n': attribute ? '&#10;' : '\n', '\t': attribute ? '&#9;' : '\t' })[ch]!);
}

export function displayText(text: string): string {
  return text.replace(/<(?=\/?(?:jaxon_block|cues))/g, '&lt;');
}

export function renderBlock({ id, version, payload }: ContextBlock): string {
  const attrs = `id="${xml(id, true)}" op="${payload === null ? 'delete' : 'upsert'}" version="${version}"`;
  return payload === null ? `<jaxon_block ${attrs} />` : `<jaxon_block ${attrs}>\n${payload}\n</jaxon_block>`;
}

export function ackBlock(block: ContextBlock): ContextAck {
  return { id: block.id, version: block.version, state: block.payload === null ? 'deleted' : 'present' };
}

export function snapshotBlocks(snapshot: ContextSnapshot, sessionId: string, metaSeq: number): ContextBlock[] {
  const { revision, description, descriptionVersion, master, own, coordination } = snapshot;
  return [
    { id: 'station_metadata', version: metaSeq, payload: `<station_metadata station_revision="${xml(revision, true)}" />` },
    { id: 'station_desc', version: descriptionVersion, payload: description ? `<station_desc>${xml(description)}</station_desc>` : null },
    { id: 'master_board', version: master.version, payload: master.content ? `<master_board>${xml(master.content)}</master_board>` : null },
    { id: `your_board:${sessionId}`, version: own.version, payload: own.content ? `<your_board session="${xml(sessionId, true)}">${xml(own.content)}</your_board>` : null },
    { id: 'station_coordination', version: coordination.version, payload: `<station_coordination>${xml(JSON.stringify({ ...coordination.settings, instructions: coordinationInstructions(coordination.settings) }))}</station_coordination>` },
  ];
}

export function needsBlock(previous: ContextAck | undefined, block: ContextBlock): boolean {
  return block.version > (previous?.version ?? 0) && (block.payload !== null || previous?.state === 'present');
}

export function verifiedTurn(entry: any, parent: any, sessionId: string): boolean {
  return entry?.type === 'message' && entry.message?.role === 'user' && entry.parentId === parent?.id &&
    parent?.type === 'custom' && parent.customType === 'mcp_turn_intent' && parent.data?.session_id === sessionId &&
    contentSha256(entry.message.content) === parent.data.content_sha256;
}
