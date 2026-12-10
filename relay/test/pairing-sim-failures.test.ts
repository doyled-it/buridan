// Failure scenarios of the two-phone simulation, part 1 (qr-pairing design, "Simulation"): time
// (no tap, YESNO_TTL, QR expiry), second and garbage joiners, restarts and dropped sockets. The
// phones are real driver instances over the real relay Durable Object (sim/phone.ts); time is the
// relay's test clock, moved only by `advance`. Every scenario asserts what the phones show and
// store AND what the relay holds (status codes, join rows, devices, tombstone, alarm), so a bug
// both phones share cannot hide behind symmetry.

import {
  JOIN_TTL_MS,
  JOIN_WAIT_MS,
  QR_TTL_MS,
  YESNO_TTL_MS,
  coupleIdOf,
  decodeQr,
} from '@buridan/core';
import { describe, expect, it, vi } from 'vitest';
import { NOW, b64u, toHex } from './fixtures';
import { PhoneSocket } from './sim/transport';
import {
  JOIN_POLL_MS,
  newCouple,
  finishPairing,
  newJoiner,
  postGarbageJoin,
  postRawConfirm,
  restartInviter,
  showQr,
  toAllowed,
  toLocked,
  toYesNo,
  useSim,
} from './sim/scenario';
import { advance, eventually, quiesce, simNowMs } from './sim/world';
import type { RelayMessage } from '@buridan/core';

useSim();
// Scenarios step a clock through minutes of polls, each step waiting for the phones to go quiet.
vi.setConfig({ testTimeout: 30000 });

const hex = (b: Uint8Array) => toHex(b);

