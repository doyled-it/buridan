import {
  DecisionDrafts,
  DraftWriter,
  HlcClock,
  deriveDecisions,
  stateFrom,
  type DecisionState,
  type Kind,
  type ModelState,
  type Op,
  type OpDraft,
  type Slot,
  type FieldName,
  type FieldValue,
  type Method,
  type Conditions,
} from '../src';
import { DEV_A, DEV_B, Sequencer, roster, slotDevice } from './support';

/**
 * Two phones writing into one op list. Each phone's clock sees the other's ops
 * as they are sent, which is what the sync layer does on receipt, so hlc order
 * agrees with cause and effect.
 */
export class Duo {
  readonly seq = new Sequencer();
  readonly ops: Op[] = [];
  readonly clocks = [new HlcClock(), new HlcClock()] as const;
  readonly writers = [new DraftWriter(this.clocks[0]), new DraftWriter(this.clocks[1])] as const;
  readonly drafts = [
    new DecisionDrafts(this.clocks[0]),
    new DecisionDrafts(this.clocks[1]),
  ] as const;
  /** Fake wall clock in ms; each action moves it forward. */
  t = 1_800_000_000_000;

  tick(ms = 1000): number {
    this.t += ms;
    return this.t;
  }

  /** Writes a draft; a null draft (nothing to write) is skipped. */
  send(slot: Slot, draft: OpDraft | null): string {
    if (draft === null) return '';
    const device = slotDevice(slot);
    this.ops.push(this.seq.op(device, draft.hlc, draft.type, draft.payload));
    this.clocks[slot === 0 ? 1 : 0].receive(draft.hlc, this.t);
    return this.seq.keyOfLast(device);
  }

  model(): ModelState {
    return stateFrom(this.ops, roster);
  }

  idea(
    slot: Slot,
    kind: Kind,
    name: string,
    fields: Partial<Record<FieldName, FieldValue>> = {},
  ): string {
    return this.send(slot, this.writers[slot].ideaCreate(this.tick(), kind, { name, ...fields }));
  }

  react(slot: Slot, idea: string, value: 'love' | 'fine' | 'not_for_me' | null): void {
    this.send(slot, this.writers[slot].reactionSet(this.tick(), idea, value));
  }

  start(
    slot: Slot,
    method: Method,
    options: string[],
    kind: Kind = 'eat',
    conditions: Conditions = {},
  ): string {
    return this.send(
      slot,
      this.drafts[slot].start(this.tick(), { kind, method, conditions, options }),
    );
  }

  /** Runs a decision action: `fn(drafts, model, nowMs)` builds the draft. */
  act(slot: Slot, fn: (d: DecisionDrafts, model: ModelState, now: number) => OpDraft): string {
    const now = this.tick();
    return this.send(slot, fn(this.drafts[slot], this.model(), now));
  }

  decision(d: string, now = this.t): DecisionState {
    const state = deriveDecisions(this.model(), now).states.get(d);
    if (!state) throw new Error('no such decision');
    return state;
  }
}

export { DEV_A, DEV_B };
