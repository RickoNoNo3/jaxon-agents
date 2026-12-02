import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { STATE } from "../root.ts";
import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { Snapshot } from './station-store.ts';
import { stationMemberInstructions, stationMemberLanguage } from './member-instructions.ts';

const cueDescription = {
  zh: `cue 是向同事提出的请求：先把内容写在你的会话看板上，再发 cue 指向对方的 session_id（反 cue 直传发件方 session_id；首次 cue 先看目标角色大看板，目标全部 closed/看板为空时传 [NEW:<角色>]<工作目录> 开新会话）。cue 的文字（可选，≤ 100 字）写清请求本身，例如'请按看板上的 v3 评审意见更新实现'。`,
  en: 'A cue is a request to a colleague: write the details on your session board first, then cue an explicit session_id (reply directly to the sender session_id; for a first cue inspect the role board, or use [NEW:<role>]<workdir> when all its sessions are closed and its board is empty). The optional message (≤ 100 characters) states the request itself, for example "Please update the implementation according to the v3 review notes on my board."',
} as const;

async function operation<T>(op: string, params: object, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = platform.connectIpc(process.env.MCP_DAEMON_SOCKET!);
    const id = randomUUID();
    const close = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.destroy();
    };
    const failed = (e: unknown) => { close(); reject(e); };
    const abort = () => failed(signal?.reason);
    // Cue delivery can wait for a peer's in-flight tool; retain cancellation and socket close handling.
    const timer = op === 'cue' ? undefined : setTimeout(() => failed(new Error('DAEMON_CONTROL_TIMEOUT')), 10_000);
    signal?.addEventListener('abort', abort, { once: true });
    socket.setEncoding('utf8');
    socket.once('error', failed);
    socket.once('end', () => failed(new Error('DAEMON_CONTROL_DISCONNECTED')));
    socket.once('connect', async () => {
      try {
        const header = await ipcHeader(socket, STATE, { type: 'control', identity: 'member',
          session_id: process.env.MCP_SESSION_ID, instance_id: process.env.MCP_INSTANCE_ID, member_token: process.env.MCP_MEMBER_TOKEN });
        socket.on('data', onData);
        socket.write(JSON.stringify(header) + '\n' + JSON.stringify({ id, op, params }) + '\n');
      } catch (error) { failed(error); }
    });
    let buffer = '';
    const onData = (text: string) => {
      buffer += text;
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      try {
        const result = JSON.parse(buffer.slice(0, index));
        if (result.id !== id) throw new Error('INVALID_CONTROL_RESPONSE');
        if (result.error) {
          const { code, message, skipped, cue_ids, escalated_to_master } = result.error;
          if (code === 'CUE_NOT_DELIVERED' && Array.isArray(skipped)) {
            const escalation = Array.isArray(escalated_to_master) ? '\n' + JSON.stringify({ cue_ids, escalated_to_master }) : '';
            throw new Error(`${message}\nSkipped targets: ${JSON.stringify(skipped)}${escalation}`);
          }
          throw new Error(`${code}: ${message}`);
        }
        close();
        resolve(result.result as T);
      } catch (e) { failed(e); }
    };
  });
}

interface Board { version: number; content: string }
interface Cue { cue_id: string; from: { agent: string; session_id: string }; at: number; message?: string; board: { owner: string; session_id: string; version: number } }
interface MemberContext { station: Snapshot; agent: string; session_id: string; member_instructions?: string; master_board?: Board; board: Board; cues?: Cue[]; dropped_cues?: number }

function boardBlock(tag: 'master_board' | 'your_board', board: Board) {
  return `<${tag}>\n${board.content}\n</${tag}>`;
}

function stationBlock(station: Snapshot) {
  // Persisted snapshots and the station_get description retain their existing format.
  // Strip only the generated opening tag's revision, never matching in STATION.md.
  const opening = `<station id="${station.station_id}" name="${station.name}"`;
  const versioned = `${opening} revision="${station.revision}">\n`;
  return station.description.startsWith(versioned)
    ? `${opening}>\n${station.description.slice(versioned.length)}`
    : station.description;
}

function metadataBlock(station: Snapshot, master: Board, own: Board) {
  // Keep version references usable without shifting the fixed portion on a metadata-only write.
  return `<station_metadata station_revision="${station.revision}" master_board_version="${master.version}" your_board_version="${own.version}" />`;
}

function cueBlock(cues: Cue[] = [], dropped = 0) {
  if (!cues.length && !dropped) return '';
  const rows = cues.map((cue) => {
    const message = cue.message ? ` message=${JSON.stringify(cue.message).replaceAll('<', '\\u003c')}` : '';
    return `from=${cue.from.agent} session=${cue.from.session_id} at=${new Date(cue.at).toISOString()} board=${cue.board.owner} version=${cue.board.version}${message}`;
  });
  if (dropped) rows.push(`dropped=${dropped}`);
  return `<cues>\n${rows.join('\n')}\n</cues>`;
}

export default function stationMember(pi: ExtensionAPI) {
  const language = process.env.MCP_STATION_MEMBER_LANGUAGE === 'zh' ? 'zh'
    : process.env.MCP_STATION_MEMBER_LANGUAGE === 'en' ? 'en' : stationMemberLanguage();
  pi.on('before_agent_start', async (event, ctx) => {
    const { station, agent, session_id, member_instructions, master_board, board, cues, dropped_cues } = await operation<MemberContext>('member_context', {}, ctx.signal);
    // An old daemon can load this extension before it has had a chance to restart.
    const master = master_board ?? (await operation<{ board: Board }>('board_read', { owner: 'master' }, ctx.signal)).board;
    const instructions = member_instructions ?? stationMemberInstructions(agent, language);
    // Fixed ordering and delimiters; preserve Markdown and the pending inbox order as-is.
    const prompt = [stationBlock(station), `<station_member agent="${agent}" session="${session_id}">`,
      instructions, '</station_member>', boardBlock('master_board', master), boardBlock('your_board', board),
      metadataBlock(station, master, board), cueBlock(cues, dropped_cues)].filter(Boolean).join('\n');
    return { systemPrompt: event.systemPrompt + '\n\n' + prompt };
  });
  const toolResult = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }], details: result });
  pi.registerTool({ name: 'board_read', label: 'Read Station board', description: 'List Station boards or read another member’s board as needed. The master board and your own board are already in your system prompt.',
    parameters: Type.Object({ owner: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) {
      const result = await operation<Record<string, unknown>>('board_read', params, signal);
      const { blocked_term_warnings: _, ...body } = result;
      return { ...toolResult(body), details: result };
    },
  });
  pi.registerTool({ name: 'board_write', label: 'Write your Station board', description: 'Replace your board (up to 16 KiB). Keep conclusions and references, not thinking.',
    parameters: Type.Object({ content: Type.String(), expected_version: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('board_write', params, signal)); },
  });
  pi.registerTool({ name: 'cue', label: 'Cue Station colleagues', description: cueDescription[language],
    parameters: Type.Object({ to: Type.Array(Type.String(), { minItems: 1, maxItems: 8, uniqueItems: true }), message: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('cue', params, signal)); },
  });
}
