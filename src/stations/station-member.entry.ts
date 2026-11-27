import * as net from 'node:net';
import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { Snapshot } from './station-store.ts';

async function operation<T>(op: string, params: object, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(process.env.MCP_DAEMON_SOCKET!);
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
    socket.once('connect', () => socket.write(JSON.stringify({ type: 'control', identity: 'member',
      session_id: process.env.MCP_SESSION_ID, instance_id: process.env.MCP_INSTANCE_ID, member_token: process.env.MCP_MEMBER_TOKEN,
    }) + '\n' + JSON.stringify({ id, op, params }) + '\n'));
    let buffer = '';
    socket.on('data', (text: string) => {
      buffer += text;
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      try {
        const result = JSON.parse(buffer.slice(0, index));
        if (result.id !== id) throw new Error('INVALID_CONTROL_RESPONSE');
        if (result.error) throw new Error(`${result.error.code}: ${result.error.message}`);
        close();
        resolve(result.result as T);
      } catch (e) { failed(e); }
    });
  });
}

interface Board { version: number; updated_at: number | null; content: string }
interface MemberContext { station: Snapshot; agent: string; session_id: string; master_board?: Board; board: Board }

function boardBlock(tag: 'master_board' | 'your_board', board: Board) {
  const updatedAt = board.updated_at === null ? '' : new Date(board.updated_at).toISOString();
  return `<${tag} version="${board.version}" updated_at="${updatedAt}">\n${board.content}\n</${tag}>`;
}

export default function stationMember(pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event, ctx) => {
    const { station, agent, session_id, master_board, board } = await operation<MemberContext>('member_context', {}, ctx.signal);
    // An old daemon can load this extension before it has had a chance to restart.
    const master = master_board ?? (await operation<{ board: Board }>('board_read', { owner: 'master' }, ctx.signal)).board;
    const prompt = [station.description, `<station_member agent="${agent}" session="${session_id}">`,
      `你是该 Station 的成员 ${agent}。下方已在 system 中自动注入 master 看板与你自己看板的当前全文，无需再调用 board_read(owner="master")；`,
      '你只能修改自己的看板（board_write），需要其他同事的看板时用 board_read。',
      '</station_member>', boardBlock('master_board', master), boardBlock('your_board', board)].join('\n');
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
}