describe('no tap and expiry', () => {
  it("no tap: B gives up at JOIN_WAIT and A's Allow prompt stays until the human acts (known limit)", async () => {
    const c = await newCouple('notap');
    const { a, b } = c;
    await toLocked(c);
    const coupleId = await a.coupleId();
    const aRelay = await a.relay();
    const joinId = (await aRelay.joins())[0]!.joinId;
    const lockedRecord = await a.store.load();
    const commits = a.store.commits;

    // Inside the window nothing changes: B keeps polling a pending join.
    await advance(JOIN_WAIT_MS - 1);
    expect(c.joiner.phase()).toBe('joining');
    expect(b.joinerLog.startOver).toEqual([]);
    expect(b.transport.joinStatuses.length).toBeGreaterThan(10);
    expect(new Set(b.transport.joinStatuses)).toEqual(new Set(['pending']));

    // QR_TTL after B's join, B gives up: it deletes its record and keys and tells the human.
    await advance(1);
    expect(simNowMs()).toBe(NOW + JOIN_WAIT_MS);
    expect(c.joiner.phase()).toBe('idle');
    expect(b.joinerLog.startOver).toHaveLength(1);
    expect(b.joinerLog.startOver[0]![1]).toBeUndefined();
    expect(b.joinerLog.paired).toEqual([]);
    expect(await b.store.load()).toBeNull();
    await expect(b.keys.signPk()).rejects.toThrow();
    expect(b.timer.pending()).toEqual([]);
    const pollsAtEnd = b.transport.calls.filter((x) => x === 'getJoin').length;

    // A's side is as it was. A holds no deadline in `locked`, the prompt stays, the QR is not
    // regenerated (regeneration is only for `invite`), and nothing was stored or sent.
    expect(c.inviter.phase()).toBe('locked');
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.timer.pending()).toEqual([]);
    expect(await a.store.load()).toEqual(lockedRecord);
    expect(a.store.commits).toBe(commits);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    expect(a.outbox.calls).toBe(0);

    // The relay: B sent nothing to end its join (the joiner has no such call), so the join is
    // still pending with its welcome empty, B is not registered, and the invite was not replaced.
    expect(await aRelay.joinStatuses()).toEqual(['pending']);
    expect((await aRelay.joins())[0]).toMatchObject({
      status: 'pending',
      hasWelcome: false,
      hasConfirm: false,
      hasExtra: false,
      expiresAt: NOW + JOIN_TTL_MS,
    });
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await aRelay.pairedAt()).toBeNull();
    expect((await aRelay.invite())!.expiresAt).toBe(NOW + QR_TTL_MS);

    // B no longer polls: more time adds no call.
    await advance(JOIN_POLL_MS * 5);
    expect(b.transport.calls.filter((x) => x === 'getJoin')).toHaveLength(pollsAtEnd);

    // The relay ends the join at JOIN_TTL: its alarm marks it expired and drops the welcome.
    await advance(JOIN_TTL_MS - JOIN_WAIT_MS - JOIN_POLL_MS * 5);
    expect(simNowMs()).toBe(NOW + JOIN_TTL_MS);
    expect(await aRelay.alarmAt()).not.toBeNull();
    expect(await aRelay.runAlarm()).toBe(true);
    expect(await aRelay.joinStatuses()).toEqual(['expired']);
    expect(hex((await aRelay.joins())[0]!.joinId)).toBe(hex(joinId));
    expect(hex(coupleId)).toBe(hex(await a.coupleId()));
  });

  it('a later Allow gets relay_refused and the pairing ends within YESNO_TTL', async () => {
    const c = await newCouple('lateallow');
    const { a, b } = c;
    await toLocked(c);
    const oldCouple = await a.coupleId();
    const oldRelay = await a.relay();

    // B gave up at QR_TTL; the relay ends the join at JOIN_TTL.
    await advance(JOIN_TTL_MS);
    expect(b.joinerLog.startOver).toHaveLength(1);
    expect(await oldRelay.runAlarm()).toBe(true);
    expect(await oldRelay.joinStatuses()).toEqual(['expired']);

    // A is still showing the prompt and taps Allow. The relay refuses the decision (`expired`),
    // the welcome is stored locally only, and A keeps waiting inside YESNO_TTL.
    const tAllow = simNowMs();
    await c.inviter.allow();
    await eventually(() => a.transport.calls.includes('putDecision'), 'the decision call');
    await quiesce();
    expect(a.inviterLog.notices).toEqual(['relay_refused']);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.inviterLog.yesno).toEqual([]);
    expect(await oldRelay.joinStatuses()).toEqual(['expired']);
    expect((await oldRelay.joins())[0]).toMatchObject({ hasWelcome: false, hasConfirm: false });
    expect(a.timer.pending()).toEqual(['yesno']);
    expect(a.timer.armed.get('yesno')!.atMs).toBe(BigInt(tAllow + YESNO_TTL_MS));
    expect((await oldRelay.devices()).map((d) => d.slot)).toEqual([0]);

    // Nobody can confirm, so YESNO_TTL ends it: wipe, abort, delete the space, a new QR.
    await advance(YESNO_TTL_MS);
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    expect(a.inviterLog.notices).toEqual(['relay_refused', 'pairing_did_not_finish']);
    expect(await oldRelay.ended()).toBe(true);
    expect(hex(await a.coupleId())).not.toBe(hex(oldCouple));
    expect(a.outbox.calls).toBe(0);
    expect(a.transport.calls).toEqual([
      'createSpace',
      'putInvite',
      'putDecision',
      'abort',
      'deleteSpace',
      'createSpace',
      'putInvite',
    ]);
  });

  it('no Yes or No tap: YESNO_TTL expiry aborts, wipes, discards the space and restarts with a new couple_nonce', async () => {
    const c = await newCouple('nooyesno');
    const { a, b } = c;
    await toYesNo(c);
    const oldCouple = await a.coupleId();
    const oldRelay = await a.relay();
    const oldRecord = await a.store.load();
    expect(oldRecord).toMatchObject({ phase: 'allowed', confirmed: true });
    if (oldRecord?.role !== 'inviter' || oldRecord.phase !== 'allowed') throw new Error('state');
    const oldQr = a.inviterLog.qrs[0]!;
    // The question's window runs from the CONFIRM, which arrived at B's first poll.
    const deadline = Number(oldRecord.yesNoDeadlineMs);
    expect(deadline).toBe(simNowMs() + YESNO_TTL_MS);
    expect(a.timer.armed.get('yesno')!.atMs).toBe(BigInt(deadline));
    expect(await oldRelay.joinStatuses()).toEqual(['approved']);
    expect((await oldRelay.joins())[0]).toMatchObject({ hasConfirm: true, hasWelcome: false });

    // One tick before the deadline nothing has happened on either side.
    await advance(YESNO_TTL_MS - 1);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(await oldRelay.ended()).toBe(false);
    expect(await oldRelay.joinStatuses()).toEqual(['approved']);
    expect(b.joinerLog.startOver).toEqual([]);

    await advance(1);
    await eventually(() => a.inviterLog.qrs.length === 2, 'the new QR');
    expect(simNowMs()).toBe(deadline);

    // A: told the human, restarted in a new space with a new couple_nonce and a new s.
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(a.inviterLog.paired).toEqual([]);
    expect(c.inviter.phase()).toBe('invite');
    const fresh = await a.store.load();
    expect(fresh).toMatchObject({ role: 'inviter', phase: 'invite' });
    if (fresh?.role !== 'inviter' || fresh.phase !== 'invite') throw new Error('state');
    expect(hex(fresh.coupleNonce)).not.toBe(hex(oldRecord.coupleNonce));
    expect(hex(fresh.secretS)).not.toBe(hex(oldRecord.secretS));
    expect(hex(coupleIdOf(fresh.coupleNonce))).toBe(hex(await a.coupleId()));
    expect(hex(await a.coupleId())).not.toBe(hex(oldCouple));
    const newQr = decodeQr(a.inviterLog.qrs[1]!.slice());
    expect(hex(newQr.coupleId)).toBe(hex(await a.coupleId()));
    expect(hex(a.inviterLog.qrs[1]!)).not.toBe(hex(oldQr));
    expect(a.timer.pending()).toEqual(['qr']);
    // Nothing was sealed under CK_1 and nothing was finalized.
    expect(a.outbox.calls).toBe(0);
    expect(a.transport.calls).toEqual([
      'createSpace',
      'putInvite',
      'putDecision',
      'abort',
      'deleteSpace',
      'createSpace',
      'putInvite',
    ]);

    // The relay: the old space is gone without B ever being registered; the new one is empty
    // apart from A and its fresh invite.
    expect(await oldRelay.ended()).toBe(true);
    const newRelay = await a.relay();
    expect(await newRelay.ended()).toBe(false);
    expect((await newRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await newRelay.pairedAt()).toBeNull();
    expect(await newRelay.joinStatuses()).toEqual([]);
    expect((await newRelay.invite())!.expiresAt).toBe(deadline + QR_TTL_MS);
    // The old space answers `gone` to a socket, which is what B's next poll runs into.
    await expect(PhoneSocket.open(b64u(oldCouple))).rejects.toMatchObject({ code: 'gone' });

    // B learns on its next poll: the relay says the space is gone, B starts over and wipes.
    await advance(JOIN_POLL_MS);
    expect(b.joinerLog.startOver).toHaveLength(1);
    expect(b.joinerLog.paired).toEqual([]);
    expect(await b.store.load()).toBeNull();
    await expect(b.keys.signPk()).rejects.toThrow();
    expect(b.timer.pending()).toEqual([]);
  });
});

