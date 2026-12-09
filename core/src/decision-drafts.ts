import { DECISION_OP, deriveDecisions, parseStartBody, type DecisionState } from './decision';
import type { Hlc } from './hlc';
import { HlcClock, hlcMs, hlcSend } from './hlc';
import type { Conditions, Kind, Method } from './kinds';
import type { Slot } from './ops';
import { parseOp } from './payloads';
import { weightedIndex, type Rng } from './rng';
import type { ModelState } from './state';
import { reactionsForDrawing } from './views';
import type { OpDraft } from './writer';

/** Surprise me leans toward ideas both love (design 7.4). */
export const SURPRISE_WEIGHTS = { bothLove: 3, oneLoves: 2, rest: 1 } as const;

/**
 * A move that would sort before an event the decision already accepted, because
 * our clock is behind it. This happens when the partner's op was dated more than
 * 24 hours ahead: the sync protocol (rule 7) flags such an op and does not let it
 * move our clock, so anything we write sorts before it and every phone would
 * ignore it. The app shows the clock warning instead of a dead tap. Core has no
 * wording for it.
 */
export class ClockBehindError extends Error {
  constructor(
    /** The decision the move was for. */
    readonly decision: string,
    /** The partner whose latest accepted event is ahead of our clock. */
    readonly by: Slot,
    /** Roughly how far ahead that event is, in milliseconds. */
    readonly aheadMs: number,
  ) {
    super(`the clock is behind the decision's latest event by ${aheadMs} ms`);
    this.name = 'ClockBehindError';
  }
}

/**
 * Builds drafts for decision events. Each one is checked against the shape the
 * receiving phone expects and against the decision existing and being open.
 * Whose move it is comes from `decisionView(...).waitingOn`; a move made out of
 * turn is ignored by the state machine on both phones. `d` is the decision id
 * (the start op's key, known once it is sealed).
 */
export class DecisionDrafts {
  constructor(private readonly clock: HlcClock) {}

  private draft(nowMs: number, type: number, payload: Record<string, unknown>): OpDraft {
    const checked = parseOp(type, payload);
    if (!checked.ok) throw new RangeError(`invalid decision op 0x${type.toString(16)}`);
    const hlc: Hlc = this.clock.send(nowMs);
    return { type, payload, hlc };
  }

  private open(model: ModelState, d: string, nowMs: number): DecisionState {
    const state = deriveDecisions(model, nowMs).states.get(d);
    if (!state) throw new RangeError('unknown decision');
    if (state.status !== 'open') throw new RangeError('decision is not open');
    return state;
  }

  /** Stamps a move in an open decision. Refuses, without ticking the clock, one every phone would ignore for sorting too early. */
  private stamped(
    nowMs: number,
    state: DecisionState,
    type: number,
    payload: Record<string, unknown>,
  ): OpDraft {
    const next = hlcSend(this.clock.value, nowMs);
    if (next <= state.lastAt.hlc) {
      throw new ClockBehindError(state.id, state.lastAt.by, hlcMs(state.lastAt.hlc) - hlcMs(next));
    }
    return this.draft(nowMs, type, payload);
  }

  start(
    nowMs: number,
    decision: { kind: Kind; method: Method; conditions: Conditions; options: string[] },
  ): OpDraft {
    if (!parseStartBody(decision)) {
      throw new RangeError('not a start every phone would accept (1 to 10 distinct idea ids)');
    }
    return this.draft(nowMs, DECISION_OP.START, decision);
  }

  /** `step` is the blind-cut round or the cut-and-pick turn, counted from 0. */
  cut(nowMs: number, model: ModelState, d: string, idea: string): OpDraft {
    const s = this.open(model, d, nowMs);
    const step = s.method === 'blind_cut' ? s.rounds.length - 1 : s.cutsMade.length;
    return this.stamped(nowMs, s, DECISION_OP.CUT, { d, step, idea });
  }

  pick(nowMs: number, model: ModelState, d: string, idea: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.PICK, { d, idea });
  }

  pass(nowMs: number, model: ModelState, d: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.PASS, { d });
  }

  swapRequest(nowMs: number, model: ModelState, d: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.SWAP_REQUEST, { d });
  }

  swapAccept(nowMs: number, model: ModelState, d: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.SWAP_ACCEPT, { d });
  }

  /** Draws a Surprise me suggestion with a random weighted pick among options not yet turned down. */
  suggest(nowMs: number, model: ModelState, d: string, rng: Rng): OpDraft {
    const s = this.open(model, d, nowMs);
    const left = s.options.filter((id) => !s.rejected.includes(id));
    if (left.length === 0) throw new RangeError('nothing left to suggest');
    const weights = left.map((id) => {
      const r = reactionsForDrawing(model, id);
      const loves = (r[0] === 'love' ? 1 : 0) + (r[1] === 'love' ? 1 : 0);
      return loves === 2
        ? SURPRISE_WEIGHTS.bothLove
        : loves === 1
          ? SURPRISE_WEIGHTS.oneLoves
          : SURPRISE_WEIGHTS.rest;
    });
    const idea = left[weightedIndex(rng, weights)] as string;
    return this.stamped(nowMs, s, DECISION_OP.SUGGEST, { d, idea });
  }

  accept(nowMs: number, model: ModelState, d: string, idea: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.ACCEPT, { d, idea });
  }

  reject(nowMs: number, model: ModelState, d: string, idea: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.REJECT, { d, idea });
  }

  /** "Not tonight". */
  close(nowMs: number, model: ModelState, d: string): OpDraft {
    const s = this.open(model, d, nowMs);
    return this.stamped(nowMs, s, DECISION_OP.CLOSE, { d });
  }
}

export type { Slot };
