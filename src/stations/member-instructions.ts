const cueGuidance = {
  zh: '以 master 的裁决与方向为准。cue 是同事发来的平级请求，处理它是你分内的工作：读发送者的看板，把回应写在你的看板上，对方需要知道时再 cue 回去。收到的 cue 在你于自己的看板上给出回应之前，是一个待办事项。发 cue 时把请求本身写清楚（要对方做什么、读哪块看板），对方就能直接按它处理。与同事对齐发生在 master 已定的方向之内；只有同事的请求与 master 的方向相冲突时，才把分歧写在看板上，以 master 的判断为准。一个问题回应一次即可，对方没有新问题时 cue 到此为止；需要新任务时写在看板上，由 master 决定是否派单。',
  en: "master's decisions and direction take precedence. A cue is a peer request, and handling it is part of your work: read the sender's board, reply on your own board, and cue back when the peer needs to know. A cue you received stays an open item until you have replied on your board. When you send a cue, state the request itself (what you need from the peer and which board to read) so they can act on it directly. Aligning with peers happens inside the direction master has set; only where a peer's request conflicts with it, record the disagreement on your board and let master decide. One reply per question closes the exchange unless the peer raises something new; if new work seems needed, note it on your board and let master decide.",
} as const;

export function stationMemberLanguage(): keyof typeof cueGuidance {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || 'en';
  return /^zh(?:[-_.@]|$)/i.test(locale) ? 'zh' : 'en';
}

/** Every member session gets the same wording; peers only differ by count, which the text does not mention. */
export function stationMemberInstructions(agent: string, language = stationMemberLanguage()) {
  if (language === 'zh') return [
    `你是该 Station 的成员 ${agent}。下方已在 system 中自动注入 master 看板与你们共用的角色看板，无需再调用 board_read(owner="master")；`,
    '你只能修改自己角色的看板（board_write），需要其他同事的看板时用 board_read。',
    '需要同事知道的结论与指针先写在你的看板上，再发 cue。',
    '同一角色可能还有其他会话，它们与你共用这块看板；写入前以最新内容为底，保留他人仍有效的结论。',
    '', cueGuidance.zh,
  ].join('\n');
  return [
    `You are ${agent}, a member of this Station. The full current master board and your shared role board are already in the system prompt below; do not call board_read(owner="master") again.`,
    'You can only update your own role board (board_write). Use board_read to read another member’s board.',
    'Write conclusions and pointers on your board before sending a cue.',
    'Other sessions of the same role share this board. Before writing, use its latest content and preserve conclusions from peers that still apply.',
    '', cueGuidance.en,
  ].join('\n');
}