describe('QR expiry', () => {
  it('QR expiry regenerates a new invite and the old QR no longer joins', async () => {
    const c = await newCouple('qrexp');
    const { a, b } = c;
    await showQr(c);
    const coupleId = await a.coupleId();
    const aRelay = await a.relay();
    const qr1 = a.inviterLog.qrs[0]!.slice();
    const invite1 = (await aRelay.invite())!;
    expect(invite1.expiresAt).toBe(NOW + QR_TTL_MS);
    expect(a.timer.armed.get('qr')!.atMs).toBe(BigInt(NOW + QR_TTL_MS));

    // Before the deadline: the same QR, the same invite.
    await advance(QR_TTL_MS - 1);
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);

    // At the deadline, judged by A's clock: a new s, a new QR, a replaced invite, same space.
    await advance(1);
    await eventually(() => a.inviterLog.qrs.length === 2, 'the new QR');
    const qr2 = a.inviterLog.qrs[1]!.slice();
    expect(hex(qr2)).not.toBe(hex(qr1));
    expect(hex(decodeQr(qr2.slice()).coupleId)).toBe(hex(coupleId));
    expect(hex(decodeQr(qr2.slice()).s)).not.toBe(hex(decodeQr(qr1.slice()).s));
    // The new QR keeps the inviter fingerprint (same device) and the old one is not shown again.
    expect(hex(decodeQr(qr2.slice()).inviterFp)).toBe(hex(decodeQr(qr1.slice()).inviterFp));
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putInvite']);
    const invite2 = (await aRelay.invite())!;
    expect(invite2.expiresAt).toBe(NOW + 2 * QR_TTL_MS);
    expect(hex(invite2.verifier)).not.toBe(hex(invite1.verifier));
    expect(invite2.wrongTokens).toBe(0);
    expect(a.timer.armed.get('qr')!.atMs).toBe(BigInt(NOW + 2 * QR_TTL_MS));
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await aRelay.joinStatuses()).toEqual([]);

    // A phone that scanned the old QR is refused by the relay: the old jt no longer matches.
    await c.joiner.scan(qr1.slice());
    await eventually(() => b.joinerLog.startOver.length === 1, 'B refused');
    expect(b.transport.calls).toEqual(['postJoin']);
    expect(b.joinerLog.startOver[0]![0]).toBe('expired');
    expect(c.joiner.phase()).toBe('idle');
    expect(await aRelay.joinStatuses()).toEqual([]);
    expect((await aRelay.invite())!.wrongTokens).toBe(1);
    expect((await aRelay.invite())!.burned).toBe(false);
    expect(a.inviterLog.allow).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('invite');

    // The same phone scans the new QR and gets through to A's Allow prompt.
    await c.joiner.scan(qr2.slice());
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    expect(a.inviterLog.allow).toEqual([['Sam', 'Pixel 9']]);
    expect(await aRelay.joinStatuses()).toEqual(['pending']);
    expect(c.inviter.phase()).toBe('locked');
    // Locked: the deadline of the QR no longer regenerates it.
    await advance(QR_TTL_MS);
    expect(a.inviterLog.qrs).toHaveLength(2);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putInvite']);
  });
});

