import type { DispatchFinding } from "./rules.ts";

const number = String.raw`\d+(?:\.\d+)*(?:\s*[-–—]\s*\d+)?`;
const ordinal = String.raw`(?:${number}|[零〇一二两三四五六七八九十百千]+)`;
const numberedSlot = String.raw`(?:§+\s*${number}|第\s*${ordinal}\s*(?:(?:到|至|[-–—])\s*第?\s*${ordinal}\s*)?(?:小节|章节|章|节|条|款|行|段|句)|\b(?:subsections?|sections?|chapters?|paragraphs?|lines?|sentences?)\s*#?\s*${number}\b|\b[\w./-]+\.[\w-]+(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)(?![:\w]))`;
const enEdit = String.raw`\b(?:edit|rewrite|change|replace|update|delete|remove|drop|insert|append|prepend|add|put|write|move|patch|modify|trim|split|revise|fix|reword|refactor|strip)\b`;
const zhEdit = String.raw`(?:直接)?(?:改(?:成|为|写|掉|一下)?|修改|重写|更新|删除|删掉|替换|调整|补上|补充|补齐|补写|修订|修正|修复|重排|重构|新增|添加|插入|加(?:上|入)?|写(?:入|进|上|成)?|移除|挪动|填入|记入|计入|列入|并入|纳入|放进|放入|追加)`;
const enSlot = String.raw`(?:${numberedSlot}|\b(?:the\s+)?(?:first|last|opening|closing)\s+(?:line|sentence|paragraph)\b|\b(?:the\s+)?(?:start|end)\s+of\s+(?:the\s+)?(?:document|file|section|function)\b|\bthe\s+(?!(?:new|existing|current|target|public|private)\s)[\w.$]+\s+(?:function|method|field|section|paragraph|heading)\b|(?:\x60[\w.$]+\x60\s+(?:function|method|field)\b|\b(?:function|method|field)\s+\x60[\w.$]+\x60))`;
const zhSlot = String.raw`(?:${numberedSlot}|(?:首句|末句|第一句|最后一句|(?:文档|文件|指南|正文)(?:开头|结尾|末尾))|(?:\x60[\w.$]+\x60|[\w.$]+\s+|这个|该|此)(?:函数|方法|字段)|[\p{Script=Han}]{2,12}(?:部分|小节|章节))`;
const enGap = String.raw`(?:(?!\.\s)[^.!?;。！？\n]|\.(?!\s)){0,70}?`;
const zhGap = String.raw`[^\n,，。！？!?;；]{0,60}?`;

const location = new RegExp([
  String.raw`${enEdit}\s*(?:the\s+)?\x60?${enSlot}`,
  String.raw`${enEdit}${enGap}\b(?:in|at|into|to|from|after|before|under)\s+(?:the\s+)?(?:\x60?[\w./-]+\.(?:md|txt|[cm]?[jt]sx?)\x60?\s+)?\x60?${enSlot}`,
  String.raw`\b(?:in|at|on|after|before|under)\s+\x60?${enSlot}\x60?\s*,?\s*(?:please\s+)?${enEdit}`,
  String.raw`(?:把|将|让|在|于|从)\s*${zhGap}${zhSlot}(?:\x60|\s)*(?:(?:里|内|下|上|处|后|前|的(?:标题|段落|内容|文字|措辞|原文|实现|代码))\s*)?(?:,\s*)?${zhEdit}`,
  String.raw`${zhEdit}(?:到|至|进|入|在|于)\s*${zhGap}${zhSlot}`,
  String.raw`${zhSlot}\s*(?:里|内|中|下|处|前|后)\s*,?\s*${zhEdit}`,
  String.raw`${zhEdit}\s*(?:\x60?[\w./-]+\.(?:md|txt|[cm]?[jt]sx?)\x60?\s*)?\x60?${zhSlot}`,
  String.raw`(?:必须成为|须成为|必须是|须是)\s*${zhSlot}\s*(?:自身|本身)的(?:文字|正文|内容|条文)`,
].join("|"), "giu");

