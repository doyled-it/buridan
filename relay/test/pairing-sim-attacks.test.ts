// Attack and fault scenarios of the two-phone simulation, part 2 (qr-pairing design, "Simulation"):
// forged and withheld welcomes, someone holding a photographed QR, replayed and reordered frames,
// a Yes after the relay's join expired, and B killed before its own write. The phones are real
// driver instances over the real relay Durable Object (sim/phone.ts). Each scenario asserts what
// the phones show and store AND what the relay holds, so a bug both phones share cannot hide
// behind symmetry. The relay does not verify welcomes (they are sealed to B), so for those the
// relay-side assertions say what it accepted and served, and B is the one that refuses.

import {
  JOIN_TTL_MS,
  JOIN_WAIT_MS,
  WELCOME_WAIT_MS,
  YESNO_TTL_MS,
  decodeQr,
  encodeDR,
  fpOf,
} from '@buridan/core';
import type { JoinStatus, RelayMessage } from '@buridan/core';
import { describe, expect, it, vi } from 'vitest';
import { HOST, NOW, authHeader, b64u, makeDevice, toHex } from './fixtures';
import { exports } from 'cloudflare:workers';
import { Attacker } from './sim/attacker';
import { PhoneSocket } from './sim/transport';
import {
  strangerDevice,
  tamperStatus,
  replaceDecision,
  welcomeBoundToOtherInviterId,
  welcomeCtx,
  welcomeFromStrangerInviter,
  welcomeOfAnotherPairing,
  welcomeSignedForAnotherJoiner,
} from './sim/forge';
import type { Forged } from './sim/forge';
import {
  JOIN_POLL_MS,
  finishPairing,
  newCouple,
  newPhone,
  postRawConfirm,
  showQr,
  toLocked,
  toYesNo,
  useSim,
} from './sim/scenario';
import type { Couple } from './sim/scenario';
import { advance, eventually, quiesce, simNowMs } from './sim/world';

useSim();
// Scenarios step a clock through minutes of polls, each step waiting for the phones to go quiet.
vi.setConfig({ testTimeout: 60000 });

const hex = (b: Uint8Array) => toHex(b);
const approved = (j: JoinStatus): j is Extract<JoinStatus, { status: 'approved' }> =>
  j.status === 'approved';

/** A frame as the relay would deliver it again: same values, buffers of its own. */
function again<T extends RelayMessage>(m: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) out[k] = v instanceof Uint8Array ? v.slice() : v;
  return out as T;
}

// ---- welcome attacks ----

/** A locks B's join, then taps Allow; the decision call goes out (through any hook installed). */
async function allowNow(c: Couple): Promise<void> {
  await c.inviter.allow();
  await eventually(() => c.a.transport.calls.includes('putDecision'), 'the decision');
  await eventually(() => c.inviter.phase() === 'allowed', 'A allowed');
  await quiesce();
}

/** B's first poll after the Allow falls due. */
async function bPolls(c: Couple): Promise<void> {
  await advance(c.scanAt + JOIN_POLL_MS - simNowMs());
}

/**
 * B refused the welcome: it shows start over, holds nothing (no record, no keys, no timers), sent
 * no CONFIRM and asked the relay to delete nothing. A was never asked the Yes or No question, and
 * the relay registered nobody. Then A's own window ends the pairing and the space goes.
 */
async function expectRefused(
  c: Couple,
  reason: string,
  welcomeCode: string | undefined,
): Promise<void> {
  const { a, b } = c;
  const relay = await a.relay();
  await eventually(() => b.joinerLog.startOver.length === 1, 'B starts over');
  await quiesce();
  expect(b.joinerLog.startOver).toEqual([[reason, welcomeCode]]);
  expect(b.joinerLog.paired).toEqual([]);
  expect(b.joinerLog.notices).toEqual([]);
  expect(c.joiner.phase()).toBe('idle');
  expect(await b.store.load()).toBeNull();
  await expect(b.keys.signPk()).rejects.toThrow();
  await expect(b.keys.kemSecret()).rejects.toThrow();
  expect(b.timer.pending()).toEqual([]);
  expect(b.transport.calls).not.toContain('postConfirm');
  expect(b.transport.calls).not.toContain('deleteWelcome');

  // The relay: B was never registered, nothing was confirmed, the pairing is still open.
  expect((await relay.devices()).map((d) => d.slot)).toEqual([0]);
  expect(await relay.pairedAt()).toBeNull();
  expect((await relay.joins())[0]).toMatchObject({ status: 'approved', hasConfirm: false });

  // A saw no CONFIRM: no question, no finalize, nothing sealed or queued.
  expect(c.inviter.phase()).toBe('allowed');
  expect(a.inviterLog.yesno).toEqual([]);
  expect(a.inviterLog.paired).toEqual([]);
  expect(a.transport.calls).not.toContain('finalize');
  expect(a.outbox.calls).toBe(0);
  expect(a.outbox.queued).toEqual([]);

  // Nobody can finish it, so A's window ends it: the old space is aborted and deleted.
  const oldRelay = await a.relay();
  const oldCouple = hex(await a.coupleId());
  await advance(YESNO_TTL_MS);
  await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
  expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
  expect(await oldRelay.ended()).toBe(true);
  expect(hex(await a.coupleId())).not.toBe(oldCouple);
  expect(a.outbox.calls).toBe(0);
  expect(a.transport.calls).not.toContain('finalize');
}

