import fc from 'fast-check';
import { KINDS, OP, hlcPack, opKey, type Op, type Roster, type Slot } from '../src';

export const DEV_A = 'a'.repeat(32);
export const DEV_B = 'b'.repeat(32);
export const DEV_X = 'c'.repeat(32);
export const DEVICES = [DEV_A, DEV_B] as const;

export const roster: Roster = (device) => (device === DEV_A ? 0 : device === DEV_B ? 1 : undefined);

export function slotDevice(slot: Slot): string {
  return slot === 0 ? DEV_A : DEV_B;
}

/** A tiny sequencer: hands out counters per device like the sync layer does. */
export class Sequencer {
  private readonly next = new Map<string, number>();

  op(device: string, hlc: bigint, type: number, payload: unknown): Op {
    const counter = (this.next.get(device) ?? 0) + 1;
    this.next.set(device, counter);
    return { device, counter, hlc, type, payload };
  }

  keyOfLast(device: string): string {
    return opKey(device, this.next.get(device) as number);
  }
}

export const at = (ms: number, logical = 0): bigint => hlcPack(ms, logical);

// ---------------------------------------------------------------------------
// Random op sets. The hlc values come from a tiny range so ties and
// back-dated writes are common, which is what the merge rules must survive.
// ---------------------------------------------------------------------------

const FIELD_CHOICES: [string, unknown[]][] = [
  ['name', ['Pizza', 'Tacos', 'Hike', 'Dune']],
  ['cost', ['free', '$', '$$', '$$$']],
  ['notes', [null, 'ask first', 'closed Mondays']],
  ['how', ['cook', 'order_in', 'go_out']],
  ['energy', ['low', 'some', 'lots']],
  ['genre', [null, 'comedy']],
];

const intentArb = fc.record({
  dev: fc.constantFrom(0, 1) as fc.Arbitrary<Slot>,
  ms: fc.integer({ min: 1, max: 6 }),
  logical: fc.integer({ min: 0, max: 1 }),
  pick: fc.nat(1000),
  pick2: fc.nat(1000),
  action: fc.constantFrom(
    'create',
    'create',
    'edit',
    'edit',
    'delete',
    'restore',
    'label_add',
    'label_add',
    'label_remove',
    'reaction',
    'reaction',
    'label_create',
    'label_edit',
    'setting',
    'preset_create',
    'preset_edit',
    'history_add',
    'history_void',
    'decision_start',
    'decision_event',
    'private',
    'junk',
    'stranger',
    'future_remove',
    'odd_decision',
    'far_hlc',
  ),
});

type Intent = typeof intentArb extends fc.Arbitrary<infer T> ? T : never;

