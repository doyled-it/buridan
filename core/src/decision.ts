import { KINDS, LIMITS, METHODS, type Conditions, type Kind, type Method } from './kinds';
import { HLC_MAX_FUTURE_MS } from './hlc';
import { compareStamps, isOpKey, otherSlot, type Slot, type Stamp } from './ops';
import { OP, parseConditions } from './payloads';
import type { DecisionEventRec, ModelState } from './state';

/** Op types for decision events, inside the data model's decision range (0x0300 to 0x03FF). */
export const DECISION_OP = {
  START: OP.DECISION_START,
  CUT: 0x0301,
  PICK: 0x0302,
  PASS: 0x0303,
  SWAP_REQUEST: 0x0304,
  SWAP_ACCEPT: 0x0305,
  SUGGEST: 0x0306,
  ACCEPT: 0x0307,
  REJECT: 0x0308,
  CLOSE: 0x0309,
} as const;

/** A decision with no moves for this long closes quietly (design 7.4). */
export const QUIET_CLOSE_MS = 24 * 60 * 60 * 1000;

/** Methods this version can run. The others (knockout, rate, rank) arrive with the methods epic. */
export const RUNNABLE_METHODS: readonly Method[] = [
  'blind_cut',
  'cut_and_pick',
  'surprise_me',
  'you_choose',
];

/** The first picker when nothing has been decided yet: the creating phone. */
export const FIRST_PICKER: Slot = 0;

export interface StartInfo {
  id: string;
  at: Stamp;
  startedBy: Slot;
  kind: Kind;
  method: Method;
  conditions: Conditions;
  /** The options as drawn, in display order. */
  options: string[];
}

export type ClosedReason = 'not_tonight' | 'quiet' | 'superseded' | 'exhausted';

export type Phase =
  'cutting' | 'cut_turn' | 'picking' | 'suggesting' | 'suggested' | 'handed' | 'ended';

export interface BlindRound {
  step: number;
  cuts: Partial<Record<Slot, string>>;
}

/**
 * The full internal state of one decision. It holds both partners' unrevealed
 * cuts, so a screen must go through `decisionView`, never read this directly.
 */
export interface DecisionState {
  id: string;
  startedBy: Slot;
  kind: Kind;
  method: Method;
  conditions: Conditions;
  options: string[];
  status: 'open' | 'done' | 'closed' | 'unsupported';
  closedReason?: ClosedReason;
  phase: Phase;
  /** The remaining options (blind cut and cut and pick). */
  remaining: string[];
  rounds: BlindRound[];
  cutsMade: { step: number; by: Slot; idea: string }[];
  suggestion?: { idea: string; by: Slot };
  rejected: string[];
  /** Who holds the pick now. */
  picker: Slot;
  /** Who held it when the decision started. */
  initialPicker: Slot;
  passedBy?: Slot;
  swapRequestedBy?: Slot;
  swapped: boolean;
  /** Whether the starting picker may pass (false right after they passed last time). */
  canPass: boolean;
  answer?: string;
  /** The partner who made the final choice, or null when nobody chose. */
  chosenBy?: Slot | null;
  startedAt: Stamp;
  lastAt: Stamp;
  endedAt?: Stamp;
  /**
   * How far the decision's latest accepted event is ahead of the `nowMs` it was
   * derived at, in ms, when that is over the 24 hour limit of sync rule 7; else 0.
   * Such an event came from a phone with a wrong clock. The app can label or hide
   * the decision and show the clock warning. Always 0 when derived at nowMs 0, which means no clock was supplied.
   */
  aheadMs: number;
}

const KIND_SET: readonly string[] = KINDS;