describe('welcome attacks: B refuses and starts over', () => {
  it('a withheld welcome ends B at WELCOME_WAIT', async () => {
    // The relay has approved, B's poll sees `approved`, but the welcome does not open: B's key
    // store is slow (Keys.kemSecret is held). WELCOME_WAIT counts from the approval B saw.
    const c = await newCouple('withheld');
    const { a, b } = c;
    await toLocked(c);
    await allowNow(c);
    const release = b.keys.holdKemSecret();
    await bPolls(c);
    await eventually(() => b.transport.joinStatuses.includes('approved'), 'the approval');
    await quiesce();
    const approvedAt = simNowMs();
    const aRelay = await a.relay();
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasWelcome: true });

    await advance(WELCOME_WAIT_MS - 1);
    expect(b.joinerLog.startOver).toEqual([]);
    expect(c.joiner.phase()).toBe('joining');
    await advance(1);
    expect(simNowMs()).toBe(approvedAt + WELCOME_WAIT_MS);
    // The timer's turn waits behind the held open; the key store answers late, and B gives up.
    release();
    await expectRefused(c, 'welcome_timeout', undefined);
    // The welcome stays on the relay until A's abort ends the join: B never deleted it.
    expect(b.transport.calls).not.toContain('deleteWelcome');
  });

  it('a welcome the relay never shows ends B at JOIN_WAIT', async () => {
    // A hostile relay answers every poll with `pending` although A approved at once.
    const c = await newCouple('hidden');
    const { a, b } = c;
    await toLocked(c);
    const tap = tamperStatus(b, () => ({ status: 'pending' }));
    await advance(10_000);
    await allowNow(c);
    const aRelay = await a.relay();
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasWelcome: true });

    await advance(JOIN_WAIT_MS - 10_000 - 1);
    expect(simNowMs()).toBe(c.scanAt + JOIN_WAIT_MS - 1);
    expect(c.joiner.phase()).toBe('joining');
    expect(b.joinerLog.startOver).toEqual([]);
    await advance(1);
    await eventually(() => b.joinerLog.startOver.length === 1, 'B gives up');
    expect(b.joinerLog.startOver).toEqual([['welcome_timeout', undefined]]);
    // The relay really had approved: B's polls were answered `approved` and hidden from it.
    expect(tap.real.some((j) => j.status === 'approved')).toBe(true);
    expect(new Set(tap.shown.map((j) => j.status))).toEqual(new Set(['pending']));
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasWelcome: true });
    expect(await b.store.load()).toBeNull();
    await expect(b.keys.signPk()).rejects.toThrow();
    expect(b.timer.pending()).toEqual([]);
    expect(b.transport.calls).not.toContain('postConfirm');
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
  });

  it("a welcome swapped for another pairing's welcome is refused", async () => {
    const c = await newCouple('swapped');
    const { a, b } = c;
    await toLocked(c);
    const forged: Forged = welcomeOfAnotherPairing();
    const decision = replaceDecision(a, forged);
    const status = tamperStatus(b, (j) => j);
    await allowNow(c);
    await bPolls(c);

    // The relay took the swapped welcome as it would any (it checks sizes only) and served it.
    expect(decision.asked).toHaveLength(1);
    expect(decision.answers).toEqual([{ ok: true }]);
    expect(hex(decision.asked[0]!.welcome ?? new Uint8Array())).not.toBe(hex(forged.welcome));
    const served = status.real.find(approved);
    expect(served && hex(served.welcome)).toBe(hex(forged.welcome));
    expect(served && hex(served.welcomeSig)).toBe(hex(forged.welcomeSig));
    expect(served && hex(served.inviterId)).toBe(hex(await a.deviceId()));
    await expectRefused(c, 'welcome_rejected', 'decrypt');
  });

  it('a welcome with the wrong inviter_id is refused', async () => {
    // A's roster DR and signature are real, but the welcome was sealed for another inviter id and
    // the relay is made to report that id so B can decrypt: the roster check then catches it.
    const c = await newCouple('wrongid');
    const { a, b } = c;
    await toLocked(c);
    const ctx = await welcomeCtx(c);
    const claimed = strangerDevice(0, 0x4001).dr.deviceId;
    const forged = welcomeBoundToOtherInviterId(ctx, claimed);
    const decision = replaceDecision(a, forged);
    const status = tamperStatus(b, (j) => (approved(j) ? { ...j, inviterId: claimed.slice() } : j));
    await allowNow(c);
    await bPolls(c);

    expect(decision.answers).toEqual([{ ok: true }]);
    // The honest relay served A's own id; the hostile one in between changed it.
    const real = status.real.find(approved);
    expect(real && hex(real.inviterId)).toBe(hex(await a.deviceId()));
    expect(real && hex(real.welcome)).toBe(hex(forged.welcome));
    await expectRefused(c, 'welcome_rejected', 'inviter_id');
  });

  it("a genuine welcome with another inviter_id from the relay is refused (AAD binds A's id)", async () => {
    const c = await newCouple('wrongid2');
    const { a, b } = c;
    await toLocked(c);
    const other = strangerDevice(0, 0x4002).dr.deviceId;
    const status = tamperStatus(b, (j) => (approved(j) ? { ...j, inviterId: other.slice() } : j));
    await allowNow(c);
    await bPolls(c);
    const real = status.real.find(approved);
    expect(real && hex(real.inviterId)).toBe(hex(await a.deviceId()));
    await expectRefused(c, 'welcome_rejected', 'decrypt');
  });

  it('a welcome whose DR does not hash to inviter_fp is refused', async () => {
    // A self-consistent welcome from another device, sealed to B and signed by that device. The
    // relay is made to report that device's id so B can decrypt; only the QR's fingerprint, which
    // B holds from the scan, tells it from A's.
    const c = await newCouple('wrongfp');
    const { a, b } = c;
    await toLocked(c);
    const ctx = await welcomeCtx(c);
    const stranger = welcomeFromStrangerInviter(ctx);
    const decision = replaceDecision(a, stranger);
    const status = tamperStatus(b, (j) =>
      approved(j) ? { ...j, inviterId: stranger.inviterId.slice() } : j,
    );
    await allowNow(c);
    await bPolls(c);

    expect(decision.answers).toEqual([{ ok: true }]);
    const real = status.real.find(approved);
    expect(real && hex(real.welcome)).toBe(hex(stranger.welcome));
    expect(real && hex(real.inviterId)).toBe(hex(await a.deviceId()));
    // The QR on A's screen carried FP(A's DR), not the stranger's.
    expect(hex(decodeQr(a.inviterLog.qrs[0]!.slice()).inviterFp)).not.toBe(
      hex(fpOf(encodeDR(stranger.inviterDr))),
    );
    expect(hex(decodeQr(a.inviterLog.qrs[0]!.slice()).inviterFp)).toBe(
      hex(fpOf(encodeDR(a.inviterDr()))),
    );
    await expectRefused(c, 'welcome_rejected', 'inviter_fp');
  });

  it('a welcome signed for another joiner is refused', async () => {
    const c = await newCouple('othersig');
    const { a, b } = c;
    await toLocked(c);
    const ctx = await welcomeCtx(c);
    const forged = welcomeSignedForAnotherJoiner(ctx);
    const decision = replaceDecision(a, forged);
    const status = tamperStatus(b, (j) => j);
    await allowNow(c);
    await bPolls(c);

    expect(decision.answers).toEqual([{ ok: true }]);
    const real = status.real.find(approved);
    expect(real && hex(real.welcome)).toBe(hex(forged.welcome));
    // The honest inviter id is served, the welcome opens, and only the signature fails.
    expect(real && hex(real.inviterId)).toBe(hex(await a.deviceId()));
    await expectRefused(c, 'welcome_rejected', 'welcome_sig');
  });
});