describe('a second joiner', () => {
  it('a second valid joiner raises the alarm and aborts the pairing', async () => {
    const c = await newCouple('second');
    const { a, b } = c;
    await toLocked(c);
    const old = await a.coupleId();
    const oldRelay = await a.relay();
    const qr = a.inviterLog.qrs[0]!.slice();

    // Someone else scans the same QR (a photograph) and posts a valid join of their own keys.
    const x = newJoiner('second-casey');
    await x.joiner.scan(qr.slice());
    await eventually(() => a.inviterLog.notices.length > 0, 'the alarm');
    await quiesce();

    // The relay refused the second join (`used`) and told A with `join_extra`; the second phone
    // starts over without ever seeing a prompt or a welcome.
    expect(x.phone.transport.calls).toEqual(['postJoin']);
    expect(x.phone.joinerLog.startOver).toHaveLength(1);
    expect(x.phone.joinerLog.paired).toEqual([]);
    // The frames A saw: the first join, the refused second one, then its own space's deletion.
    expect(a.transport.frames.map((f) => f.t)).toEqual([
      'join_request',
      'join_extra',
      'space_deleted',
    ]);
    expect(a.inviterLog.allow).toHaveLength(1);

    // A: loud alarm, pairing aborted, nothing left behind, no new QR on its own.
    expect(a.inviterLog.notices).toEqual(['second_party_alarm']);
    expect(c.inviter.phase()).toBe('idle');
    expect(await a.store.load()).toMatchObject({ role: 'inviter', phase: 'idle' });
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(a.timer.pending()).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'abort', 'deleteSpace']);

    // The relay: the space (and so the locked join and the extra) is gone, nobody registered.
    expect(await oldRelay.ended()).toBe(true);
    await expect(PhoneSocket.open(b64u(old))).rejects.toMatchObject({ code: 'gone' });

    // B, whose join was the locked one, finds the space gone on its next poll and starts over.
    await advance(JOIN_POLL_MS);
    expect(b.joinerLog.startOver).toHaveLength(1);
    expect(b.joinerLog.paired).toEqual([]);
    expect(await b.store.load()).toBeNull();
    expect(b.transport.calls).not.toContain('deleteWelcome');

    // The human can start again: a new space and a new QR.
    await c.inviter.start();
    await eventually(() => a.inviterLog.qrs.length === 2, 'a new QR');
    expect(hex(await a.coupleId())).not.toBe(hex(old));
    const fresh = await a.relay();
    expect((await fresh.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await fresh.joinStatuses()).toEqual([]);
  });

  it('a second valid joiner after Allow also raises the alarm, and the welcome goes nowhere', async () => {
    const c = await newCouple('second2');
    const { a, b } = c;
    await toAllowed(c);
    const oldRelay = await a.relay();
    expect(await oldRelay.joinStatuses()).toEqual(['approved']);
    expect((await oldRelay.joins())[0]!.hasWelcome).toBe(true);
    const x = newJoiner('second2-casey');
    await x.joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => a.inviterLog.notices.length > 0, 'the alarm');
    await quiesce();

    expect(a.inviterLog.notices).toEqual(['second_party_alarm']);
    expect(c.inviter.phase()).toBe('idle');
    // CK_1 and `s` are gone from the store with the pairing.
    expect(await a.store.load()).toMatchObject({ role: 'inviter', phase: 'idle' });
    expect(a.inviterLog.yesno).toEqual([]);
    expect(await oldRelay.ended()).toBe(true);
    expect(a.transport.calls).toEqual([
      'createSpace',
      'putInvite',
      'putDecision',
      'abort',
      'deleteSpace',
    ]);
    expect(x.phone.joinerLog.startOver).toHaveLength(1);
    // B never gets to use the welcome: its next poll finds the space gone.
    await advance(JOIN_POLL_MS);
    expect(b.joinerLog.paired).toEqual([]);
    expect(b.joinerLog.startOver).toHaveLength(1);
    expect(b.transport.calls).not.toContain('postConfirm');
    expect(a.outbox.calls).toBe(0);
  });
});

/** A frame as the relay would deliver it again: same values, buffers of its own. */
function again<T extends RelayMessage>(m: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) out[k] = v instanceof Uint8Array ? v.slice() : v;
  return out as T;
}