const literal = String.raw`(?:"[^"\n]+"|'[^'\n]+'|“[^”\n]+”|‘[^’\n]+’|「[^」\n]+」|『[^』\n]+』|\x60[^\x60\n]+\x60)`;
const wording = new RegExp([
  String.raw`\b(?:replace|change|rewrite|substitute)\s+${literal}\s+(?:with|to|as|for|by)\b`,
  String.raw`\b(?:replace|change|rewrite|set)\s+(?:the\s+)?(?:(?:original|existing|current)\s+)?(?:text|wording|sentence|paragraph|line|title|heading|caption)\s+(?:with|to|as)\s*(?::|${literal})`,
  String.raw`\b(?:text|wording|sentence|title|heading|caption)\s+(?:must|should)\s+(?:read|say|be(?: exactly)?)\s*:?\s*${literal}`,
  String.raw`\b(?:word|phrase|title|name)\s+it\s+(?:as\s+)?${literal}|\btitle\s+it\s+|\bsay\s+${literal}`,
  String.raw`\bmake\s+the\s+(?:first|last|opening|closing)\s+(?:line|sentence|paragraph)\b`,
  String.raw`\b(?:edit|rewrite|revise|rephrase)\b${enGap}\b(?:sentence[- ]by[- ]sentence|line[- ]by[- ]line|word[- ]for[- ]word)\b`,
  String.raw`\b(?:use|write|insert|paste)\s+(?:(?:this|the following)\s+(?:exact\s+|verbatim\s+)?|(?:exact|verbatim)\s+)(?:text|wording|sentence|paragraph|title)\s*(?::|${literal})`,
  String.raw`\b(?:apply|paste|use)\s+(?:this|the following|the exact|the attached)\s+(?:patch|diff)\b`,
  String.raw`(?:把|将|替换)\s*(?:原文|原句|原行|原段|${literal})\s*(?:替换[成为]?|换成|改成|改为|写成|重写为)`,
  String.raw`(?:改写成|改写为|写成|替换成|替换为)\s*[:：]?\s*${literal}`,
  String.raw`(?:文案|标题|正文|段落|句子|措辞|原文|原句|原行)\s*(?:改成|改为|换成|换为|设为|定为)\s*[:：]?\s*${literal}`,
  String.raw`(?:标题\s*(?:叫(?:作|做)?|定为|命名为)|(?:首句|末句|第一句|最后一句)\s*(?:必须|须))`,
  String.raw`(?:原样|逐字|一字不改地?)(?:使用|写入|插入|粘贴|贴入|加入|纳入|收录)\s*(?:以下|如下|下面|下列|这段|${literal})`,
  String.raw`(?:逐[句行字](?:地|进行)?\s*(?:改写|重写|替换|修改|改动|改)|(?:改写|重写|替换|修改)\s*${zhGap}逐[句行字])`,
  String.raw`(?:按|照|应用|套用|贴入)\s*(?:下面|如下|以下|这个|此|附件中的?)\s*(?:的)?\s*(?:补丁|diff|patch)`,
].join("|"), "giu");

const patch = /(?:^|\n) *(?:diff --(?:git |no-index )|\*{3} (?:Begin Patch|(?:Update|Add|Delete) File:)|@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@|--- [^\n]+\n *\+\+\+ |~{3,}(?:diff|patch)(?:\s|$)|- [^\n]+\n *\+ )/iu;
const prescribedQuote = /(?:\b(?:paste|insert|write|use|include)\s+(?:this exact|the following)\b|(?:将|把)(?:以下|下面|如下)(?:引用|段落|原文|文案))[^\n]*\n *>[^\n]/iu;

function directive(pattern: RegExp, text: string) {
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(0, match.index);
    if (!/(?:已经\s*|已\s*|\balready\s+|\bdid(?: not)?\s+)$/iu.test(before)) return match[0];
  }
}

export function inspectDirectEdit(lines: string, flat: string): DispatchFinding | undefined {
  const slot = directive(location, flat);
  if (slot) return { class: "D1", rule: "S5", span: slot, reason: "edit_location" };
  const diff = patch.exec(lines);
  if (diff) return { class: "D2", rule: "S5", span: diff[0].trim(), reason: "patch_content" };
  const quote = prescribedQuote.exec(lines);
  if (quote) return { class: "D2", rule: "S5", span: quote[0], reason: "direct_rewrite" };
  const exact = directive(wording, flat);
  if (exact) return { class: "D2", rule: "S5", span: exact, reason: "direct_rewrite" };
}
