import type { Hlc } from './hlc';

/** The two partners. In stage 1a slot 0 is the creating phone and slot 1 the joining phone. */
export type Slot = 0 | 1;

export function otherSlot(slot: Slot): Slot {
  return slot === 0 ? 1 : 0;
}

/** 32 lowercase hex characters: the 16-byte device id. */
export type DeviceId = string;

/** Which partner a device belongs to. Unknown devices get `undefined` and their ops are ignored. */
export type Roster = (device: DeviceId) => Slot | undefined;

/**
 * An authenticated operation as the sync layer hands it to the core: signature,
 * counter chain and decryption have already been checked. `payload` is the
 * decoded JSON value. Each (device, counter) pair must always carry the same
 * content: the envelope layer stops a device that equivocates.
 */
export interface Op {
  device: DeviceId;
  counter: number;
  hlc: Hlc;
  type: number;
  payload: unknown;
}

/** The position of an op in the total order, and who wrote it. */
export interface Stamp {
  hlc: Hlc;
  device: DeviceId;
  counter: number;
  by: Slot;
}

const DEVICE_RE = /^[0-9a-f]{32}$/;
const OP_KEY_RE = /^[0-9a-f]{32}:[1-9][0-9]{0,15}$/;

export function isDeviceId(value: unknown): value is DeviceId {
  return typeof value === 'string' && DEVICE_RE.test(value);
}

/** The unique name of an op, and the id of anything that op creates. */
export function opKey(device: DeviceId, counter: number): string {
  return `${device}:${counter}`;
}

/** An op key: a device id and a counter from 1, small enough to be exact as a number. */
export function isOpKey(value: unknown): value is string {
  if (typeof value !== 'string' || !OP_KEY_RE.test(value)) return false;
  return Number.isSafeInteger(Number(value.slice(33)));
}

export function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function keyOf(op: Pick<Op, 'device' | 'counter'>): string {
  return opKey(op.device, op.counter);
}

/**
 * The total order on ops: hlc, then device id, then counter. Distinct ops
 * never compare equal, so every merge has exactly one winner. Negative when a
 * sorts before b.
 */
export function compareStamps(
  a: Pick<Stamp, 'hlc' | 'device' | 'counter'>,
  b: Pick<Stamp, 'hlc' | 'device' | 'counter'>,
): number {
  if (a.hlc !== b.hlc) return a.hlc < b.hlc ? -1 : 1;
  if (a.device !== b.device) return a.device < b.device ? -1 : 1;
  return a.counter - b.counter;
}

export function compareOps(a: Op, b: Op): number {
  return compareStamps(a, b);
}

/** UTF-8 byte length of a string, without needing TextEncoder. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}