function isPlain(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function hasOnly(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(obj).every((key) => keys.includes(key));
}

type StartFields = Pick<StartInfo, 'kind' | 'method' | 'conditions' | 'options'>;

/** Checks a start payload. Returns null when it is not a valid start. */
export function parseStartBody(b: unknown): StartFields | null {
  if (!isPlain(b)) return null;
  if (!hasOnly(b, ['kind', 'method', 'conditions', 'options'])) return null;
  const { kind, method, options } = b as Record<string, unknown>;
  if (typeof kind !== 'string' || !KIND_SET.includes(kind)) return null;
  if (typeof method !== 'string' || !(METHODS as readonly string[]).includes(method)) return null;
  if (!Array.isArray(options) || options.length < 1 || options.length > LIMITS.maxOptions) {
    return null;
  }
  if (!(options as unknown[]).every(isOpKey)) return null;
  if (new Set(options as string[]).size !== options.length) return null;
  const conditions = parseConditions(b['conditions'] ?? {});
  if (!conditions.ok) return null;
  return {
    kind: kind as Kind,
    method: method as Method,
    conditions: conditions.value,
    options: [...(options as string[])],
  };
}

/** Reads a start event. Returns null when the payload is not a valid start. */
export function parseStart(rec: DecisionEventRec): StartInfo | null {
  if (rec.type !== DECISION_OP.START) return null;
  const fields = parseStartBody(rec.body);
  if (!fields) return null;
  return { id: rec.key, at: rec.at, startedBy: rec.at.by, ...fields };
}

const ms = (stamp: Stamp): number => Number(stamp.hlc >> 16n);

function cutterFor(s: DecisionState, step: number): Slot {
  // The picker makes the last cut, so cutters alternate going backwards from it.
  const lastStep = s.options.length - 2;
  return (lastStep - step) % 2 === 0 ? s.picker : otherSlot(s.picker);
}

function finish(s: DecisionState, answer: string, chosenBy: Slot | null, at: Stamp): void {
  s.status = 'done';
  s.phase = 'ended';
  s.answer = answer;
  s.chosenBy = chosenBy;
  s.endedAt = at;
}

/** Where a quiet close lands: 24 hours after the last move, however late it is noticed. */
function quietStamp(lastAt: Stamp): Stamp {
  return { ...lastAt, hlc: BigInt(ms(lastAt) + QUIET_CLOSE_MS) << 16n };
}

function closeWith(s: DecisionState, reason: ClosedReason, at: Stamp): void {
  s.status = 'closed';
  s.closedReason = reason;
  s.phase = 'ended';
  s.endedAt = at;
}

function newState(info: StartInfo, picker: Slot, canPass: boolean): DecisionState {
  const s: DecisionState = {
    id: info.id,
    startedBy: info.startedBy,
    kind: info.kind,
    method: info.method,
    conditions: info.conditions,
    options: info.options,
    status: 'open',
    phase: 'ended',
    remaining: [...info.options],
    rounds: [],
    cutsMade: [],
    rejected: [],
    picker,
    initialPicker: picker,
    swapped: false,
    canPass,
    startedAt: info.at,
    lastAt: info.at,
    aheadMs: 0,
  };
  if (!RUNNABLE_METHODS.includes(info.method)) {
    s.status = 'unsupported';
    return s;
  }
  const m = info.options.length;
  if (m === 1) {
    finish(s, info.options[0] as string, null, info.at);
    return s;
  }
  switch (info.method) {
    case 'blind_cut':
      if (m === 2) s.phase = 'picking';
      else {
        s.phase = 'cutting';
        s.rounds.push({ step: 0, cuts: {} });
      }
      break;
    case 'cut_and_pick':
      s.phase = 'cut_turn';
      break;
    case 'surprise_me':
      s.phase = 'suggesting';
      break;
    case 'you_choose':
      s.phase = 'handed';
      break;
    default:
      s.status = 'unsupported';
  }
  return s;
}

/** True while the pass and swap rules allow the picker to change. */
function pickerMayChange(s: DecisionState): boolean {
  if (s.status !== 'open' || s.passedBy !== undefined || s.swapped) return false;
  if (s.method === 'blind_cut') return s.phase === 'cutting' || s.phase === 'picking';
  if (s.method === 'cut_and_pick') return s.phase === 'cut_turn' && s.cutsMade.length === 0;
  return false;
}

/** Applies one event if the state machine accepts it from that author at this step. */
function applyEvent(s: DecisionState, rec: DecisionEventRec): boolean {
  const b = rec.body;
  const by = rec.at.by;
  const idea = typeof b['idea'] === 'string' ? b['idea'] : undefined;
  const only = (...keys: string[]): boolean => hasOnly(b, ['d', ...keys]);

  switch (rec.type) {
    case DECISION_OP.CUT: {
      if (!only('step', 'idea') || idea === undefined || !Number.isInteger(b['step'])) return false;
      const step = b['step'] as number;
      if (!s.remaining.includes(idea)) return false;
      if (s.method === 'blind_cut' && s.phase === 'cutting') {
        const round = s.rounds[s.rounds.length - 1];
        if (!round || round.step !== step || round.cuts[by] !== undefined) return false;
        round.cuts[by] = idea;
        const cuts = Object.values(round.cuts);
        if (cuts.length < 2) return true;
        s.remaining = s.remaining.filter((option) => !cuts.includes(option));
        if (s.remaining.length === 1) {
          finish(s, s.remaining[0] as string, null, rec.at);
        } else if (s.remaining.length === 2) {
          s.phase = 'picking';
        } else {
          s.rounds.push({ step: step + 1, cuts: {} });
        }
        return true;
      }
      if (s.method === 'cut_and_pick' && s.phase === 'cut_turn') {
        if (step !== s.cutsMade.length || cutterFor(s, step) !== by) return false;
        s.cutsMade.push({ step, by, idea });
        s.remaining = s.remaining.filter((option) => option !== idea);
        if (s.remaining.length === 1) finish(s, s.remaining[0] as string, s.picker, rec.at);
        return true;
      }
      return false;
    }
    case DECISION_OP.PICK: {
      if (!only('idea') || idea === undefined) return false;
      if (s.method === 'blind_cut' && s.phase === 'picking') {
        if (by !== s.picker || !s.remaining.includes(idea)) return false;
        finish(s, idea, by, rec.at);
        return true;
      }
      if (s.method === 'you_choose' && s.phase === 'handed') {
        if (by === s.startedBy || !s.options.includes(idea)) return false;
        finish(s, idea, by, rec.at);
        return true;
      }
      return false;
    }
    case DECISION_OP.PASS:
      if (!only() || !pickerMayChange(s) || by !== s.picker || !s.canPass) return false;
      s.passedBy = by;
      s.picker = otherSlot(by);
      delete s.swapRequestedBy;
      return true;
    case DECISION_OP.SWAP_REQUEST:
      if (!only() || !pickerMayChange(s) || by === s.picker || s.swapRequestedBy !== undefined) {
        return false;
      }
      s.swapRequestedBy = by;
      return true;
    case DECISION_OP.SWAP_ACCEPT:
      if (!only() || !pickerMayChange(s) || by !== s.picker || s.swapRequestedBy === undefined) {
        return false;
      }
      s.picker = s.swapRequestedBy;
      s.swapped = true;
      delete s.swapRequestedBy;
      return true;
    case DECISION_OP.SUGGEST:
      if (!only('idea') || idea === undefined) return false;
      if (s.method !== 'surprise_me' || s.phase !== 'suggesting') return false;
      if (!s.options.includes(idea) || s.rejected.includes(idea)) return false;
      s.suggestion = { idea, by };
      s.phase = 'suggested';
      return true;
    case DECISION_OP.ACCEPT:
      if (!only('idea') || s.method !== 'surprise_me' || s.phase !== 'suggested') return false;
      if (idea === undefined || s.suggestion?.idea !== idea) return false;
      finish(s, idea, null, rec.at);
      return true;
    case DECISION_OP.REJECT:
      if (!only('idea') || s.method !== 'surprise_me' || s.phase !== 'suggested') return false;
      if (idea === undefined || s.suggestion?.idea !== idea) return false;
      s.rejected.push(idea);
      delete s.suggestion;
      if (s.rejected.length >= s.options.length) closeWith(s, 'exhausted', rec.at);
      else s.phase = 'suggesting';
      return true;
    case DECISION_OP.CLOSE:
      if (!only()) return false;
      closeWith(s, 'not_tonight', rec.at);
      return true;
  }
  return false;
}

interface Completion {
  at: Stamp;
  chosenBy: Slot;
  initialPicker: Slot;
  passed: boolean;
  /** A hand-over (you choose for us) takes no turn at the pick. */
  handOver: boolean;
}

interface PickerContext {
  pointer: Slot;
  /** Whether each partner passed the last time they held the pick. */
  passedLast: Record<Slot, boolean>;
}

function applyCompletion(ctx: PickerContext, c: Completion): void {
  ctx.pointer = otherSlot(c.chosenBy);
  if (!c.handOver) ctx.passedLast[c.initialPicker] = c.passed;
}

function freshContext(): PickerContext {
  return { pointer: FIRST_PICKER, passedLast: { 0: false, 1: false } };
}

/** The pointer and pass cooldown after every completion. Derived by replay, never stored. */
function pickerContext(completions: readonly Completion[]): PickerContext {
  const ctx = freshContext();
  for (const c of completions) applyCompletion(ctx, c);
  return ctx;
}

/**
 * Completions in order, with a running pointer over those that came before the
 * latest bound asked for. Starts are visited in order and a decision cannot
 * complete before it starts, so a new completion always lands after the cursor
 * and the part already replayed never changes. That makes the whole derivation
 * linear in the number of decisions instead of replaying every completion at
 * every start.
 */
class CompletionLog {
  private readonly list: Completion[] = [];
  private cursor = 0;
  private readonly ctx = freshContext();

  /** The context after the completions strictly before `bound`. Bounds must not decrease. */
  before(bound: Stamp): PickerContext {
    while (this.cursor < this.list.length) {
      const c = this.list[this.cursor] as Completion;
      if (compareStamps(c.at, bound) >= 0) break;
      applyCompletion(this.ctx, c);
      this.cursor += 1;
    }
    return this.ctx;
  }

  /** Inserts in order, after the cursor. */
  add(c: Completion): void {
    let lo = this.cursor;
    let hi = this.list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compareStamps((this.list[mid] as Completion).at, c.at) <= 0) lo = mid + 1;
      else hi = mid;
    }
    this.list.splice(lo, 0, c);
  }

  all(): readonly Completion[] {
    return this.list;
  }
}

