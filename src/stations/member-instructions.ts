const cueGuidance = {
  zh: '以 master 的裁决与方向为准。cue 是同事间的平级提醒，值得回应，但别被牵着走：回应写在你的看板上，只在对方确实需要知道时才回 cue；不要为回应 cue 来回循环，也不要偏离 master 已定的方向。有分歧时把分歧写在看板上，以 master 的判断为准；需要新任务时写在看板上，由 master 决定是否派单。',
  en: "master's decisions and direction take precedence. A cue is a peer reminder: answer it, but don't be led by it. Reply on your board and cue back only when the peer actually needs to know; never loop on cues, and never drift from the direction master has set. If you disagree, record it on your board and defer to master; if new work seems needed, note it on your board and let master decide.",
} as const;

/** The daemon locale selects the entire member block; Station content does not participate. */
export function stationMemberInstructions(agent: string, seat: boolean) {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || 'en';
  if (/^zh(?:[-_.@]|$)/i.test(locale)) return [
    seat ? `你是该 Station 的成员 ${agent}。下方已在 system 中自动注入 master 看板与你自己看板的当前全文，无需再调用 board_read(owner="master")；`
      : `你是该 Station 中 ${agent} 的独立会话。下方已在 system 中自动注入 master 看板与你们共用的角色看板，无需再调用 board_read(owner="master")；`,
    '你只能修改自己角色的看板（board_write），需要其他同事的看板时用 board_read。',
    '需要同事知道的结论与指针先写在你的看板上，再发 cue；cue 的文字只用来说明为什么提醒，例如“评审意见已更新”。',
    '同一角色可能还有其他会话，它们与你共用这块看板；写入前以最新内容为底，保留他人仍有效的结论。',
    '', cueGuidance.zh,
  ].join('\n');
  return [
    seat ? `You are ${agent}, a member of this Station. The full current master board and your own board are already in the system prompt below; do not call board_read(owner="master") again.`
      : `You are an independent session for ${agent} in this Station. The full current master board and your shared role board are already in the system prompt below; do not call board_read(owner="master") again.`,
    'You can only update your own role board (board_write). Use board_read to read another member’s board.',
    'Write conclusions and pointers on your board before sending a cue. The optional message only explains the reminder, for example “Review notes updated”.',
    'Other sessions of the same role share this board. Before writing, use its latest content and preserve conclusions from peers that still apply.',
    '', cueGuidance.en,
  ].join('\n');
}
