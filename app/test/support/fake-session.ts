// A fake AppSession for the ideas tests: a real DraftWriter, the real applyOp and a two-device
// roster. Counters are assigned per device the way the sync layer does. No relay, no store.

import { DraftWriter, HlcClock, applyOp, createState } from '@buridan/core';
import type { ModelState, Op, OpDraft, Roster, Slot } from '@buridan/core';
import type { AppWriteResult, BootState, Mode } from '../../src/runtime/app-session';
import type { AppSessionPort } from '../../src/ideas/session';

export const SELF_DEVICE = 'a1'.repeat(16);
export const PARTNER_DEVICE = 'b2'.repeat(16);

export interface FakeOptions {
  mode?: Mode;
  boot?: BootState;
  slot?: Slot;
  partnerName?: string;
  selfName?: string;
}

export interface FakeSession extends AppSessionPort {
  /** The next write returns this and applies nothing (a failed or unconfirmed write). */
  script(outcome: AppWriteResult): void;
  /** Every draft passed to `write`, in order, scripted or not. */
  readonly writes: OpDraft[];
  /** Applies drafts as the other device (its own counters, no entry in `writes`) and notifies once. */
  partnerWrites(build: (w: DraftWriter) => OpDraft[]): void;
  setMode(mode: Mode, boot?: BootState): void;
}

export function createFakeSession(o: FakeOptions = {}): FakeSession {
  let mode: Mode = o.mode ?? 'solo';
  let boot: BootState = o.boot ?? 'normal';
  const slot: Slot = o.slot ?? 0;
  const selfName = o.selfName ?? 'Sam';
  const partnerName = o.partnerName ?? null;
  const model: ModelState = createState();
  const roster: Roster = (device) =>
    device === SELF_DEVICE ? slot : device === PARTNER_DEVICE ? ((1 - slot) as Slot) : undefined;
  const selfClock = new HlcClock(0n);
  const partnerClock = new HlcClock(0n);
  const counters = new Map<string, number>();
  const listeners = new Set<() => void>();
  const writes: OpDraft[] = [];
  let scripted: AppWriteResult | null = null;
  let now = 1_700_000_000_000n;

  const notify = (): void => {
    for (const l of [...listeners]) l();
  };

  function apply(device: string, draft: OpDraft): number {
    const counter = (counters.get(device) ?? 0) + 1;
    counters.set(device, counter);
    const op: Op = {
      device,
      counter,
      hlc: draft.hlc,
      type: draft.type,
      payload: draft.payload,
    };
    const outcome = applyOp(model, op, roster);
    if (outcome.status !== 'applied') {
      throw new Error(`fake session: op not applied (${JSON.stringify(outcome)})`);
    }
    return counter;
  }

  return {
    get mode() {
      return mode;
    },
    get boot() {
      return boot;
    },
    model: () => model,
    self: () => ({ deviceId: SELF_DEVICE, name: selfName }),
    slot: () => slot,
    partner: () =>
      mode === 'paired' || partnerName !== null
        ? { deviceId: PARTNER_DEVICE, name: partnerName ?? '' }
        : null,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    drafts: () => new DraftWriter(selfClock),
    nowMs: () => {
      now += 1n;
      return now;
    },
    createIdentity: () => Promise.resolve(),
    write(draft) {
      writes.push(draft);
      if (scripted !== null) {
        const r = scripted;
        scripted = null;
        return Promise.resolve(r);
      }
      if ((mode !== 'solo' && mode !== 'paired') || boot !== 'normal') {
        return Promise.resolve({ ok: false, reason: 'read_only' });
      }
      const counter = apply(SELF_DEVICE, draft);
      notify();
      return Promise.resolve({ ok: true, counter: BigInt(counter) });
    },
    script(outcome) {
      scripted = outcome;
    },
    writes,
    partnerWrites(build) {
      for (const draft of build(new DraftWriter(partnerClock))) apply(PARTNER_DEVICE, draft);
      notify();
    },
    setMode(next, nextBoot) {
      mode = next;
      if (nextBoot !== undefined) boot = nextBoot;
      notify();
    },
  };
}