/** The accepted events of a decision, with their stamps, for the supersede check. */
interface Trace {
  info: StartInfo;
  state: DecisionState;
  accepted: Stamp[];
}

function openAt(trace: Trace, at: Stamp): boolean {
  const { state, accepted } = trace;
  if (state.closedReason === 'superseded' || state.status === 'unsupported') return false;
  if (compareStamps(at, state.startedAt) <= 0) return false;
  if (state.endedAt && compareStamps(state.endedAt, at) <= 0) return false;
  let last = ms(state.startedAt);
  for (const stamp of accepted) {
    if (compareStamps(stamp, at) < 0) last = Math.max(last, ms(stamp));
  }
  return ms(at) - last < QUIET_CLOSE_MS;
}

/** Reads every decision in the model. Pure: the same events give the same states. */
export interface DerivedDecisions {
  states: Map<string, DecisionState>;
  /** Decision ids in start order. */
  order: string[];
  /** Who holds the pick on the home screen right now. */
  nextPicker: Slot;
}

export function deriveDecisions(model: ModelState, nowMs: number): DerivedDecisions {
  /** A nowMs of 0 means the caller has no clock: nothing is judged to be ahead of it. */
  const clocked = nowMs > 0;
  const starts: StartInfo[] = [];
  const eventsOf = new Map<string, DecisionEventRec[]>();
  for (const [id, events] of model.decisions) {
    const startRec = events.get(id);
    const info = startRec ? parseStart(startRec) : null;
    if (!info) continue;
    starts.push(info);
    eventsOf.set(
      id,
      [...events.values()].filter((e) => e.key !== id).sort((a, b) => compareStamps(a.at, b.at)),
    );
  }
  starts.sort((a, b) => compareStamps(a.at, b.at));

  const states = new Map<string, DecisionState>();
  const completions = new CompletionLog();
  /**
   * Per kind, the decisions that might still block a later start. One that is
   * over (ended, quiet, superseded or unsupported) at a start is over for every
   * later start too, because starts are visited in order, so it is dropped.
   */
  const live = new Map<Kind, Trace[]>();

  for (const info of starts) {
    const ctx = completions.before(info.at);
    const state = newState(info, ctx.pointer, !ctx.passedLast[ctx.pointer]);
    const trace: Trace = { info, state, accepted: [] };

    if (state.status === 'open') {
      const sameKind = (live.get(info.kind) ?? []).filter((t) => openAt(t, info.at));
      live.set(info.kind, sameKind);
      const rival = sameKind[0];
      if (rival) {
        closeWith(state, 'superseded', info.at);
      } else {
        for (const event of eventsOf.get(info.id) ?? []) {
          if (state.status !== 'open') break;
          if (compareStamps(event.at, state.startedAt) <= 0) continue;
          if (ms(event.at) - ms(state.lastAt) >= QUIET_CLOSE_MS) {
            closeWith(state, 'quiet', quietStamp(state.lastAt));
            break;
          }
          if (applyEvent(state, event)) {
            state.lastAt = event.at;
            trace.accepted.push(event.at);
          }
        }
      }
    }

    if (state.status === 'open' && nowMs - ms(state.lastAt) >= QUIET_CLOSE_MS) {
      closeWith(state, 'quiet', quietStamp(state.lastAt));
    }

    if (state.status === 'done' && state.chosenBy !== null && state.chosenBy !== undefined) {
      completions.add({
        at: state.endedAt as Stamp,
        chosenBy: state.chosenBy,
        initialPicker: state.initialPicker,
        passed: state.passedBy !== undefined,
        handOver: state.method === 'you_choose',
      });
    }
    // Read-only information for the app: nothing below depends on it.
    if (clocked && ms(state.lastAt) - nowMs > HLC_MAX_FUTURE_MS) {
      state.aheadMs = ms(state.lastAt) - nowMs;
    }
    states.set(info.id, state);
    // An ended decision still blocks a start that falls before its end, so it stays until a later start passes it.
    if (state.closedReason !== 'superseded' && state.status !== 'unsupported') {
      const same = live.get(info.kind);
      if (same) same.push(trace);
      else live.set(info.kind, [trace]);
    }
  }

  return {
    states,
    order: starts.map((s) => s.id),
    nextPicker: pickerContext(
      // A decision finished by a phone whose clock is far ahead does not count until its time comes,
      // so the pointer matches the pick of a decision started now.
      clocked
        ? completions.all().filter((c) => ms(c.at) - nowMs <= HLC_MAX_FUTURE_MS)
        : completions.all(),
    ).pointer,
  };
}

