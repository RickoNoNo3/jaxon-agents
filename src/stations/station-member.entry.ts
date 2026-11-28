import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { STATE } from "../root.ts";
import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { Snapshot } from './station-store.ts';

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
    const timer = setTimeout(() => failed(new Error('DAEMON_CONTROL_TIMEOUT')), 10_000);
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
          const { code, message, skipped } = result.error;
          if (code === 'CUE_NOT_DELIVERED' && Array.isArray(skipped)) throw new Error(`${message}\nSkipped targets: ${JSON.stringify(skipped)}`);
          throw new Error(`${code}: ${message}`);
        }
        close();
        resolve(result.result as T);
      } catch (e) { failed(e); }
    };
  });
}

interface Board { version: number; content: string }
interface Cue { cue_id: string; from: { agent: string; session_id: string }; at: number; message?: string; board: { owner: string; version: number } }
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
  pi.on('before_agent_start', async (event, ctx) => {
    const { station, agent, session_id, member_instructions, master_board, board, cues, dropped_cues } = await operation<MemberContext>('member_context', {}, ctx.signal);
    // An old daemon can load this extension before it has had a chance to restart.
    const master = master_board ?? (await operation<{ board: Board }>('board_read', { owner: 'master' }, ctx.signal)).board;
    const instructions = member_instructions ?? [
      `你是该 Station 的成员 ${agent}。下方已在 system 中自动注入 master 看板与你们共用的角色看板，无需再调用 board_read(owner="master")；`,
      '你只能修改自己角色的看板（board_write），需要其他同事的看板时用 board_read。',
      '同一角色可能还有其他会话，它们与你共用这块看板；写入前以最新内容为底，保留他人仍有效的结论。',
      '需要同事知道的结论与指针先写在你的看板上，再发 cue；cue 的文字只用来说明为什么提醒，例如“评审意见已更新”。',
    ].join('\n');
    // Fixed ordering and delimiters; preserve Markdown and the pending inbox order as-is.
    const prompt = [stationBlock(station), `<station_member agent="${agent}" session="${session_id}">`,
      instructions, '</station_member>', boardBlock('master_board', master), boardBlock('your_board', board),
      metadataBlock(station, master, board), cueBlock(cues, dropped_cues)].filter(Boolean).join('\n');
    return { systemPrompt: event.systemPrompt + '\n\n' + prompt };
  });
  const toolResult = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }], details: result });
  pi.registerTool({ name: 'board_read', label: 'Read Station board', description: 'List Station boards or read another member’s board as needed. The master board and your own board are already in your system prompt.',
    parameters: Type.Object({ owner: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('board_read', params, signal)); },
  });
  pi.registerTool({ name: 'board_write', label: 'Write your Station board', description: 'Replace your board (up to 16 KiB). Keep conclusions and references, not thinking.',
    parameters: Type.Object({ content: Type.String(), expected_version: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('board_write', params, signal)); },
  });
  pi.registerTool({ name: 'cue', label: 'Cue Station colleagues', description: 'Remind 1-8 roles or member sessions to check boards. No text is preferred. Write conclusions and pointers on your board first, then cue; message is only an optional one-line reason (at most 100 Unicode characters). A role cue is sent to its existing member sessions. It can wake idle recipients; busy recipients read it on a later turn. If the role has no session, write on your board so the master can open one. The master is not a cue target; write on the board instead.',
    parameters: Type.Object({ to: Type.Array(Type.String(), { minItems: 1, maxItems: 8, uniqueItems: true }), message: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('cue', params, signal)); },
  });
}