/** Turns intents into a coherent op set: edits point at ideas created earlier in the list. */
export function materialize(intents: Intent[]): Op[] {
  const seq = new Sequencer();
  const ops: Op[] = [];
  const ideas: string[] = [];
  const customLabels: string[] = [];
  const presets: string[] = [];
  const history: string[] = [];
  const decisions: string[] = [];
  const labelAdds = new Map<string, string[]>();
  const starters = ['std:just-us', 'std:alcohol', 'std:date-night'];

  const push = (
    device: string,
    intent: { ms: number; logical: number },
    type: number,
    payload: unknown,
  ) => {
    const op = seq.op(device, at(intent.ms, intent.logical), type, payload);
    ops.push(op);
    return op;
  };
  const choose = <T>(list: readonly T[], n: number): T | undefined => list[n % list.length];

  for (const intent of intents) {
    const device = slotDevice(intent.dev);
    const idea = choose(ideas, intent.pick);
    const label = choose([...starters, ...customLabels], intent.pick2) as string;
    switch (intent.action) {
      case 'create': {
        const kind = KINDS[intent.pick % KINDS.length] as string;
        const [, names] = FIELD_CHOICES[0] as [string, unknown[]];
        const op = push(device, intent, OP.IDEA_CREATE, {
          kind,
          fields: { name: choose(names, intent.pick2) },
        });
        ideas.push(opKey(op.device, op.counter));
        break;
      }
      case 'edit': {
        if (!idea) break;
        const [field, values] = choose(FIELD_CHOICES, intent.pick2) as [string, unknown[]];
        push(device, intent, OP.IDEA_EDIT, {
          idea,
          fields: { [field]: choose(values, intent.pick) },
        });
        break;
      }
      case 'delete':
      case 'restore':
        if (idea) {
          push(device, intent, intent.action === 'delete' ? OP.IDEA_DELETE : OP.IDEA_RESTORE, {
            idea,
          });
        }
        break;
      case 'label_add': {
        if (!idea) break;
        const op = push(device, intent, OP.LABEL_ADD, { idea, label });
        const k = `${idea}|${label}`;
        labelAdds.set(k, [...(labelAdds.get(k) ?? []), opKey(op.device, op.counter)]);
        break;
      }
      case 'label_remove': {
        if (!idea) break;
        const adds = labelAdds.get(`${idea}|${label}`) ?? [];
        const observed = adds.filter((_, i) => (intent.pick + i) % 2 === 0);
        push(device, intent, OP.LABEL_REMOVE, { idea, label, observed });
        break;
      }
      case 'reaction': {
        if (!idea) break;
        const value = [null, 'love', 'fine', 'not_for_me'][intent.pick2 % 4];
        push(device, intent, OP.REACTION_SET, { idea, value });
        break;
      }
      case 'label_create': {
        const op = push(device, intent, OP.LABEL_CREATE, { name: `L${intent.pick % 3}` });
        customLabels.push(opKey(op.device, op.counter));
        break;
      }
      case 'label_edit':
        push(device, intent, OP.LABEL_EDIT, {
          label,
          ...(intent.pick % 2 === 0
            ? { name: `N${intent.pick2 % 3}` }
            : { removed: intent.pick2 % 2 === 0 }),
        });
        break;
      case 'setting':
        push(device, intent, OP.SETTING_SET, {
          key: 'defaultOptionCount',
          value: 2 + (intent.pick % 9),
        });
        break;
      case 'preset_create': {
        const op = push(device, intent, OP.PRESET_CREATE, {
          name: `P${intent.pick % 3}`,
          conditions: { kind: 'eat', place: intent.pick2 % 2 === 0 ? 'home' : 'out' },
        });
        presets.push(opKey(op.device, op.counter));
        break;
      }
      case 'preset_edit': {
        const preset = choose(presets, intent.pick);
        if (preset)
          push(device, intent, OP.PRESET_EDIT, { preset, deleted: intent.pick2 % 2 === 0 });
        break;
      }
      case 'history_add': {
        if (!idea) break;
        const op = push(device, intent, OP.HISTORY_ADD, {
          idea,
          name: 'Pizza',
          kind: 'eat',
          date: `2026-12-0${1 + (intent.pick % 9)}`,
          ...(intent.pick2 % 3 === 0 && decisions.length > 0
            ? { decision: choose(decisions, intent.pick) }
            : {}),
        });
        history.push(opKey(op.device, op.counter));
        break;
      }
      case 'history_void': {
        const entry = choose(history, intent.pick);
        if (entry) push(device, intent, OP.HISTORY_VOID, { entry, voided: intent.pick2 % 2 === 0 });
        break;
      }
      case 'decision_start': {
        const op = push(device, intent, OP.DECISION_START, { kind: 'eat', n: intent.pick });
        decisions.push(opKey(op.device, op.counter));
        break;
      }
      case 'decision_event': {
        const d = choose(decisions, intent.pick);
        if (d)
          push(device, intent, OP.DECISION_EVENT_FIRST + (intent.pick2 % 4), {
            d,
            x: intent.pick2,
          });
        break;
      }
      case 'future_remove': {
        if (!idea) break;
        // Names an add key nobody has written yet, on either device.
        const ghost = `${slotDevice((intent.pick2 % 2) as Slot)}:${900 + (intent.pick % 50)}`;
        push(device, intent, OP.LABEL_REMOVE, { idea, label, observed: [ghost] });
        break;
      }
      case 'odd_decision': {
        const d = choose(decisions, intent.pick);
        if (!d) break;
        // A body with a key called __proto__, as JSON.parse produces it.
        const body = JSON.parse(
          `{"d":"${d}","__proto__":{"x":${intent.pick2}},"y":[${intent.pick}]}`,
        ) as unknown;
        push(device, intent, OP.DECISION_EVENT_FIRST + 5, body);
        break;
      }
      case 'far_hlc': {
        if (!idea) break;
        // A clock far in the future: it must still merge the same way everywhere.
        const op = seq.op(device, at(2 ** 46 + intent.pick, intent.logical), OP.IDEA_EDIT, {
          idea,
          fields: { name: `Far${intent.pick2 % 3}` },
        });
        ops.push(op);
        break;
      }
      case 'private':
        push(device, intent, OP.PRIVATE_FIRST + (intent.pick % 3), { anything: intent.pick });
        break;
      case 'junk':
        push(device, intent, OP.IDEA_EDIT, { idea: 'not-a-key', fields: { name: 5 } });
        break;
      case 'stranger':
        push(DEV_X, intent, OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'Intruder' } });
        break;
    }
  }
  return ops;
}

export const opSetArb = fc.array(intentArb, { minLength: 0, maxLength: 40 }).map(materialize);

/** An op set and several arrangements of it: shuffled, with duplicates sprinkled in. */
export const arrangementsArb = opSetArb.chain((ops) =>
  fc.tuple(
    fc.constant(ops),
    fc.shuffledSubarray(ops, { minLength: ops.length, maxLength: ops.length }),
    fc.shuffledSubarray(ops, { minLength: ops.length, maxLength: ops.length }),
    fc.array(fc.nat(Math.max(ops.length - 1, 0)), { maxLength: 15 }),
  ),
);