// ---- someone holding a photographed QR ----

/** A raw finalize call, as someone without A's key can make it. */
async function rawFinalize(
  coupleId: Uint8Array,
  joinId: Uint8Array,
  auth?: string,
): Promise<{ status: number; error?: string }> {
  const path = `/v1/spaces/${b64u(coupleId)}/joins/${b64u(joinId)}/finalize`;
  const res = await exports.default.fetch(
    new Request(`https://${HOST}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: '{}',
    }),
  );
  const json = (await res.json()) as { error?: string };
  return { status: res.status, ...(json.error ? { error: json.error } : {}) };
}

describe('a photographed QR', () => {
  it("lets an attacker post a join, A shows the attacker's name, and A's human taps No", async () => {
    // B's phone never scans (it is the one that was dropped); the attacker does, with the bytes.
    const c = await newCouple('photo');
    const { a } = c;
    await showQr(c);
    const qr = a.inviterLog.qrs[0]!.slice();
    const mallory = new Attacker(qr, 'Mallory', 0xa11ce);
    const posted = await mallory.join();
    expect(posted.status).toBe(202);
    await eventually(() => a.inviterLog.allow.length === 1, "the attacker's Allow prompt");
    await quiesce();

    // A verified a join that is valid in every field and shows the name the attacker chose.
    expect(a.inviterLog.allow).toEqual([['Mallory', 'Burner']]);
    expect(c.inviter.phase()).toBe('locked');
    const aRelay = await a.relay();
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'pending', hasWelcome: false });
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);

    // The human taps Allow (the mistake the next gate exists for). The attacker, who holds `s`
    // and its own KEM key, opens the welcome and builds a valid CONFIRM.
    await c.inviter.allow();
    await eventually(() => c.inviter.phase() === 'allowed', 'A allowed');
    await quiesce();
    const poll = await mallory.poll();
    expect(poll.json.status).toBe('approved');
    await mallory.openFrom(poll);
    const confirmed = await mallory.postConfirm(mallory.confirm());
    expect(confirmed.status).toBe(200);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    // The question names the attacker, so the human sees a stranger and the other phone shows
    // nothing like "Paired with Alex".
    expect(a.inviterLog.yesno).toEqual([['Mallory', 'Burner']]);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(a.transport.calls).not.toContain('finalize');
    expect(a.outbox.calls).toBe(0);

    // No: abort, wipe, delete the space, start over with a new couple_nonce.
    const oldCouple = hex(await a.coupleId());
    await c.inviter.no();
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(a.inviterLog.paired).toEqual([]);
    expect(hex(await a.coupleId())).not.toBe(oldCouple);
    expect(a.outbox.calls).toBe(0);
    expect(a.outbox.queued).toEqual([]);
    expect(a.transport.calls).not.toContain('finalize');
    expect(await aRelay.ended()).toBe(true);
    // The attacker's CK_1 opens nothing: the space it joined is gone and it was never registered.
    const after = await mallory.poll();
    expect(after.json.error).toBe('gone');
    const fresh = await a.relay();
    expect((await fresh.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await fresh.joinStatuses()).toEqual([]);
  });

  it('is stopped at the Allow prompt when the human taps Deny: the attacker gets no welcome', async () => {
    const c = await newCouple('photodeny');
    const { a } = c;
    await showQr(c);
    const mallory = new Attacker(a.inviterLog.qrs[0]!.slice(), 'Mallory', 0xa11cf);
    expect((await mallory.join()).status).toBe(202);
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    const oldRelay = await a.relay();
    const oldCouple = hex(await a.coupleId());

    await c.inviter.deny();
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect(hex(await a.coupleId())).not.toBe(oldCouple);
    // The relay never held a welcome for the attacker, and the space is gone.
    expect(await oldRelay.ended()).toBe(true);
    const poll = await mallory.poll();
    expect(poll.json.welcome).toBeUndefined();
    expect(poll.json.error).toBe('gone');
    expect(a.transport.calls).not.toContain('putDecision');
    expect(a.transport.calls).not.toContain('finalize');
  });

  it("cannot complete without the human's Allow and Yes", async () => {
    // Part 1: no Allow. The attacker has a join in, and nothing else it can do moves A.
    const c = await newCouple('photonotap');
    const { a } = c;
    await showQr(c);
    const qr = a.inviterLog.qrs[0]!.slice();
    const mallory = new Attacker(qr, 'Mallory', 0xa11d0);
    expect((await mallory.join()).status).toBe(202);
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    const aRelay = await a.relay();
    const joinId = mallory.joinId!;
    const coupleId = await a.coupleId();
    const record = await a.store.load();
    const commits = a.store.commits;

    // Pending: the poll carries no welcome, and a CONFIRM (any bytes) is refused by the relay.
    const poll = await mallory.poll();
    expect(poll.json).toEqual({ status: 'pending' });
    expect(await mallory.postConfirm(new Uint8Array(32).fill(5))).toMatchObject({
      status: 403,
      json: { error: 'forbidden' },
    });
    // Finalize needs A's signature. With none, and with a device the relay does not know, it
    // is refused, and the join is still pending afterwards.
    expect(await rawFinalize(coupleId, joinId)).toMatchObject({ status: 401 });
    const stranger = await makeDevice(0x77, 1);
    const auth = await authHeader(
      stranger,
      'POST',
      `/v1/spaces/${b64u(coupleId)}/joins/${b64u(joinId)}/finalize`,
      new TextEncoder().encode('{}'),
      BigInt(simNowMs()),
      HOST,
    );
    expect((await rawFinalize(coupleId, joinId, auth)).status).toBeGreaterThanOrEqual(401);
    expect(await aRelay.joinStatuses()).toEqual(['pending']);

    // Time passes with no tap, past the relay's join expiry: nothing is sealed, nobody joins.
    await advance(JOIN_TTL_MS);
    expect(await aRelay.runAlarm()).toBe(true);
    expect(await aRelay.joinStatuses()).toEqual(['expired']);
    expect(c.inviter.phase()).toBe('locked');
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.paired).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect(a.outbox.queued).toEqual([]);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await aRelay.pairedAt()).toBeNull();
    const late = await mallory.poll();
    expect(late.json).toEqual({ status: 'expired' });
  });

  it("cannot complete without the human's Yes even with a valid CONFIRM", async () => {
    // Part 2: the human tapped Allow by mistake, the attacker opens the welcome and sends a valid
    // CONFIRM. That only raises the question. Without Yes: no finalize, no CK_1 ops, no device_add.
    const c = await newCouple('photonoyes');
    const { a } = c;
    await showQr(c);
    const mallory = new Attacker(a.inviterLog.qrs[0]!.slice(), 'Mallory', 0xa11d1);
    expect((await mallory.join()).status).toBe(202);
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    await c.inviter.allow();
    await eventually(() => c.inviter.phase() === 'allowed', 'A allowed');
    await quiesce();
    const poll = await mallory.poll();
    await mallory.openFrom(poll);
    expect((await mallory.postConfirm(mallory.confirm())).status).toBe(200);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the question');
    const aRelay = await a.relay();
    const oldCouple = await a.coupleId();
    const asked = simNowMs();

    // The question stands. The attacker cannot answer it: finalize needs A's signature.
    expect(await rawFinalize(oldCouple, mallory.joinId!)).toMatchObject({ status: 401 });
    await advance(YESNO_TTL_MS - 1);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.transport.calls).not.toContain('finalize');
    expect(a.outbox.calls).toBe(0);
    expect(a.outbox.queued).toEqual([]);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await aRelay.pairedAt()).toBeNull();
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasConfirm: true });
    const stored = await a.store.load();
    expect(stored).toMatchObject({ phase: 'allowed', confirmed: true });

    // No tap: the window ends the pairing. Still no finalize, nothing queued, space discarded.
    await advance(1);
    expect(simNowMs()).toBe(asked + YESNO_TTL_MS);
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(a.inviterLog.paired).toEqual([]);
    expect(a.transport.calls).not.toContain('finalize');
    expect(a.outbox.calls).toBe(0);
    expect(a.outbox.queued).toEqual([]);
    expect(await aRelay.ended()).toBe(true);
    expect((await mallory.poll()).json.error).toBe('gone');
  });
});

// ---- replayed and reordered frames ----

describe('replayed and reordered pairing frames', () => {
  it('replayed pairing frames are ignored', async () => {
    const c = await newCouple('replay');
    const { a, b } = c;
    await toYesNo(c);
    const aRelay = await a.relay();
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_confirm']);
    const frames = a.transport.frames.map((f) => again(f));
    const record = await a.store.load();
    const commits = a.store.commits;
    const calls = [...a.transport.calls];
    const joinsBefore = await aRelay.joins();

    // While the question stands, the request and the CONFIRM arrive again, twice, in both orders.
    for (const f of [...frames, ...frames.slice().reverse()]) a.transport.injectFrame(again(f));
    await quiesce();
    expect(a.inviterLog.yesno).toHaveLength(1);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(calls);
    expect(await aRelay.joins()).toEqual(joinsBefore);

    // The relay does not forward the same CONFIRM again when B's retry reaches it, and it refuses
    // a different one: the first CONFIRM stays.
    const joinId = joinsBefore[0]!.joinId;
    const qr = a.inviterLog.qrs[0]!;
    const sameConfirm = frames.find((f) => f.t === 'join_confirm');
    if (sameConfirm?.t !== 'join_confirm') throw new Error('no confirm frame');
    expect(await postRawConfirm(qr, joinId, sameConfirm.confirm)).toEqual({ status: 200 });
    expect(await postRawConfirm(qr, joinId, new Uint8Array(32).fill(3))).toEqual({
      status: 409,
      error: 'used',
    });
    await quiesce();
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_confirm']);

    // Yes, and the pairing is final.
    await finishPairing(c);
    const final = await a.store.load();
    expect(final).toMatchObject({ phase: 'final', prePairingEnqueued: true });
    const finalCommits = a.store.commits;
    const finalCalls = [...a.transport.calls];
    expect(a.outbox.calls).toBe(1);
    // The device_add alone: A wrote nothing before pairing.
    expect(a.outbox.queued).toHaveLength(1);

    // After final, the same frames again change nothing: no prompt, no second finalize, no second
    // enqueue, no write.
    for (const f of frames) a.transport.injectFrame(again(f));
    await quiesce();
    expect(c.inviter.phase()).toBe('final');
    expect(a.inviterLog.yesno).toHaveLength(1);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.paired).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.store.commits).toBe(finalCommits);
    expect(await a.store.load()).toEqual(final);
    expect(a.transport.calls).toEqual(finalCalls);
    expect(a.transport.calls.filter((x) => x === 'finalize')).toHaveLength(1);
    expect(a.outbox.calls).toBe(1);
    // The device_add alone: A wrote nothing before pairing.
    expect(a.outbox.queued).toHaveLength(1);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    // Replayed frames on A's side never made B show "Paired with" again.
    expect(b.joinerLog.confirming).toEqual(['Alex']);
    expect(b.joinerLog.startOver).toEqual([]);
  });

  it('reordered pairing frames (confirm before join_verified) do not skip the Allow prompt', async () => {
    const c = await newCouple('reorder');
    const { a, b } = c;
    await showQr(c);
    const aRelay = await a.relay();
    // A is offline while B joins, so nothing A does follows the relay's order.
    await eventually(async () => (await aRelay.sockets()) === 1, 'A online');
    a.transport.dropStream({ hold: true });
    await eventually(async () => (await aRelay.sockets()) === 0, 'A offline');
    c.scanAt = simNowMs();
    await c.joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(async () => (await aRelay.joins()).length === 1, "B's join");
    await quiesce();
    const joinId = (await aRelay.joins())[0]!.joinId;
    const record = await a.store.load();
    const commits = a.store.commits;
    const calls = [...a.transport.calls];

    // Before the join reaches A (invite, no lock): a CONFIRM for it and the join as an extra.
    a.transport.injectFrame({
      t: 'join_confirm',
      joinId: joinId.slice(),
      confirm: new Uint8Array(32).fill(1),
    });
    a.transport.injectFrame({
      t: 'join_extra',
      joinId: joinId.slice(),
      drJoiner: new Uint8Array(1265).fill(2),
      nameNonce: new Uint8Array(24).fill(3),
      nameCt: new Uint8Array(40).fill(4),
      mac: new Uint8Array(32).fill(5),
      sigJoin: new Uint8Array(64).fill(6),
    });
    await quiesce();
    expect(a.inviterLog.allow).toEqual([]);
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('invite');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(calls);

    // A comes back: the relay resends the join, and only now does the Allow prompt appear, once.
    a.transport.resumeStream();
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    await quiesce();
    expect(c.inviter.phase()).toBe('locked');
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request']);

    // A CONFIRM now, before any Allow: the relay itself refuses it (the join is pending), and a
    // copy that reaches A anyway is ignored. No question, no decision, nothing queued.
    expect(await postRawConfirm(a.inviterLog.qrs[0]!, joinId, new Uint8Array(32).fill(1))).toEqual({
      status: 403,
      error: 'forbidden',
    });
    a.transport.injectFrame({
      t: 'join_confirm',
      joinId: joinId.slice(),
      confirm: new Uint8Array(32).fill(1),
    });
    await quiesce();
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('locked');
    expect(a.transport.calls).toEqual(calls);
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'pending', hasConfirm: false });
    expect(a.outbox.calls).toBe(0);

    // The pairing still needs the human, in order, and then completes.
    await c.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the question');
    await finishPairing(c);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(a.inviterLog.notices).toEqual([]);
  });
});

// ---- a Yes after the relay's join expired ----

describe('a Yes after the relay expired the join', () => {
  it("Yes after the relay's join expiry takes the No path", async () => {
    // Normally unreachable: JOIN_WAIT ends B's wait at 2 minutes, and QR_TTL + YESNO_TTL (confirm
    // window) + YESNO_TTL (Yes window) + WELCOME_WAIT fits inside JOIN_TTL. This scenario removes
    // that bound on purpose (B's own join_wait timer is cancelled, as if it never fired) and has
    // A tap Allow late, so the question is still open when the relay's join expires. The relay's
    // expiry is then the only thing that stops a Yes.
    const c = await newCouple('lateyes');
    const { a, b } = c;
    await toLocked(c);
    b.timer.cancel('join_wait');
    const aRelay = await a.relay();
    const oldCouple = await a.coupleId();
    expect((await aRelay.joins())[0]).toMatchObject({ expiresAt: NOW + JOIN_TTL_MS });

    // B polls a pending join for 8 minutes and 30 seconds, then A taps Allow.
    await advance(JOIN_TTL_MS - 90_000);
    expect(c.joiner.phase()).toBe('joining');
    await c.inviter.allow();
    await eventually(() => a.transport.calls.includes('putDecision'), 'the decision');
    await eventually(() => c.inviter.phase() === 'allowed', 'A allowed');
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    const asked = simNowMs();
    const yesDeadline = asked + YESNO_TTL_MS;
    expect(yesDeadline).toBeGreaterThan(NOW + JOIN_TTL_MS);
    expect(await aRelay.joinStatuses()).toEqual(['approved']);
    expect(b.joinerLog.startOver).toEqual([]);

    // The clock passes the relay's JOIN_TTL, inside A's own window. The relay expires the join
    // (its alarm), and B's next poll finds it out and starts over.
    await advance(NOW + JOIN_TTL_MS + 1000 - simNowMs());
    expect(simNowMs()).toBeLessThan(yesDeadline);
    expect(await aRelay.runAlarm()).toBe(true);
    expect(await aRelay.joinStatuses()).toEqual(['expired']);
    expect((await aRelay.joins())[0]).toMatchObject({ hasWelcome: false });
    expect(b.joinerLog.startOver).toEqual([['expired', undefined]]);
    expect(await b.store.load()).toBeNull();
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.transport.calls).not.toContain('finalize');

    // The human taps Yes. A asks the relay to finalize; the relay refuses (`expired`). A takes the
    // No path: notice, wipe, abort, delete the space, a new QR in a new space.
    await c.inviter.yes();
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    expect(a.transport.calls).toEqual([
      'createSpace',
      'putInvite',
      'putDecision',
      'finalize',
      'abort',
      'deleteSpace',
      'createSpace',
      'putInvite',
    ]);
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(a.inviterLog.paired).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect(a.outbox.queued).toEqual([]);
    expect(c.inviter.phase()).toBe('invite');
    const fresh = await a.store.load();
    expect(fresh).toMatchObject({ role: 'inviter', phase: 'invite' });
    expect(hex(await a.coupleId())).not.toBe(hex(oldCouple));

    // The relay: nobody was registered in the old space, and it is gone; the new one has only A.
    expect(await aRelay.ended()).toBe(true);
    const newRelay = await a.relay();
    expect((await newRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await newRelay.pairedAt()).toBeNull();
    expect(await newRelay.joinStatuses()).toEqual([]);
    expect(await newRelay.hasInvite()).toBe(true);
  });
});

describe('A taps No (rerun problem E)', () => {
  it('B is told A stopped the pairing, not that the code ran out', async () => {
    const c = await newCouple('tapsno');
    const { a, b } = c;
    await toYesNo(c);
    await c.inviter.no();
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.startOver.length === 1, 'B starts over');
    expect(b.joinerLog.startOver).toEqual([['aborted', undefined]]);
    expect(b.joinerLog.paired).toEqual([]);
  });
});

// ---- a Yes the relay accepts while its answer is lost ----

/**
 * A's finalize reaches the relay and is accepted, but the answer never comes back (the hung Yes
 * of the rerun). While `reachable` is false every later finalize fails before the relay too.
 */
function loseFinalizeAnswer(c: Couple, opts: { reachRelayFirst: boolean }) {
  const t = c.a.transport;
  const real = t.finalize.bind(t);
  const state = { reachable: false, first: true, asked: 0 };
  t.finalize = (async (r: Parameters<typeof real>[0]) => {
    state.asked += 1;
    if (state.reachable) return real(r);
    if (state.first && opts.reachRelayFirst) {
      state.first = false;
      await real(r);
    }
    throw new Error('network down');
  }) as typeof t.finalize;
  return state;
}

describe('a Yes whose finalize answer is lost (rerun problem D)', () => {
  it('A keeps asking past its Yes window, then both phones end paired', async () => {
    const c = await newCouple('hungyes');
    const { a, b } = c;
    await toYesNo(c);
    const net = loseFinalizeAnswer(c, { reachRelayFirst: true });

    void c.inviter.yes();
    await eventually(() => net.asked > 0, 'the first finalize');

    // The Yes window passes with the answer still missing: nothing is aborted or discarded.
    await advance(YESNO_TTL_MS + 10_000);
    expect(a.transport.calls).not.toContain('abort');
    expect(a.transport.calls).not.toContain('deleteSpace');
    expect(a.transport.calls.filter((x) => x === 'createSpace')).toHaveLength(1);
    expect(net.asked).toBeGreaterThan(3);
    expect(a.inviterLog.notices).toEqual(['still_trying']);
    expect(a.inviterLog.paired).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');

    // The relay answers again: A pairs, and B, which the relay had finalized, pairs too.
    net.reachable = true;
    await advance(20_000);
    await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.paired.length === 1, 'B paired');
    expect(c.inviter.phase()).toBe('final');
    expect(a.transport.calls).not.toContain('abort');
    expect(a.transport.calls).not.toContain('deleteSpace');
    expect(a.outbox.calls).toBe(1);
    expect(await (await a.relay()).ended()).toBe(false);
  });

  it('Cancel while the answer is missing and the relay had finalized ends both as paired', async () => {
    const c = await newCouple('hungcancel1');
    const { a, b } = c;
    await toYesNo(c);
    const net = loseFinalizeAnswer(c, { reachRelayFirst: true });

    void c.inviter.yes();
    await eventually(() => net.asked > 0, 'the first finalize');
    await advance(5000);

    // The abort is refused as `used`: the join is final, so A is paired, not cancelled.
    await c.inviter.cancel();
    await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
    expect(c.inviter.phase()).toBe('final');
    expect(a.transport.calls).toContain('abort');
    expect(a.transport.calls).not.toContain('deleteSpace');
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.paired.length === 1, 'B paired');
    expect(await (await a.relay()).ended()).toBe(false);
  });

  it('Cancel while the answer is missing and the relay never saw the finalize ends both as not paired', async () => {
    const c = await newCouple('hungcancel2');
    const { a, b } = c;
    await toYesNo(c);
    const net = loseFinalizeAnswer(c, { reachRelayFirst: false });

    void c.inviter.yes();
    await eventually(() => net.asked > 0, 'the first finalize');
    await advance(5000);

    const oldRelay = await a.relay();
    await c.inviter.cancel();
    await eventually(() => c.inviter.phase() === 'idle', 'A cancelled');
    expect(a.inviterLog.paired).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect(await oldRelay.ended()).toBe(true);
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.startOver.length === 1, 'B starts over');
    expect(b.joinerLog.paired).toEqual([]);
  });
});

// ---- B killed between finalize and its own write ----

/**
 * A pairing up to the Yes question, with B's write of the final record set to never finish: when
 * B's driver starts it, the app is killed. Then A taps Yes. Returns after A is final, B is a
 * registered device on the relay, and B's phone is dead with only its joining record stored.
 */
async function killBBeforeItsWrite(tag: string) {
  const c = await newCouple(tag);
  const { a, b } = c;
  await toYesNo(c);

  let started = false;
  const realCommit = b.store.commit.bind(b.store);
  b.store.commit = (batch) => {
    const rec = batch.pairing;
    if (!started && rec?.role === 'joiner' && rec.phase === 'final') {
      started = true;
      return new Promise<void>(() => undefined); // the process dies here
    }
    return realCommit(batch);
  };

  await c.inviter.yes();
  await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
  await advance(JOIN_POLL_MS);
  await eventually(() => started, "B's write of the final record");
  await quiesce();
  b.kill();
  return c;
}

describe('B killed between finalize and its own write', () => {
  /** What A, the relay and B's disk hold once B died (the known limit of the design). */
  async function expectKnownLimitState(c: Couple) {
    const { a, b } = c;
    const aRelay = await a.relay();
    // A is done and its pre-pairing ops are queued under CK_1.
    expect(await a.store.load()).toMatchObject({ phase: 'final', prePairingEnqueued: true });
    expect(a.inviterLog.paired).toEqual([['Sam', 'Pixel 9']]);
    expect(a.outbox.calls).toBe(1);
    // The device_add alone: A wrote nothing before pairing.
    expect(a.outbox.queued).toHaveLength(1);
    // The relay registered B: slot 1, B's own device id, paired, the join final.
    const devices = await aRelay.devices();
    expect(devices.map((d) => d.slot)).toEqual([0, 1]);
    expect(hex(devices[1]!.deviceId)).toBe(hex(await b.deviceId()));
    expect(await aRelay.pairedAt()).not.toBeNull();
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    // B never wrote the final record and never told the human "paired".
    expect(b.joinerLog.paired).toEqual([]);
    expect(b.joinerLog.startOver).toEqual([]);
    expect(await b.store.load()).toMatchObject({ role: 'joiner', phase: 'joining' });
    return aRelay;
  }

  /** A fresh app over B's keys and store, and its driver. */
  function restartedB(c: Couple) {
    const phone = newPhone('sam-again', { keys: c.b.keys, store: c.b.store });
    return { phone, joiner: phone.startJoiner({ name: 'Sam' }) };
  }

  /** B pairs with a new inviter in a new space, from nothing. */
  async function pairAgain(
    c: Couple,
    nb: ReturnType<typeof restartedB>,
    oldCouple: Uint8Array,
    tag: string,
  ) {
    // A name per test: the phones' randomness is seeded by name, and the relay keeps its spaces.
    const a2 = newPhone(`${tag}-alex-two`);
    const inviter2 = await a2.startInviter({ name: 'Alex' });
    const c2: Couple = { a: a2, b: nb.phone, inviter: inviter2, joiner: nb.joiner, scanAt: 0 };
    await toYesNo(c2);
    await finishPairing(c2);
    expect(nb.phone.joinerLog.paired).toEqual(['Alex']);
    expect(nb.phone.joinerLog.startOver).toHaveLength(1);
    const final = await nb.phone.paired();
    expect(hex(final.coupleId)).not.toBe(hex(oldCouple));
    expect(hex(final.coupleId)).toBe(hex(await a2.coupleId()));
    const relay2 = await a2.relay();
    expect((await relay2.devices()).map((d) => d.slot)).toEqual([0, 1]);
    expect(hex((await relay2.devices())[1]!.deviceId)).toBe(hex(await nb.phone.deviceId()));
    expect(await relay2.joinStatuses()).toEqual(['final']);
    // The other pairing's phone is untouched by this one.
    expect(c.a.inviterLog.paired).toHaveLength(1);
  }

  it('B killed between finalize and its own write: B restarts, shows start over (the known limit), leave and start over works', async () => {
    const c = await killBBeforeItsWrite('killed');
    const { a } = c;
    const aRelay = await expectKnownLimitState(c);
    const oldCouple = await a.coupleId();

    // B's app starts again over the same keys and store: its record can only say start over.
    const nb = restartedB(c);
    await nb.joiner.restart();
    expect(nb.phone.joinerLog.startOver).toEqual([['restart', undefined]]);
    expect(nb.phone.joinerLog.paired).toEqual([]);
    expect(nb.joiner.phase()).toBe('idle');
    expect(await nb.phone.store.load()).toBeNull();
    // The restart discarded the device keys, so B can no longer sign for the space it is in: its
    // registration on the relay stays (the ghost). This is the known limit.
    await expect(nb.phone.keys.signPk()).rejects.toThrow();
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);

    // Leave: the one party that can still sign for the space, A, deletes it. A's own record stays.
    await a.transport.deleteSpace({ coupleId: oldCouple, deletedAtMs: BigInt(simNowMs()) });
    expect(await aRelay.ended()).toBe(true);
    await quiesce();
    expect(c.inviter.phase()).toBe('final');
    expect(a.inviterLog.notices).toEqual([]);
    expect(await a.store.load()).toMatchObject({ phase: 'final' });

    // Start over: B has no state left from the failed pairing and pairs in a new space.
    await pairAgain(c, nb, oldCouple, 'killed');
  });

  it('B killed between finalize and its own write: B can leave with its own key before it starts over', async () => {
    const c = await killBBeforeItsWrite('killed-leave');
    const { a } = c;
    const aRelay = await expectKnownLimitState(c);
    const oldCouple = await a.coupleId();
    const nb = restartedB(c);

    // The stored joining record names the space; B's device key is still there, so B can leave.
    const rec = await nb.phone.store.load();
    if (rec?.role !== 'joiner' || rec.phase !== 'joining') throw new Error('state');
    expect(hex(rec.coupleId)).toBe(hex(oldCouple));
    const left = await nb.phone.transport.deleteSpace({
      coupleId: rec.coupleId,
      deletedAtMs: BigInt(simNowMs()),
    });
    expect(left).toEqual({ ok: true });
    expect(await aRelay.ended()).toBe(true);
    await expect(PhoneSocket.open(b64u(oldCouple))).rejects.toMatchObject({ code: 'gone' });
    // A saw the space go and keeps its own final record: leaving is the app's decision.
    await quiesce();
    expect(c.inviter.phase()).toBe('final');
    expect(a.inviterLog.notices).toEqual([]);
    expect(await a.store.load()).toMatchObject({ phase: 'final' });

    // Then start over: the restart wipes the joining record and keys, and a new pairing works.
    await nb.joiner.restart();
    expect(nb.phone.joinerLog.startOver).toEqual([['restart', undefined]]);
    expect(await nb.phone.store.load()).toBeNull();
    await pairAgain(c, nb, oldCouple, 'killed-leave');
  });
});