describe('redelivery and garbage', () => {
  it('an identical redelivery of the locked join is ignored', async () => {
    const c = await newCouple('redeliver');
    const { a, b } = c;
    await toLocked(c);
    const aRelay = await a.relay();
    const frame = a.transport.frames[0]!;
    expect(frame.t).toBe('join_request');
    const record = await a.store.load();
    const commits = a.store.commits;

    // The same join again, twice, in `locked`: no second prompt, no notice, no alarm, no write.
    a.transport.injectFrame(again(frame));
    a.transport.injectFrame(again(frame));
    await quiesce();
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('locked');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    expect(await aRelay.ended()).toBe(false);
    expect(await aRelay.joinStatuses()).toEqual(['pending']);

    // The same in `allowed`, after the welcome went out.
    await c.inviter.allow();
    await eventually(() => a.transport.calls.includes('putDecision'), 'the decision');
    await eventually(() => c.inviter.phase() === 'allowed', 'A allowed');
    await quiesce();
    const afterAllow = a.store.commits;
    const allowedRecord = await a.store.load();
    a.transport.injectFrame(again(frame));
    await quiesce();
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.store.commits).toBe(afterAllow);
    expect(await a.store.load()).toEqual(allowedRecord);
    expect(await aRelay.joinStatuses()).toEqual(['approved']);

    // The pairing is unharmed: it runs to the end.
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await finishPairing(c);
    expect(a.inviterLog.notices).toEqual([]);
    expect(b.joinerLog.startOver).toEqual([]);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  });

  it('a garbage join is a notice and the pairing continues', async () => {
    const c = await newCouple('garbagejoin');
    const { a, b } = c;
    await toLocked(c);
    const aRelay = await a.relay();
    const commits = a.store.commits;
    const record = await a.store.load();

    // Someone with the QR posts a join with a valid token and a made-up MAC and signature.
    const r = await postGarbageJoin(a.inviterLog.qrs[0]!, 0x66);
    expect(r).toEqual({ status: 409, error: 'used' });
    await eventually(() => a.inviterLog.notices.length === 1, 'the notice');
    await quiesce();

    // A: a plain notice, still locked on B, nothing stored, no prompt for the garbage.
    expect(a.inviterLog.notices).toEqual(['join_attempt_failed']);
    expect(c.inviter.phase()).toBe('locked');
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_extra']);
    // The relay kept B's join as it was and the garbage only as the extra of that join.
    const joins = await aRelay.joins();
    expect(joins).toHaveLength(1);
    expect(joins[0]).toMatchObject({ status: 'pending', hasExtra: true, hasWelcome: false });
    expect(await aRelay.ended()).toBe(false);

    // B and A finish the pairing as if nothing happened.
    await c.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await finishPairing(c);
    expect(a.inviterLog.notices).toEqual(['join_attempt_failed']);
    expect(b.joinerLog.startOver).toEqual([]);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
  });

  it('a garbage confirm is ignored', async () => {
    const c = await newCouple('garbageconfirm');
    const { a, b } = c;
    await toAllowed(c);
    const aRelay = await a.relay();
    const joinId = (await aRelay.joins())[0]!.joinId;
    const record = await a.store.load();
    const commits = a.store.commits;
    const deadline = a.timer.armed.get('yesno')!.atMs;

    // Forged CONFIRM frames (a hostile relay): wrong value, wrong length, wrong join.
    a.transport.injectFrame({
      t: 'join_confirm',
      joinId: joinId.slice(),
      confirm: new Uint8Array(32).fill(7),
    });
    a.transport.injectFrame({
      t: 'join_confirm',
      joinId: joinId.slice(),
      confirm: new Uint8Array(5),
    });
    a.transport.injectFrame({
      t: 'join_confirm',
      joinId: new Uint8Array(16).fill(9),
      confirm: new Uint8Array(32).fill(7),
    });
    await quiesce();
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    // The deadline did not move: a garbage CONFIRM does not buy more time.
    expect(a.timer.armed.get('yesno')!.atMs).toBe(deadline);
    expect(await aRelay.joinStatuses()).toEqual(['approved']);
    expect((await aRelay.joins())[0]).toMatchObject({ hasConfirm: false });

    // The real CONFIRM then goes through.
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await finishPairing(c);
    expect(a.inviterLog.notices).toEqual([]);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
  });

  /** A in `allowed`, B not yet polling, and a garbage CONFIRM posted with the join's own token. */
  async function allowedWithGarbageConfirm(tag: string) {
    const c = await newCouple(tag);
    await toAllowed(c);
    const aRelay = await c.a.relay();
    const joinId = (await aRelay.joins())[0]!.joinId;
    const record = await c.a.store.load();
    const commits = c.a.store.commits;
    const posted = await postRawConfirm(c.a.inviterLog.qrs[0]!, joinId, new Uint8Array(32).fill(7));
    expect(posted).toEqual({ status: 200 });
    await eventually(() => c.a.transport.frames.some((f) => f.t === 'join_confirm'), 'the frame');
    await quiesce();
    return { c, aRelay, record, commits };
  }

  it('a garbage confirm that the relay forwards is ignored by A', async () => {
    const { c, aRelay, record, commits } = await allowedWithGarbageConfirm('rawconfirm');
    const { a } = c;
    // The relay stored the first CONFIRM it was given and forwarded it; A checked and dropped it.
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasConfirm: true });
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_confirm']);
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.timer.pending()).toEqual(['yesno']);
  });

  // Known limit (design doc, "Known limits"). The relay keeps the first CONFIRM it is given and
  // refuses a different one with `used`. Only a party that knows the join id can post one (B, the
  // relay, A), so a garbage CONFIRM sent first costs one start over: A ignores it, B's genuine
  // CONFIRM is refused and B shows start over.
  it('a CONFIRM sent first by a party that knows the join id makes the genuine CONFIRM refused (known limit)', async () => {
    const { c, aRelay } = await allowedWithGarbageConfirm('rawconfirm2');
    const { a, b } = c;
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.startOver.length === 1, 'B refused');
    await quiesce();
    // B tried its genuine CONFIRM and the relay answered `used`; B starts over and wipes.
    expect(b.transport.calls.slice(0, 4)).toEqual([
      'postJoin',
      'getJoin',
      'deleteWelcome',
      'postConfirm',
    ]);
    expect(b.joinerLog.startOver).toEqual([['relay_refused', undefined]]);
    expect(b.joinerLog.paired).toEqual([]);
    expect(c.joiner.phase()).toBe('idle');
    expect(await b.store.load()).toBeNull();
    // The relay still holds the garbage as the first CONFIRM; nobody was registered.
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasConfirm: true });
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    // A ignored the garbage and has nothing to answer: it waits for the window to end.
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');
    await advance(YESNO_TTL_MS);
    await eventually(() => a.inviterLog.qrs.length === 2, 'the new QR');
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(await aRelay.ended()).toBe(true);
  });

  // Known limit (design doc, "Known limits"). A garbage join from someone holding the QR takes
  // the relay's single join slot (202). A shows the notice and stays in `invite`. B's genuine
  // join is refused (`used`) and B starts over; the relay forwards it as `join_extra`, which A
  // ignores in `invite`, so the human is not asked to Allow a join the relay refused.
  it('a garbage join first takes the join slot and the genuine joiner starts over (known limit)', async () => {
    const c = await newCouple('garbagefirst');
    const { a, b } = c;
    await showQr(c);
    const aRelay = await a.relay();
    expect(await postGarbageJoin(a.inviterLog.qrs[0]!, 0x66)).toEqual({ status: 202 });
    await eventually(() => a.inviterLog.notices.length === 1, 'the notice');
    expect(a.inviterLog.notices).toEqual(['join_attempt_failed']);
    expect(c.inviter.phase()).toBe('invite');

    await c.joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => b.joinerLog.startOver.length === 1, 'B refused');
    await quiesce();
    expect(b.joinerLog.startOver).toEqual([['relay_refused', undefined]]);
    expect(b.transport.calls).toEqual(['postJoin']);
    // The relay forwarded B's join as `join_extra`; A took no notice of it and showed no prompt.
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_extra']);
    expect(a.inviterLog.allow).toEqual([]);
    expect(a.inviterLog.notices).toEqual(['join_attempt_failed']);
    expect(c.inviter.phase()).toBe('invite');
    // The relay holds the garbage join, with B's join as its extra; nobody is registered.
    const joins = await aRelay.joins();
    expect(joins).toHaveLength(1);
    expect(joins[0]).toMatchObject({ status: 'pending', hasExtra: true });
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
  });
});

