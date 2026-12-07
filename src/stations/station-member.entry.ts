import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { STATE } from "../root.ts";
import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { stationMemberLanguage } from './member-instructions.ts';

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
          const { code, message, skipped, cue_ids, escalated_to_master, session_id, current_version, current_content } = result.error;
          if (op === 'board_write' && code === 'BOARD_VERSION_CONFLICT') {
            // Pi carries thrown tool errors to the model as text, not as error properties.
            throw new Error(JSON.stringify({ code, session_id, current_version, current_content }));
          }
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

export default function stationMember(pi: ExtensionAPI) {
  const language = process.env.MCP_STATION_MEMBER_LANGUAGE === 'zh' ? 'zh'
    : process.env.MCP_STATION_MEMBER_LANGUAGE === 'en' ? 'en' : stationMemberLanguage();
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
    async execute(id, params, signal) { return toolResult(await operation('board_write', { ...params, tool_call_id: id }, signal)); },
  });
  pi.registerTool({ name: 'cue', label: 'Cue Station colleagues', description: cueDescription[language],
    parameters: Type.Object({ to: Type.Array(Type.String(), { minItems: 1, maxItems: 8, uniqueItems: true }), message: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('cue', params, signal)); },
  });
  pi.registerTool({ name: 'abort', label: 'Stop and wait for resolution', description: 'Create a persistent abort for this session when current work cannot continue. Requires a nonempty reason.',
    parameters: Type.Object({ reason: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('abort', params, signal)); },
  });
}
