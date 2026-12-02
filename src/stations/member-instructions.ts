/**
 * The fixed part of `<station_member>` (PLAN §16.4, §16.10.7): identity, the session board and the
 * three immutable instincts. No peer count, role name or timestamp, so the bytes stay constant for the
 * whole session and `STATION.md` can neither remove nor override it.
 */
const memberInstincts = {
  zh: "每轮收到新任务或切入新目标时，在调用写/执行工具或展开长链路操作前，第一步先用 `board_write` 更新你自己的会话看板，写明当前正在推进的目标与做法并归档过期结论。需要同事对齐设计、核对接口、审阅产出或协同排查时，先把内容写在你的看板上，再主动用 `cue` 直接向同事发起平级请求（运行中的同事会即时收到，空闲同事会被直接唤醒），无需事事绕经 master 中转；收到的 cue 在你于自己看板上给出回应前是一项待办，读发送者看板并在自己看板回应，一个问题回应一次即可。以 master 的整体方向与人类用户在 `User mandates` 中的直接指定为准；但在你自身的专业职责范围内，若发现 master 的判断存在事实错误、契约冲突、违背硬边界或越界指定具体做法，你有义务在自己的角色看板显著位置直接指出并列明依据与正确方案，不得盲从执行错误判断。",
  en: "At the start of each new task or turn, before calling mutating/execution tools or starting a long tool chain, first call `board_write` to update your own session board with your current goal and approach and archive stale conclusions. Whenever you need a peer to align on design, verify an interface, review output, or coordinate troubleshooting, write the details on your board first and proactively call `cue` to make a direct peer request (running peers receive it immediately via steer and idle peers are woken directly) without routing through master; a cue you receive stays an open item until you read the sender's board and reply on your own board, and one reply per question closes the exchange unless something new is raised. Follow master's overall direction and any explicit human instructions in `User mandates`; however, within your professional role and expertise, if you find factual errors, contract conflicts, boundary violations, or inappropriate method prescriptions in master's judgment, you have a duty to challenge them directly in a prominent section of your role board with facts and the proper approach rather than blindly executing a flawed judgment.",
} as const;

export function stationMemberLanguage(): keyof typeof memberInstincts {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || 'en';
  return /^zh(?:[-_.@]|$)/i.test(locale) ? 'zh' : 'en';
}

/** Every member session gets the same wording; peers differ only by count, which the text does not mention. */
export function stationMemberInstructions(agent: string, language = stationMemberLanguage()) {
  if (language === 'zh') return [
    `你是该 Station 的成员 ${agent}。`,
    '', memberInstincts.zh,
  ].join('\n');
  return [
    `You are ${agent}, a member of this Station.`,
    'Use board_read to read another member’s board.',
    '', memberInstincts.en,
  ].join('\n');
}