describe('A restarts', () => {
  it('A restarts in locked and re-prompts Allow', async () => {
    const c = await newCouple('rlocked');
    const { a, b } = c;
    await toLocked(c);
    const aRelay = await a.relay();
    const record = await a.store.load();
    const commits = a.store.commits;
    const joinId = (await aRelay.joins())[0]!.joinId;

    await restartInviter(c);
    await eventually(() => a.inviterLog.allow.length === 2, 'the Allow prompt again');
    await quiesce();

    // The human is asked again about the same phone, and nothing was stored or sent for it.
    expect(a.inviterLog.allow).toEqual([
      ['Sam', 'Pixel 9'],
      ['Sam', 'Pixel 9'],
    ]);
    expect(c.inviter.phase()).toBe('locked');
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.timer.pending()).toEqual([]);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    // The restarted phone's stream is live on the stored couple id. The relay re-sent the join
    // on that connection, and the restarted session took it as the redelivery it is: no third
    // prompt.
    expect(a.transport.streamConnections()).toBe(1);
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_request']);
    await eventually(async () => (await aRelay.sockets()) === 1, 'one socket');
    // The relay did not change: the same join, still pending, nobody registered.
    expect((await aRelay.joins()).map((j) => [hex(j.joinId), j.status])).toEqual([
      [hex(joinId), 'pending'],
    ]);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await aRelay.ended()).toBe(false);

    // The resumed pairing works to the end.
    await c.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  });

  it('A restarts in locked: the same lock stays', async () => {
    const c = await newCouple('rlock2');
    const { a, b } = c;
    await toLocked(c);
    const before = await a.store.load();
    if (before?.role !== 'inviter' || before.phase !== 'locked') throw new Error('state');
    const aRelay = await a.relay();

    await restartInviter(c);
    await eventually(() => a.inviterLog.allow.length === 2, 'the Allow prompt again');
    const after = await a.store.load();
    if (after?.role !== 'inviter' || after.phase !== 'locked') throw new Error('state');
    // The lock, the join and the secret are byte for byte what they were.
    expect(hex(after.lock.joinHash)).toBe(hex(before.lock.joinHash));
    expect(hex(after.lock.joinerFp)).toBe(hex(before.lock.joinerFp));
    expect(hex(after.join.joinId)).toBe(hex(before.join.joinId));
    expect(hex(after.secretS)).toBe(hex(before.secretS));
    expect(after.lockedAtMs).toBe(before.lockedAtMs);

    // And it is in force: another valid join, after the restart, is the second party.
    const x = newJoiner('rlock2-casey');
    await x.joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => a.inviterLog.notices.length > 0, 'the alarm');
    await quiesce();
    expect(a.inviterLog.notices).toEqual(['second_party_alarm']);
    expect(c.inviter.phase()).toBe('idle');
    expect(a.inviterLog.allow).toHaveLength(2);
    expect(await aRelay.ended()).toBe(true);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'abort', 'deleteSpace']);
    expect(x.phone.joinerLog.startOver).toHaveLength(1);
    await advance(JOIN_POLL_MS);
    expect(b.joinerLog.startOver).toHaveLength(1);
  });

  it('A restarts in allowed with the lock and waits inside the remaining YESNO_TTL', async () => {
    const c = await newCouple('rallowed');
    const { a, b } = c;
    await toAllowed(c);
    const aRelay = await a.relay();
    const allowedAt = simNowMs();
    const deadline = BigInt(allowedAt + YESNO_TTL_MS);
    expect(a.timer.armed.get('yesno')!.atMs).toBe(deadline);

    // B has not polled yet. A is killed and started again 1 s later.
    await advance(1000);
    const record = await a.store.load();
    const commits = a.store.commits;
    await restartInviter(c);
    await quiesce();

    // Resumed in allowed with the same deadline (not a fresh window), no prompt, no write.
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.timer.pending()).toEqual(['yesno']);
    expect(a.timer.armed.get('yesno')!.atMs).toBe(deadline);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putDecision']);
    // The relay still holds the approved join and its welcome, and re-sent the join on reconnect.
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasWelcome: true });
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_request']);

    // B polls, opens the welcome and confirms. The restarted A checks the CONFIRM against the
    // welcome hash it stored before the restart and asks the human.
    await advance(1000);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    expect(a.inviterLog.yesno).toEqual([['Sam', 'Pixel 9']]);
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(a.inviterLog.notices).toEqual([]);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  });

  it('A restarts in allowed and the original deadline still ends the pairing', async () => {
    const c = await newCouple('rallowed2');
    const { a, b } = c;
    await toAllowed(c);
    const allowedAt = simNowMs();
    const old = await a.coupleId();
    const oldRelay = await a.relay();
    await b.stop(); // B is silent, so no CONFIRM ever arrives.
    await advance(60000);
    await restartInviter(c);
    expect(a.timer.armed.get('yesno')!.atMs).toBe(BigInt(allowedAt + YESNO_TTL_MS));

    // The window did not start again at the restart: it ends YESNO_TTL after Allow.
    await advance(YESNO_TTL_MS - 60000 - 1);
    expect(c.inviter.phase()).toBe('allowed');
    expect(await oldRelay.ended()).toBe(false);
    await advance(1);
    await eventually(() => a.inviterLog.qrs.length === 2, 'the new QR');
    expect(simNowMs()).toBe(allowedAt + YESNO_TTL_MS);
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(await oldRelay.ended()).toBe(true);
    expect(hex(await a.coupleId())).not.toBe(hex(old));
    expect(a.outbox.calls).toBe(0);
  });

  it('A restarts in allowed past the deadline ends the pairing', async () => {
    const c = await newCouple('rpast');
    const { a, b } = c;
    await toAllowed(c);
    const old = await a.coupleId();
    const oldRelay = await a.relay();
    const allowedAt = simNowMs();
    await c.inviter.stop(); // A is down for the whole window; B is alive.

    // B polls, opens the welcome and posts its CONFIRM while A is away. The relay holds it.
    await advance(YESNO_TTL_MS);
    expect(simNowMs()).toBe(allowedAt + YESNO_TTL_MS);
    expect(b.transport.calls.slice(0, 4)).toEqual([
      'postJoin',
      'getJoin',
      'deleteWelcome',
      'postConfirm',
    ]);
    expect(new Set(b.transport.calls.slice(4))).toEqual(new Set(['getJoin']));
    // B keeps polling a welcome-less `approved` join, and the relay says so.
    expect(b.transport.joinStatuses.slice(1).every((x) => x === 'approved_gone')).toBe(true);
    expect((await oldRelay.joins())[0]).toMatchObject({ status: 'approved', hasConfirm: true });
    expect(a.inviterLog.yesno).toEqual([]);

    // A starts again at the deadline: too late. The late CONFIRM does not count, A asks nothing,
    // aborts the join, discards the space and ends in idle (a restart carries no entropy for a
    // new space; the human starts again).
    c.inviter = await a.startInviter({ name: 'Alex' });
    await c.inviter.restart();
    await quiesce();
    expect(a.inviterLog.yesno).toEqual([]);
    expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
    expect(c.inviter.phase()).toBe('idle');
    expect(await a.store.load()).toMatchObject({ role: 'inviter', phase: 'idle' });
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(a.timer.pending()).toEqual([]);
    expect(a.outbox.calls).toBe(0);
    expect(a.transport.calls).toEqual([
      'createSpace',
      'putInvite',
      'putDecision',
      'abort',
      'deleteSpace',
    ]);
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request']);
    expect(await oldRelay.ended()).toBe(true);
    expect(hex(await a.coupleId())).toBe(hex(old));

    // B finds the space gone on its next poll and starts over.
    await advance(JOIN_POLL_MS);
    expect(b.joinerLog.startOver).toHaveLength(1);
    expect(b.joinerLog.paired).toEqual([]);
  });

  it('A restarts in invite without a lock regenerates or keeps the QR per the restart rule', async () => {
    const c = await newCouple('rinvite');
    const { a } = c;
    await showQr(c);
    const aRelay = await a.relay();
    const qr1 = a.inviterLog.qrs[0]!.slice();
    const invite1 = (await aRelay.invite())!;
    const record = await a.store.load();
    const commits = a.store.commits;

    // Inside the QR window: the same QR comes back (its secret is in the store) and the relay's
    // invite is left alone.
    await advance(30000);
    await restartInviter(c);
    await eventually(() => a.inviterLog.qrs.length === 2, 'the QR again');
    expect(hex(a.inviterLog.qrs[1]!)).toBe(hex(qr1));
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    const invite2 = (await aRelay.invite())!;
    expect(hex(invite2.verifier)).toBe(hex(invite1.verifier));
    expect(invite2.expiresAt).toBe(invite1.expiresAt);
    expect(a.timer.armed.get('qr')!.atMs).toBe(BigInt(NOW + QR_TTL_MS));
    expect(c.inviter.phase()).toBe('invite');
    // The re-shown QR is good: the deadline is still the original one.
    await advance(QR_TTL_MS - 30000 - 1);
    expect(a.inviterLog.qrs).toHaveLength(2);

    // Killed again, and started after the deadline: the restart shows nothing stale, and the QR
    // deadline (already past) regenerates it with a fresh s and a replaced invite.
    await c.inviter.stop();
    await advance(5000);
    expect(simNowMs()).toBe(NOW + QR_TTL_MS + 4999);
    c.inviter = await a.startInviter({ name: 'Alex' });
    await c.inviter.restart();
    expect(a.inviterLog.qrs).toHaveLength(2);
    // A real Timer fires an overdue deadline at once; the sim's moves only with the clock.
    expect(a.timer.armed.get('qr')!.atMs).toBe(BigInt(NOW + QR_TTL_MS));
    await advance(0);
    await eventually(() => a.inviterLog.qrs.length === 3, 'the regenerated QR');
    expect(hex(a.inviterLog.qrs[2]!)).not.toBe(hex(qr1));
    expect(hex(decodeQr(a.inviterLog.qrs[2]!.slice()).coupleId)).toBe(hex(await a.coupleId()));
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putInvite']);
    const invite3 = (await aRelay.invite())!;
    expect(hex(invite3.verifier)).not.toBe(hex(invite1.verifier));
    expect(invite3.expiresAt).toBe(simNowMs() + QR_TTL_MS);
    expect(a.inviterLog.notices).toEqual([]);
    expect(await aRelay.joinStatuses()).toEqual([]);
  });
});

