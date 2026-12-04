export type ThinkingWatermark = { turn_id: string; thinking_block_id: string; through_position: number };
export type ThinkingBlock = {
  watermark: ThinkingWatermark;
  text: string;
  chars: number;
  finalized: boolean;
  truncated: boolean;
  omitted: boolean;
  redacted: boolean;
};
export type ThinkingFinal = Omit<ThinkingBlock, 'text'> & { bytes: number };
export type ThinkingEvent = { seq: number; kind: 'delta' | 'replace'; block: ThinkingBlock };
export type ThinkingSnapshot = {
  instance_id: string;
  turn_id: string;
  seq: number;
  blocks: ThinkingBlock[];
  events: ThinkingEvent[];
};

const BLOCK_BYTES = 16 * 1024;
const TURN_BYTES = 64 * 1024;
const MAX_EVENTS = 64;

export function thinkingPrefix(text: string, budget: number) {
  if (Buffer.byteLength(text) <= budget) return text;
  let bytes = 0, end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > budget) break;
    end += char.length;
  }
  return text.slice(0, end);
}

export function thinkingBlockId(parent: string | null, index: number) { return `${parent ?? 'root'}:${index}`; }

export class ThinkingStream {
  private turn: string | null = null;
  private seq = 0;
  private blocks = new Map<string, ThinkingBlock>();
  private events: ThinkingEvent[] = [];
  private bytes = 0;
  private eventBytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly publish: (state: Omit<ThinkingSnapshot, 'instance_id'>) => void;
  constructor(publish: (state: Omit<ThinkingSnapshot, 'instance_id'>) => void) { this.publish = publish; }

  private select(turn: string, parent: string | null, index: number) {
    if (this.turn !== turn) {
      this.turn = turn;
      this.seq = this.bytes = this.eventBytes = 0;
      this.blocks.clear();
      this.events = [];
    }
    const key = thinkingBlockId(parent, index);
    let block = this.blocks.get(key);
    if (!block) {
      block = { watermark: { turn_id: turn, thinking_block_id: key, through_position: 0 }, text: '', chars: 0,
        finalized: false, truncated: false, omitted: false, redacted: false };
      this.blocks.set(key, block);
    }
    return block;
  }

  private push(block: ThinkingBlock, kind: ThinkingEvent['kind'], text: string) {
    this.events.push({ seq: ++this.seq, kind, block: { ...block, text, watermark: { ...block.watermark } } });
    this.eventBytes += Buffer.byteLength(text);
    while (this.events.length > MAX_EVENTS || this.eventBytes > TURN_BYTES) {
      this.eventBytes -= Buffer.byteLength(this.events.shift()!.block.text);
    }
  }

  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.turn) this.publish({ turn_id: this.turn, seq: this.seq, blocks: [...this.blocks.values()], events: this.events });
  }

  delta(turn: string, parent: string | null, index: number, delta: string) {
    if (!delta) return;
    const block = this.select(turn, parent, index);
    if (!block || block.finalized) return;
    const budget = Math.min(BLOCK_BYTES - Buffer.byteLength(block.text), TURN_BYTES - this.bytes);
    const text = block.truncated || block.omitted ? '' : thinkingPrefix(delta, budget);
    block.omitted ||= !block.text && budget === 0;
    block.truncated ||= !block.omitted && text !== delta;
    block.text += text;
    block.chars += [...delta].length;
    this.bytes += Buffer.byteLength(text);
    block.watermark.through_position++;
    this.push(block, 'delta', text);
    this.timer ??= setTimeout(() => this.flush(), 35).unref();
  }

  finish(turn: string, parent: string | null, content: unknown[]) {
    const finals: ThinkingFinal[] = [];
    content.forEach((item: any, index) => {
      if (item?.type !== 'thinking') return;
      const block = this.select(turn, parent, index);
      if (!block || block.finalized) return;
      const raw = !item.redacted && typeof item.thinking === 'string' ? item.thinking : '';
      this.bytes -= Buffer.byteLength(block.text);
      const budget = Math.min(BLOCK_BYTES, TURN_BYTES - this.bytes);
      block.redacted = item.redacted === true;
      block.text = thinkingPrefix(raw, budget);
      block.chars = [...raw].length;
      block.omitted = raw.length > 0 && budget === 0;
      block.truncated = !block.omitted && raw.length !== block.text.length;
      block.finalized = true;
      this.bytes += Buffer.byteLength(block.text);
      this.push(block, 'replace', block.text);
      const { text, ...meta } = block;
      finals.push({ ...meta, bytes: Buffer.byteLength(text) });
    });
    this.flush();
    return finals;
  }
}