/** Who holds the pick now, derived from the decision log. */
export function nextPicker(model: ModelState, nowMs = 0): Slot {
  return deriveDecisions(model, nowMs).nextPicker;
}

export interface RoundView {
  step: number;
  /** Both cuts, shown only once both partners are in. */
  cuts: Record<Slot, string>;
}

export interface DecisionView {
  id: string;
  kind: Kind;
  method: Method;
  options: string[];
  status: DecisionState['status'];
  closedReason?: ClosedReason;
  phase: Phase;
  startedBy: Slot;
  picker: Slot;
  answer?: string;
  chosenBy?: Slot | null;
  remaining: string[];
  /** Who needs to act now; use it to show "your move" and to decide when to send a hint. */
  waitingOn: Slot[];
  /** Blind cut: the viewer's own cut this round. */
  myCut: string | null;
  /** Blind cut: whether the partner has cut this round (never which option). */
  partnerHasCut: boolean;
  /** Blind cut: rounds finished so far, revealed. */
  revealed: RoundView[];
  suggestion?: { idea: string; by: Slot };
  rejected: string[];
  swapRequestedBy?: Slot;
  canPass: boolean;
  /** See `DecisionState.aheadMs`. */
  aheadMs: number;
}

function waitingOn(s: DecisionState): Slot[] {
  if (s.status !== 'open') return [];
  switch (s.phase) {
    case 'cutting': {
      const round = s.rounds[s.rounds.length - 1];
      return ([0, 1] as Slot[]).filter((slot) => round?.cuts[slot] === undefined);
    }
    case 'cut_turn':
      return [cutterFor(s, s.cutsMade.length)];
    case 'picking':
      return [s.picker];
    case 'suggesting':
      return [s.startedBy];
    case 'suggested':
      return [otherSlot(s.suggestion?.by ?? s.startedBy)];
    case 'handed':
      return [otherSlot(s.startedBy)];
    default:
      return [];
  }
}