describe("A's socket drops", () => {
  it("A's socket drops in locked and the relay resends the pairing state on reconnect", async () => {
    const c = await newCouple('droplocked');
    const { a, b } = c;
    await toLocked(c);
    const aRelay = await a.relay();
    await eventually(async () => (await aRelay.sockets()) === 1, 'A socket up');
    const record = await a.store.load();
    const commits = a.store.commits;

    // The network drops and A stays offline for a while.
    a.transport.dropStream({ hold: true });
    await eventually(async () => (await aRelay.sockets()) === 0, 'the relay saw the socket close');
    await advance(10000);
    expect(a.transport.streamConnections()).toBe(1);
    expect(a.transport.frames).toHaveLength(1);
    expect(c.inviter.phase()).toBe('locked');
    expect((await aRelay.joins()).map((j) => j.status)).toEqual(['pending']);

    // A reconnects: signed hello again, then the relay re-sends the stored join and nothing else.
    a.transport.resumeStream();
    await eventually(() => a.transport.streamConnections() === 2, 'the reconnect');
    await eventually(() => a.transport.frames.length === 2, 'the resent join');
    await quiesce();
    const [first, second] = a.transport.frames;
    if (first?.t !== 'join_request' || second?.t !== 'join_request') throw new Error('frames');
    expect(hex(second.joinId)).toBe(hex(first.joinId));
    expect(hex(second.mac)).toBe(hex(first.mac));
    expect(hex(second.sigJoin)).toBe(hex(first.sigJoin));
    expect(hex(second.drJoiner)).toBe(hex(first.drJoiner));
    await eventually(async () => (await aRelay.sockets()) === 1, 'the relay saw the new socket');

    // The session ends in the same state: no second prompt, no write, no notice.
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('locked');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    expect((await aRelay.joins()).map((j) => j.status)).toEqual(['pending']);

    // And the reconnected stream carries the rest of the pairing.
    await c.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(a.transport.frames.map((f) => f.t)).toEqual([
      'join_request',
      'join_request',
      'join_confirm',
    ]);
  });

  it('a second joiner who posts while A is offline raises the alarm when A reconnects', async () => {
    const c = await newCouple('dropextra');
    const { a } = c;
    await toLocked(c);
    const aRelay = await a.relay();
    await eventually(async () => (await aRelay.sockets()) === 1, 'A socket up');
    a.transport.dropStream({ hold: true });
    await eventually(async () => (await aRelay.sockets()) === 0, 'the relay saw the socket close');

    const x = newJoiner('dropextra-casey');
    await x.joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => x.phone.joinerLog.startOver.length === 1, 'the second phone refused');
    await quiesce();

    // The relay refused the second join, kept it for A, and has nobody to tell yet.
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'pending', hasExtra: true });
    expect(a.transport.frames).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('locked');
    expect(await aRelay.ended()).toBe(false);

    // On reconnect the relay sends the join, then the extra, in its fixed order; A raises the alarm.
    a.transport.resumeStream();
    await eventually(() => a.inviterLog.notices.length === 1, 'the alarm');
    await quiesce();
    expect(a.transport.frames.map((f) => f.t)).toEqual([
      'join_request',
      'join_request',
      'join_extra',
      'space_deleted',
    ]);
    expect(a.inviterLog.notices).toEqual(['second_party_alarm']);
    expect(c.inviter.phase()).toBe('idle');
    expect(await aRelay.ended()).toBe(true);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'abort', 'deleteSpace']);
  });

  it("A's socket drops in allowed and the pending confirm still arrives after reconnect", async () => {
    const c = await newCouple('dropallowed');
    const { a, b } = c;
    await toAllowed(c);
    const aRelay = await a.relay();
    await eventually(async () => (await aRelay.sockets()) === 1, 'A socket up');
    const deadline = a.timer.armed.get('yesno')!.atMs;

    a.transport.dropStream({ hold: true });
    await eventually(async () => (await aRelay.sockets()) === 0, 'the relay saw the socket close');

    // While A is offline B polls, opens the welcome and confirms. The relay stores the CONFIRM
    // and has nobody to forward it to.
    await advance(JOIN_POLL_MS);
    expect(b.transport.calls.slice(0, 4)).toEqual([
      'postJoin',
      'getJoin',
      'deleteWelcome',
      'postConfirm',
    ]);
    expect((await aRelay.joins())[0]).toMatchObject({
      status: 'approved',
      hasConfirm: true,
      hasWelcome: false,
    });
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request']);
    expect(a.inviterLog.yesno).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');

    // A is back: the relay re-sends the join, then the stored CONFIRM, and A asks the human.
    a.transport.resumeStream();
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    expect(a.transport.frames.map((f) => f.t)).toEqual([
      'join_request',
      'join_request',
      'join_confirm',
    ]);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    // The question's window is the YESNO_TTL from the CONFIRM's arrival at A, not from the post.
    expect(a.timer.armed.get('yesno')!.atMs).toBe(BigInt(simNowMs() + YESNO_TTL_MS));
    expect(a.timer.armed.get('yesno')!.atMs).toBeGreaterThanOrEqual(deadline);
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  });
});
