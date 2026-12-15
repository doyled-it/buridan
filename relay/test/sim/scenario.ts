// Shared steps of the pairing scenarios (pairing-sim.test.ts and pairing-sim-failures.test.ts):
// the test lifecycle, building the phones, and the common prefixes of a pairing (QR on screen,
// join locked, welcome sent, CONFIRM in). Each helper waits for what it needs with `eventually`
// and `advance`; none sleeps.

import { derivePairing, decodeQr } from '@buridan/core';
import type { InviterDriver, JoinerDriver } from '@buridan/core';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach } from 'vitest';
import { HOST, b64u, makeDevice } from '../fixtures';
import { joinFieldsFor, joinJson, jsonBytes } from '../client';
import { makePhone } from './phone';
import type { Phone } from './phone';
import { advance, eventually, quiesce, simNowMs, startSim, stopSim } from './world';

/** How often the joiner polls the join status (core's JOIN_POLL_MS). */
export const JOIN_POLL_MS = 2000;

let phones: Phone[] = [];

/** Registers the per-test setup and teardown of a scenario file. Call it at the top level. */
export function useSim(): void {
  beforeEach(() => startSim());
  afterEach(async () => {
    for (const p of phones) await p.stop();
    phones = [];
    stopSim();
  });
}

/**
 * A phone that is stopped when the test ends. `existing` builds the phone of an app that was
 * killed and started again: the same device keys and stored record.
 */
export function newPhone(name: string, existing?: Parameters<typeof makePhone>[2]): Phone {
  const p = makePhone(name, env, existing);
  phones.push(p);
  return p;
}

/** The inviter and joiner phones, the inviter's driver started, nothing on screen yet. */
export async function newCouple(tag: string) {
  const a = newPhone(`${tag}-alex`);
  const b = newPhone(`${tag}-sam`);
  const inviter: InviterDriver = await a.startInviter({ name: 'Alex' });
  const joiner: JoinerDriver = b.startJoiner({ name: 'Sam' });
  return { a, b, inviter, joiner, scanAt: 0 };
}
export type Couple = Awaited<ReturnType<typeof newCouple>>;

/**
 * A's app is killed and started again: the old driver stops, a new one is built over the same
 * keys and store, and `restart()` reloads the stored record. The couple's `inviter` is replaced.
 */
export async function restartInviter(c: Couple): Promise<InviterDriver> {
  await c.inviter.stop();
  c.inviter = await c.a.startInviter({ name: 'Alex' });
  await c.inviter.restart();
  return c.inviter;
}

/** A third phone with a joiner driver: someone else who holds the QR. */
export function newJoiner(name: string): { phone: Phone; joiner: JoinerDriver } {
  const phone = newPhone(name);
  return { phone, joiner: phone.startJoiner({ name }) };
}

/** A shows the QR. */
export async function showQr(c: Couple): Promise<void> {
  await c.inviter.start();
  await eventually(() => c.a.inviterLog.qrs.length === 1, 'the QR');
}

/** A shows the QR, B scans it, and A's Allow prompt for B is on screen (the lock is stored). */
export async function toLocked(c: Couple): Promise<void> {
  await showQr(c);
  c.scanAt = simNowMs();
  await c.joiner.scan(c.a.inviterLog.qrs[0]!.slice());
  await eventually(() => c.a.inviterLog.allow.length === 1, 'the Allow prompt');
}

/** As `toLocked`, then A taps Allow and the relay holds the welcome (B has not polled yet). */
export async function toAllowed(c: Couple): Promise<void> {
  await toLocked(c);
  await c.inviter.allow();
  await eventually(() => c.a.transport.calls.includes('putDecision'), 'the decision');
  await eventually(() => c.inviter.phase() === 'allowed', 'A allowed');
  await quiesce();
}

/**
 * Protocol 6.2 step 6: B shows "Paired with <inviter>" once its CONFIRM is accepted, which is what
 * A's human is asked to look for. Waits for it, so a caller that taps Yes next taps it only after
 * B showed it (without it the pairing cannot finish), and checks B has not shown the final screen.
 */
export async function expectConfirmingBeforeYes(c: Couple, inviterName = 'Alex'): Promise<void> {
  await eventually(() => c.b.joinerLog.confirming.length === 1, 'B shows Paired with the inviter');
  if (c.b.joinerLog.confirming[0] !== inviterName) {
    throw new Error(`B showed Paired with ${String(c.b.joinerLog.confirming[0])}`);
  }
  if (c.b.joinerLog.paired.length !== 0)
    throw new Error('B showed the final screen before the Yes');
}

/** As `toAllowed`, then B polls, opens the welcome and confirms, and A asks the yes/no question. */
export async function toYesNo(c: Couple): Promise<void> {
  await toAllowed(c);
  // B's first poll falls due one poll interval after it posted its join.
  await advance(c.scanAt + JOIN_POLL_MS - simNowMs());
  await eventually(() => c.a.inviterLog.yesno.length === 1, 'the Yes or No question');
  await expectConfirmingBeforeYes(c);
}

/** Yes, then both phones show that they are paired. */
export async function finishPairing(c: Couple): Promise<void> {
  await c.inviter.yes();
  await eventually(() => c.a.inviterLog.paired.length === 1, 'A paired');
  await advance(JOIN_POLL_MS);
  await eventually(() => c.b.joinerLog.paired.length === 1, 'B paired');
}

/** The couple id, the pairing secret and the join token a QR carries. */
export function qrParts(qr: Uint8Array): { coupleId: Uint8Array; s: Uint8Array; jt: Uint8Array } {
  const q = decodeQr(qr.slice());
  const p = derivePairing(q.s, q.coupleId);
  return { coupleId: q.coupleId, s: q.s, jt: p.jt };
}

/**
 * A join from someone who holds the QR secret, posted straight to the relay: a valid token and
 * valid-looking fields whose MAC and signature are garbage. `seed` picks the device.
 */
export async function postGarbageJoin(
  qr: Uint8Array,
  seed: number,
): Promise<{ status: number; error?: string }> {
  const { coupleId, jt } = qrParts(qr);
  const joiner = await makeDevice(seed, 1);
  const res = await exports.default.fetch(
    new Request(`https://${HOST}/v1/spaces/${b64u(coupleId)}/joins`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: joinJson(jt, joinFieldsFor(joiner, seed)),
    }),
  );
  const json = (await res.json()) as { error?: string };
  return { status: res.status, ...(json.error ? { error: json.error } : {}) };
}

/** A CONFIRM posted straight to the relay with the join's token, as its holder can. */
export async function postRawConfirm(
  qr: Uint8Array,
  joinId: Uint8Array,
  confirm: Uint8Array,
): Promise<{ status: number; error?: string }> {
  const { coupleId, jt } = qrParts(qr);
  const res = await exports.default.fetch(
    new Request(`https://${HOST}/v1/spaces/${b64u(coupleId)}/joins/${b64u(joinId)}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', jt: b64u(jt) },
      body: jsonBytes({ confirm: b64u(confirm) }).slice().buffer as ArrayBuffer,
    }),
  );
  const json = (await res.json()) as { error?: string };
  return { status: res.status, ...(json.error ? { error: json.error } : {}) };
}
