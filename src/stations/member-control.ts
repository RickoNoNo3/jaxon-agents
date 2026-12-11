import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";
import { STATE } from "../root.ts";
import { randomUUID } from 'node:crypto';

export async function operation<T>(op: string, params: object, signal?: AbortSignal): Promise<T> {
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
    const timer = op === 'cue' || op === 'board_write' ? undefined : setTimeout(() => failed(new Error('DAEMON_CONTROL_TIMEOUT')), 10_000);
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
          const { code, message, skipped, cue_ids, escalated_to_master, session_id, current_version, current_content, findings } = result.error;
          if (op === 'board_write' && code === 'BOARD_VERSION_CONFLICT') {
            // Pi carries thrown tool errors to the model as text, not as error properties.
            throw new Error(JSON.stringify({ code, session_id, current_version, current_content }));
          }
          if (op === 'board_write' && code === 'PROMPT_REVIEW_FLAGGED') throw new Error(JSON.stringify({ code, findings }));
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
