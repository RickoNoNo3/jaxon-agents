import type { CheckpointEvent } from '../ops/wait.ts';

export const MAX_WAIT_MS = 240_000;
const CHECKPOINT_TOOL_STEPS = 3;
const MUTATING = new Set(['write', 'edit', 'bash']);
export type WaitMode = 'checkpoint' | 'change' | 'turn_end';
type Trigger = 'board_update' | 'cue_sent' | 'phase_write' | 'step_budget' | 'tool_error' | 'write_without_board' | 'repeated_call' | 'external_intervention' | 'station_event';
interface WakeDetail {
  trigger: Trigger;
  summary: string;
  tool_name?: string;
  target_path?: string;
  peer_session_id?: string;
  peer_agent?: string;
}
export type Wake = { reason: 'idle' | 'waiting_input' | 'failed' | 'closed' | 'turn_end' | 'checkpoint' | 'drift_signal' | 'external_intervention' | 'station_event' | 'change' | 'timeout'; detail?: WakeDetail; localSeq?: number; stationSeq?: number };

type Action = { tool: string; target?: string; status: 'running' | 'ok' | 'error' };
type Call = Action & { id: string; fingerprint?: string; phaseEntry: boolean; repeated?: boolean };
type Observation = { seq: number; wake?: Wake; turnEnd?: boolean; completed?: boolean; text?: boolean };

function detail(trigger: Trigger, action?: Pick<Action, 'tool' | 'target'>, peer?: { sessionId?: string; agent?: string }): WakeDetail {
  const tool = action?.tool;
  const target = action?.target;
  const summary = trigger === 'phase_write' && tool ? `${trigger}: first mutating tool ${tool}${target ? ` on ${target}` : ''}`
    : trigger === 'write_without_board' && tool ? `${trigger}: ${tool} called before board_write in first turn`
    : [trigger, tool && `tool_name=${tool}`, target && `target_path=${target}`, peer?.sessionId && `peer_session_id=${peer.sessionId}`, peer?.agent && `peer_agent=${peer.agent}`].filter(Boolean).join(' ');
  return { trigger, summary: summary.replace(/[\r\n\u2028\u2029]/g, ' '), ...(tool ? { tool_name: tool } : {}),
    ...(target ? { target_path: target } : {}), ...(peer?.sessionId ? { peer_session_id: peer.sessionId } : {}),
    ...(peer?.agent ? { peer_agent: peer.agent } : {}) };
}

export class SessionCheckpoints {
  private seq = 0;
  private readonly events: Observation[] = [];
  private exited = new Set<string>();
  private turnId?: string;
  private hasBoard = false;
  private hasMutation = false;
  private calls = new Map<string, Call>();
  private recent: Call[] = [];
  private previousStart?: Call;
  private previousEnd?: Call;
  private phase: 'exploring' | 'mutating' | 'communicating' | 'responding' = 'responding';
  private count = 0;

  cursor() { return this.seq; }

  private add(event: Omit<Observation, 'seq'>) {
    this.events.push({ seq: ++this.seq, ...event });
    if (this.events.length > 2048) this.events.splice(0, 512);
  }

  resetTurn(turnId: string) {
    if (this.turnId === turnId) return;
    this.turnId = turnId;
    this.hasBoard = this.hasMutation = false;
    this.calls.clear();
    this.recent = [];
    this.previousStart = this.previousEnd = undefined;
    this.phase = 'responding';
    this.count = 0;
  }

  status(status: string) {
    if (status === 'waiting_input' || status === 'failed' || status === 'closed') this.add({ wake: { reason: status } });
  }

  finish(turnId: string, failed = false) {
    if (this.exited.has(turnId)) return false;
    if (this.exited.size >= 2048) this.exited.delete(this.exited.values().next().value!);
    this.exited.add(turnId);
    this.add({ wake: { reason: failed ? 'failed' : 'turn_end' }, turnEnd: true });
    return true;
  }

