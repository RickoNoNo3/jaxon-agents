import { operation } from "./member-control.ts";
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { stationMemberLanguage } from './member-instructions.ts';

const cueDescription = {
  zh: `cue 是向同站同事提出的平级请求（不可指向 master、JaXon 或裸角色名）：先把内容写在自己的会话看板上，再发 cue 指向明确的 session_id（支持 running/idle，或在策略为 wake_existing / wake_or_create 时唤醒正常关闭会话）或 [NEW:<角色>]<工作目录>（策略为 wake_or_create 时可用：目标角色在同工作目录已有活跃会话时直接复用，仅无活跃会话时允许请求新建；若活跃会话全在异目录则会被阻塞）。回复直接传发件方 session_id；首次 cue 由你自行决定目标，不设强制查板规则（可按需调用 board_read(owner=<角色>) 查看活跃 session_id）。cue 的文字（可选，单行 ≤ 100 字）写清请求本身，例如'请按看板上的 v3 评审意见更新实现'。`,
  en: 'A cue is a peer request to a colleague in the same Station (never target master, JaXon, or a bare role name): write the details on your session board first, then cue an explicit session_id (targets running/idle sessions, or wakes normally closed sessions when cue_permission is wake_existing or wake_or_create) or [NEW:<role>]<workdir> (usable when cue_permission is wake_or_create: reuses an active session of that role in the same workdir, creates a new session only when no active session exists for that role, and is blocked if active sessions exist only in other workdirs). Reply directly to the sender session_id; on first contact, choose the target yourself without any mandatory board-read rule (inspect board_read(owner=<role>) if needed for an active session_id). The optional single-line message (≤ 100 characters) states the request itself, for example "Please update the implementation according to the v3 review notes on my board."',
} as const;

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
  pi.registerTool({ name: 'board_write', label: 'Write your Station board', description: 'Replace your own session board (up to 16 KiB; soft limit 2 KiB). Only content and optional expected_version are valid inputs; specifying another owner, session_id, or "master" is rejected with BOARD_FORBIDDEN. Keep conclusions and references, not thinking.',
    parameters: Type.Object({ content: Type.String(), owner: Type.Optional(Type.String()), session_id: Type.Optional(Type.String()), expected_version: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: false }),
    async execute(id, params, signal) { return toolResult(await operation('board_write', { ...params, tool_call_id: id }, signal)); },
  });
  pi.registerTool({ name: 'cue', label: 'Cue Station colleagues', description: cueDescription[language],
    parameters: Type.Object({ to: Type.Array(Type.String(), { minItems: 1, maxItems: 8, uniqueItems: true }), message: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('cue', params, signal)); },
  });
  pi.registerTool({ name: 'abort', label: 'Stop current turn', description: 'Stop the current turn when work cannot continue. Provide a reason. Queued turns still follow the normal queue.',
    parameters: Type.Object({ reason: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
    async execute(_id, params, signal) { return toolResult(await operation('abort', params, signal)); },
  });
}