/**
 * What a screen may show a viewer. In a blind-cut round that is still open the
 * partner's cut is withheld; only the fact that they have cut is shown.
 */
export function decisionView(s: DecisionState, viewer: Slot): DecisionView {
  const open = s.phase === 'cutting' ? s.rounds[s.rounds.length - 1] : undefined;
  const revealed: RoundView[] = [];
  for (const round of s.rounds) {
    if (round === open) continue;
    const a = round.cuts[0];
    const b = round.cuts[1];
    if (a !== undefined && b !== undefined)
      revealed.push({ step: round.step, cuts: { 0: a, 1: b } });
  }
  const view: DecisionView = {
    id: s.id,
    kind: s.kind,
    method: s.method,
    options: s.options,
    status: s.status,
    phase: s.phase,
    startedBy: s.startedBy,
    picker: s.picker,
    remaining: s.remaining,
    waitingOn: waitingOn(s),
    myCut: open?.cuts[viewer] ?? null,
    partnerHasCut: open?.cuts[otherSlot(viewer)] !== undefined,
    revealed,
    rejected: s.rejected,
    canPass: s.canPass && pickerMayChange(s),
    aheadMs: s.aheadMs,
  };
  if (s.closedReason) view.closedReason = s.closedReason;
  if (s.answer !== undefined) view.answer = s.answer;
  if (s.chosenBy !== undefined) view.chosenBy = s.chosenBy;
  if (s.suggestion) view.suggestion = s.suggestion;
  if (s.swapRequestedBy !== undefined) view.swapRequestedBy = s.swapRequestedBy;
  return view;
}

export type { Conditions };
