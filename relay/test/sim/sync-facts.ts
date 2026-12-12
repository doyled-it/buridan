// Helpers the sync simulation scenarios share (sync-sim.test.ts, sync-sim-attacks.test.ts): the
// small writes, and the two checks every scenario ends with. `relayFacts` reads what the RELAY
// holds and `expectDisk` what a PHONE holds, so a bug both phones share cannot hide behind symmetry.

import type { DraftWriter, WriteResult } from '@buridan/core';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { b64u, toHex } from '../fixtures';
import type { SimEnv } from './phone';
import type { SyncCouple, SyncPhone } from './sync-phone';
import { advance } from './world';

export const idea = (name: string) => (w: DraftWriter, now: number) =>
  w.ideaCreate(now, 'eat', { name });
export const rename = (id: string, name: string) => (w: DraftWriter, now: number) =>
  w.ideaEdit(now, id, { name });
export const react = (id: string, value: 'love' | 'fine') => (w: DraftWriter, now: number) =>
  w.reactionSet(now, id, value);

/** A write that must have been saved: its counter. */
export function saved(r: WriteResult): bigint {
  if (!r.ok) throw new Error(`write refused: ${r.reason}`);
  return r.counter;
}

/** What the relay holds, checked for the shape every honest run must have. */
export async function relayFacts(c: SyncCouple) {
  const relay = await c.a.relay();
  const aHex = await c.a.deviceHex();
  const bHex = await c.b.deviceHex();
  // Two registered devices, A in slot 0 and B in slot 1, and nobody else.
  expect((await relay.devices()).map((d) => [d.slot, toHex(d.deviceId)])).toEqual([
    [0, aHex],
    [1, bHex],
  ]);
  const log = await relay.opLog();
  const head = await relay.headSeq();
  const count = await relay.opCount();
  // The log is gapless (seq 1..n) and each author's counters are 1, 2, 3 ... in seq order: no op
  // was lost, none was stored twice.
  expect(head).toBe(count);
  expect(log.map((o) => o.seq)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  const next: Record<string, number> = {};
  for (const o of log) {
    next[o.device] = (next[o.device] ?? 0) + 1;
    expect(o.counter).toBe(next[o.device]);
  }
  expect(await relay.lastCounters()).toEqual({ [aHex]: next[aHex] ?? 0, [bHex]: next[bHex] ?? 0 });
  return {
    relay,
    head,
    count,
    log,
    aHex,
    bHex,
    last: { [aHex]: next[aHex] ?? 0, [bHex]: next[bHex] ?? 0 },
  };
}

/**
 * The disk of a phone after a settled run: nothing waits in the outbox, the log is one entry per
 * (author, counter) in apply order, and the cursor is at the relay's head.
 */
export async function expectDisk(p: SyncPhone, count: number) {
  const disk = await p.disk();
  expect(disk?.outbox).toEqual([]);
  expect(disk?.ops.map((o) => o.order)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  const keys = disk?.ops.map((o) => `${o.device}:${o.counter}`) ?? [];
  expect(new Set(keys).size).toBe(keys.length);
  expect(disk?.since).toBe(BigInt(count));
  return disk;
}

/**
 * Every wire the relay holds, keyed by "author:counter" (lowercase hex author). Seq order is not
 * part of the key: a restored log may number the same ops differently.
 */
export async function wiresByOp(c: SyncCouple): Promise<Map<string, string>> {
  const relay = await c.a.relay();
  const log = await relay.opLog();
  const envs = await relay.envs();
  const out = new Map<string, string>();
  log.forEach((o, i) => out.set(`${o.device}:${o.counter}`, toHex(envs[i] ?? new Uint8Array())));
  return out;
}

/**
 * The relay loses its newest ops: every op above `toSeq` is gone, and each device's last counter
 * and last seq go back to what the remaining log shows (a restore from an older backup). With
 * `toSeq` 0 the log is empty and both counters are 0 (a reset). The phones are not told.
 */
export async function rollbackRelay(c: SyncCouple, toSeq: number): Promise<void> {
  const coupleId = await c.a.phone.coupleId();
  const stub = (env as unknown as SimEnv).SPACE.getByName(b64u(coupleId));
  await runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql;
    sql.exec('DELETE FROM ops WHERE seq > ?', toSeq);
    sql.exec(
      `UPDATE devices SET
         last_counter = COALESCE((SELECT MAX(counter) FROM ops WHERE ops.device_id = devices.device_id), 0),
         last_seq = COALESCE((SELECT MAX(seq) FROM ops WHERE ops.device_id = devices.device_id), 0)`,
    );
  });
}

/**
 * Moves the shared clock in small steps until `done` holds (reconnect backoffs, never the long
 * gap or echo timers), or fails after `max` steps. The clock only moves when a step is needed.
 */
export async function healBy(
  done: () => boolean | Promise<boolean>,
  what: string,
  stepMs = 1500,
  max = 10,
): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await done()) return;
    await advance(stepMs);
  }
  if (!(await done())) throw new Error(`did not heal: ${what}`);
}

/** The codes of the notices a phone's screens were shown over its whole life. */
export const shown = (p: SyncPhone): string[] => p.log.notices.map((n) => n.code);