  tool(turnId: string, ev: { type: string; tool: string; tool_call_id?: string; target?: string; fingerprint?: string; is_error?: boolean }, station: boolean) {
    this.resetTurn(turnId);
    const id = ev.tool_call_id ?? ev.tool;
    if (ev.type === 'tool_execution_start') {
      const mutating = MUTATING.has(ev.tool);
      const phaseEntry = mutating && !this.hasMutation;
      const call: Call = { id, tool: ev.tool, target: ev.target, fingerprint: ev.fingerprint, phaseEntry, status: 'running' };
      this.count++;
      this.calls.set(id, call);
      this.recent.push(call);
      if (this.recent.length > 3) this.recent.shift();
      this.phase = mutating ? 'mutating' : this.hasMutation ? 'mutating' : 'exploring';
      this.hasMutation ||= mutating;
      const prior = this.previousStart;
      this.previousStart = call;
      call.repeated = Boolean(prior && prior.tool === call.tool && prior.target === call.target && call.fingerprint && prior.fingerprint === call.fingerprint);
      const drift = phaseEntry && station && turnId === 'turn_1' && !this.hasBoard ? 'write_without_board'
        : call.repeated ? 'repeated_call' : undefined;
      if (drift) this.add({ wake: { reason: 'drift_signal', detail: detail(drift, call) } });
      else if (phaseEntry) this.add({ wake: { reason: 'checkpoint', detail: detail('phase_write', call) } });
      return;
    }
    const call = this.calls.get(id) ?? { id, tool: ev.tool, phaseEntry: false, status: 'running' as const };
    this.calls.delete(id);
    const last = this.previousEnd;
    call.status = ev.is_error ? 'error' : 'ok';
    this.previousEnd = call;
    if (call.status === 'error') {
      const repeated = last?.status === 'error' && last.tool === call.tool && last.target === call.target;
      if (!call.repeated) this.add({ wake: { reason: 'drift_signal', detail: detail(repeated ? 'repeated_call' : 'tool_error', call) } });
    } else {
      if (call.tool === 'board_write' || call.tool === 'cue') {
        if (call.tool === 'board_write') this.hasBoard = true;
        this.phase = 'communicating';
      }
      // These calls have dedicated checkpoints and do not count toward the next step budget.
      this.add({ completed: !call.phaseEntry && call.tool !== "board_write" && call.tool !== "cue" });
    }
  }

  text(turnId: string) {
    this.resetTurn(turnId);
    this.phase = 'responding';
    this.add({ text: true });
  }

  board(turnId: string) {
    this.resetTurn(turnId);
    this.hasBoard = true;
    this.phase = 'communicating';
  }

  progress(turnId: string, streaming: boolean) {
    return { phase: streaming ? 'responding' as const : this.turnId === turnId ? this.phase : 'responding' as const,
      recent_actions: this.turnId === turnId ? this.recent.map(({ tool, target, status }) => ({ tool, ...(target ? { target } : {}), status })) : [],
      tool_calls_count: this.turnId === turnId ? this.count : 0 };
  }

  after(seq: number, mode: WaitMode): Wake | undefined {
    let steps = 0;
    for (const event of this.events) {
      if (event.seq <= seq) continue;
      if (event.turnEnd && mode === 'turn_end') return { reason: 'turn_end', localSeq: event.seq };
      if (event.wake && (mode !== 'turn_end' || event.wake.reason !== 'checkpoint')) return { ...event.wake, localSeq: event.seq };
      if (mode === 'checkpoint' && (event.completed && ++steps >= CHECKPOINT_TOOL_STEPS || event.text && steps > 0))
        return { reason: 'checkpoint', detail: detail('step_budget'), localSeq: event.seq };
    }
  }
}

export function stationWake(event: CheckpointEvent, target: string, watch: boolean, mode: WaitMode): Wake | undefined {
  const own = event.sessionId === target;
  const selected = (reason: Wake['reason'], trigger: Trigger) => ({ reason, detail: detail(trigger, undefined, own ? undefined : event), stationSeq: event.seq });
  if (event.kind === 'external_intervention' && own) return selected('external_intervention', 'external_intervention');
  if (own && mode !== 'turn_end') {
    if (event.kind === 'board_update') return selected('checkpoint', 'board_update');
    if (event.kind === 'cue' && event.cue.reason !== 'context_exhausted')
      return selected('checkpoint', 'cue_sent');
  }
  if (!watch) return;
  const high = event.kind === 'cue_exhaustion' || event.kind === 'external_intervention' && event.human ||
    event.kind === 'cue' && event.cue.delivery === 'undelivered' ||
    event.kind === 'session_change' && !own && ['failed', 'waiting_input'].includes(event.status);
  const regular = event.kind === 'board_update' || event.kind === 'cue' || event.kind === 'session_change' && !own && event.turnEnd;
  if (high || mode !== 'turn_end' && regular) return selected('station_event', 'station_event');
}

export function stationDigest(events: readonly CheckpointEvent[]) {
  const board_updates = [], cues = [], session_changes = [];
  const interventions = new Map<string, { session_id: string; agent: string; count: number; previews: string[] }>();
  for (const event of events) {
    if (event.kind === 'board_update') board_updates.push(event.board);
    else if (event.kind === 'cue') cues.push(event.cue);
    else if (event.kind === 'session_change') {
      const { sessionId: session_id, agent, status, last_turn_outcome } = event;
      session_changes.push({ session_id, agent, status, last_turn_outcome });
    } else if (event.kind === 'external_intervention') {
      let entry = interventions.get(event.sessionId);
      if (!entry) interventions.set(event.sessionId, entry = { session_id: event.sessionId, agent: event.agent, count: 0, previews: [] });
      entry.count++;
      if (event.preview && entry.previews.length < 3) entry.previews.push(event.preview);
    }
  }
  return board_updates.length || cues.length || session_changes.length || interventions.size ? { ...(board_updates.length ? { board_updates } : {}), ...(cues.length ? { cues } : {}),
    ...(session_changes.length ? { session_changes } : {}), ...(interventions.size ? { external_interventions: [...interventions.values()] } : {}) } : undefined;
}
