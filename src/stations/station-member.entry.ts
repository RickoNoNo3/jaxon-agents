import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { STATE } from "../root.ts";
import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { Snapshot } from './station-store.ts';
import { stationMemberInstructions, stationMemberLanguage } from './member-instructions.ts';

const cueDescription = {
  zh: `cue 是向同事提出的请求：先把内容写在你的看板上，再发 cue 指向它。cue 的文字（可选，≤ 100 字）写清请求本身，例如'请按看板上的 v3 评审意见更新实现'。`,
  en: 'A cue is a request to a colleague: write the details on your board first, then send a cue pointing to them. The cue message (optional, ≤ 100 characters) should state the request itself, for example "Please update the implementation according to the v3 review notes on my board."',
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

interface Board { version: number; content: string; updated_by?: { kind: string; session_id?: string } | null }
const deltaType = 'jaxon.station_delta';
interface Cursor { session: string; revision: string; own: number; master: number }
interface Cue { cue_id: string; from: { agent: string; session_id: string }; at: number; message?: string; board: { owner: string; version: number } }
interface MemberContext { station: Snapshot; agent: string; session_id: string; member_instructions?: string; master_board: Board; board: Board; cues?: Cue[]; dropped_cues?: number }

function boardBlock(tag: 'master_board' | 'your_board', board: Board, session?: string) {
  return `<${tag}${session ? ` session="${session}"` : ''} version="${board.version}">\n${board.content}\n</${tag}>`;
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
  pi.on('before_agent_start', async (_event, ctx) => {
    const { station, agent, session_id, member_instructions, master_board, board, cues, dropped_cues } = await operation<MemberContext>('member_context', {}, ctx.signal);
    let previous: Cursor | undefined;
    for (const entry of ctx.sessionManager.getBranch().reverse()) {
      if (entry.type === 'compaction') break;
      if (entry.type !== 'custom_message' || entry.customType !== deltaType) continue;
      const candidate = entry.details as Cursor | undefined;
      if (candidate?.session === session_id) { previous = candidate; break; }
    }
    const selfWrite = board.updated_by?.kind === 'member' && board.updated_by.session_id === session_id;
    const tail = [
      previous?.revision !== station.revision ? station.description : '',
      !previous ? [`<station_member agent="${agent}" session="${session_id}">`,
        member_instructions ?? stationMemberInstructions(agent, language), '</station_member>'].join('\n') : '',
      previous?.master !== master_board.version ? boardBlock('master_board', master_board) : '',
      !previous || (!selfWrite && previous.own !== board.version) ? boardBlock('your_board', board, session_id) : '',
      cueBlock(cues, dropped_cues),
    ].filter(Boolean).join('\n');
    if (!tail) return;
    const cursor: Cursor = { session: session_id, revision: station.revision, own: board.version, master: master_board.version };
    // Pi appends this record after the opening user message and projects it as user data.
    return { message: { customType: deltaType, display: false, content: tail, details: cursor } };
  });
  const toolResult = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }], details: result });
  pi.registerTool({ name: 'board_read', label: 'Read Station board', description: 'List Station boards or read another member’s board as needed.',
    parameters: Type.Object({ owner: Type.Optional(Type.String()), session_id: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) {
      const result = await operation<Record<string, unknown>>('board_read', params, signal);
      const { blocked_term_warnings: _, ...body } = result;
      return { ...toolResult(body), details: result };
    },
  });
  pi.registerTool({ name: 'board_write', label: 'Write your Station board', description: 'Replace your board (up to 16 KiB). Keep conclusions and references, not thinking.',
    parameters: Type.Object({ content: Type.String(), owner: Type.Optional(Type.String()), session_id: Type.Optional(Type.String()), expected_version: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('board_write', params, signal)); },
  });
  pi.registerTool({ name: 'cue', label: 'Cue Station colleagues', description: cueDescription[language],
    parameters: Type.Object({ to: Type.Array(Type.String(), { minItems: 1, maxItems: 8, uniqueItems: true }), message: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('cue', params, signal)); },
  });
}
