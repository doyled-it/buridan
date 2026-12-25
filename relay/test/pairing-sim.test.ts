// The two-phone simulation (qr-pairing design, "Simulation"): two real driver instances pair
// through the real relay (the Space Durable Object in the Workers pool), and each opens the data
// op the other sealed. The phones' ports are built in sim/phone.ts; time is the relay's test clock.
// Every step also asserts what the relay itself holds, so a bug both phones share cannot hide.

import { KNOWN_OP_TYPES, OP, QR_TTL_MS } from '@buridan/core';
import { describe, expect, it } from 'vitest';
import { NOW, toHex } from './fixtures';
import { SIM_KNOWN_OPS, textOf } from './sim/phone';
import {
  JOIN_POLL_MS,
  expectConfirmingBeforeYes,
  newCouple,
  newPhone,
  useSim,
} from './sim/scenario';
import type { Couple } from './sim/scenario';
import { advance, eventually, quiesce, simNowMs } from './sim/world';

useSim();

/** Runs the pairing to the end: A shows the QR, B scans, A taps Allow, then Yes. */
async function pairThrough(c: Couple): Promise<void> {
  const { a, b, inviter, joiner } = c;
  await inviter.start();
  await eventually(() => a.inviterLog.qrs.length === 1, 'the QR');
  await joiner.scan(a.inviterLog.qrs[0]!.slice());
  await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
  await inviter.allow();
  await advance(JOIN_POLL_MS);
  await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
  await expectConfirmingBeforeYes(c);
  await inviter.yes();
  await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
  await advance(JOIN_POLL_MS);
  await eventually(() => b.joinerLog.paired.length === 1, 'B paired');
}

/** A writes one idea before pairing, through the real solo writer: counter 1 of its device. */
async function soloIdea(c: Couple, name: string): Promise<void> {
  const r = await c.a.soloWrite(c.a.writer.ideaCreate(simNowMs(), 'eat', { name }));
  expect(r).toEqual({ ok: true, counter: 1n });
}

describe('two phones against the real relay', () => {
  it('two phones pair and each opens the other sealed data op', async () => {
    const c = await newCouple('happy');
    const { a, b, inviter, joiner } = c;
    await soloIdea(c, 'Ramen');

    await inviter.start();
    await eventually(() => a.inviterLog.qrs.length === 1, 'the QR');
    // The relay holds a space with the inviter alone, an invite, and no join.
    const aRelay = await a.relay();
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(await aRelay.pairedAt()).toBeNull();
    expect(await aRelay.hasInvite()).toBe(true);
    expect(await aRelay.joinStatuses()).toEqual([]);

    await joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    expect(a.inviterLog.allow).toEqual([['Sam', 'Pixel 9']]);
    expect(await aRelay.joinStatuses()).toEqual(['pending']);
    expect(b.joinerLog.paired).toEqual([]);

    await inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    expect(a.inviterLog.yesno).toEqual([['Sam', 'Pixel 9']]);
    // B already shows "Paired with Alex" (6.2 step 6), before A's human has said Yes, and has
    // stored nothing: its record is still the joining one.
    await expectConfirmingBeforeYes(c);
    expect(b.joinerLog.confirming).toEqual(['Alex']);
    expect(b.joinerLog.paired).toEqual([]);
    expect((await b.store.load())?.phase).toBe('joining');
    // The welcome was deleted by B and the confirm was forwarded; nothing is registered yet.
    expect(await aRelay.joinStatuses()).toEqual(['approved']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);
    expect(a.outbox.calls).toBe(0);

    await inviter.yes();
    await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
    expect(a.inviterLog.paired).toEqual([['Sam', 'Pixel 9']]);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    // Finalize ran after the one poll interval B waited for the welcome.
    expect(await aRelay.pairedAt()).toBe(NOW + JOIN_POLL_MS);
    const devices = await aRelay.devices();
    expect(devices.map((d) => d.slot)).toEqual([0, 1]);
    expect(toHex(devices[0]!.deviceId)).toBe(toHex(await a.deviceId()));
    expect(toHex(devices[1]!.deviceId)).toBe(toHex(await b.deviceId()));

    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.paired.length === 1, 'B paired');
    expect(b.joinerLog.paired).toEqual(['Alex']);
    // The final screen did not show "Paired with" a second time.
    expect(b.joinerLog.confirming).toEqual(['Alex']);

    // Both phones are done, nothing is armed, nobody was warned.
    expect(inviter.phase()).toBe('final');
    expect(joiner.phase()).toBe('final');
    expect(a.timer.pending()).toEqual([]);
    expect(b.timer.pending()).toEqual([]);
    expect(a.inviterLog.notices).toEqual([]);
    expect(b.joinerLog.notices).toEqual([]);
    expect(b.joinerLog.startOver).toEqual([]);
    // The relay saw exactly the protocol's calls, in order.
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putDecision', 'finalize']);
    expect(b.transport.calls).toEqual([
      'postJoin',
      'getJoin',
      'deleteWelcome',
      'postConfirm',
      'getJoin',
    ]);

    // Both hold the same CK_1 and the same couple.
    const pa = await a.paired();
    const pb = await b.paired();
    expect(toHex(pb.coupleKey)).toBe(toHex(pa.coupleKey));
    expect(toHex(pb.coupleId)).toBe(toHex(pa.coupleId));
    expect(a.outbox.queued).toHaveLength(2);

    // A's sync socket: the relay's `ready` for a paired space, then the pre-pairing ops go up.
    const linkA = await a.openSync();
    expect(linkA.ready).toMatchObject({
      t: 'ready',
      head_seq: '0',
      your_last_counter: '0',
      epoch: 1,
      partner_online: false,
    });
    expect(await a.uploadOutbox(linkA)).toEqual([1n, 2n]);
    // The relay also sends a phone its own ops on its socket; the sync client must tolerate that.
    await eventually(() => linkA.ops.length === 2, 'A own ops echoed');

    // B connects as the registered slot 1 device, is told A is online, and catches up on A's ops.
    const linkB = await b.openSync();
    expect(linkB.ready).toMatchObject({
      t: 'ready',
      head_seq: '2',
      your_last_counter: '0',
      epoch: 1,
      partner_online: true,
    });
    await eventually(() => linkB.ops.length === 2 && linkB.caughtUp, 'B catch-up');
    expect(linkB.ops.map((o) => o.seq)).toEqual([1n, 2n]);

    // B opens A's pre-pairing idea (counter 1) and then the device_add for itself (counter 2): its
    // roster gains itself. The real outbox sealed them in that order, under CK_1.
    const dataOutcome = await b.receive(linkB.ops[0]!.env, KNOWN_OP_TYPES);
    expect(dataOutcome.type).toBe('applied');
    if (dataOutcome.type !== 'applied') throw new Error('unreachable');
    expect(dataOutcome.opType).toBe(OP.IDEA_CREATE);
    expect(JSON.parse(textOf(dataOutcome.payload))).toEqual({
      kind: 'eat',
      fields: { name: 'Ramen' },
    });
    const addedOutcome = await b.receive(linkB.ops[1]!.env, KNOWN_OP_TYPES);
    expect(addedOutcome.type).toBe('applied');
    const rosterB = (await b.receiver()).roster;
    expect(rosterB.map((e) => e.dr.slot)).toEqual([0, 1]);
    expect(toHex(rosterB[0]!.dr.deviceId)).toBe(toHex(await a.deviceId()));
    expect(toHex(rosterB[1]!.dr.deviceId)).toBe(toHex(await b.deviceId()));

    // B seals a data op under CK_1 and uploads it; A receives it live and opens it.
    expect(await linkB.put(await b.sealData('hello from ' + b.name))).toBe(3n);
    await eventually(() => linkA.ops.some((o) => o.seq === 3n), 'A receives B op');
    const theirs = linkA.ops.find((o) => o.seq === 3n)!;
    const fromB = await a.receive(theirs.env, SIM_KNOWN_OPS);
    expect(fromB.type).toBe('applied');
    if (fromB.type !== 'applied') throw new Error('unreachable');
    expect(textOf(fromB.payload)).toBe('hello from ' + b.name);
    expect((await a.receiver()).roster.map((e) => e.dr.slot)).toEqual([0, 1]);

    // The relay's counters moved for both authors.
    const linkB2 = await b.openSync();
    expect(linkB2.ready).toMatchObject({ head_seq: '3', your_last_counter: '1' });
  });

  it('a data op is skipped without knownOpTypes', async () => {
    const c = await newCouple('skip');
    const { a, b } = c;
    await soloIdea(c, 'Ramen');
    await pairThrough(c);

    const linkA = await a.openSync();
    await a.uploadOutbox(linkA);
    const linkB = await b.openSync();
    await eventually(() => linkB.ops.length === 2 && linkB.caughtUp, 'B catch-up');

    // Without knownOpTypes the data op is consumed and skipped, not an error and not a stop.
    const skipped = await b.receive(linkB.ops[0]!.env);
    expect(skipped.type).toBe('skipped_unknown_type');
    if (skipped.type !== 'skipped_unknown_type') throw new Error('unreachable');
    expect(skipped.opType).toBe(OP.IDEA_CREATE);
    // The device_add is a system type and always known.
    expect((await b.receive(linkB.ops[1]!.env)).type).toBe('applied');
    const state = await b.receiver();
    expect(state.roster.map((e) => e.dr.slot)).toEqual([0, 1]);
    expect(state.stopped).toEqual({});
    expect(state.applied[toHex(await a.deviceId())]).toBe(2n);

    // The same phone, once its build knows the type, is not given the op again: it was consumed.
    await quiesce();
    expect((await b.receive(linkB.ops[0]!.env, KNOWN_OP_TYPES)).type).toBe('duplicate');
  });

  it('a restarted inviter in locked re-prompts Allow against the real relay', async () => {
    const c = await newCouple('restart');
    const { a, b, inviter, joiner } = c;
    await inviter.start();
    await eventually(() => a.inviterLog.qrs.length === 1, 'the QR');
    await joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    await inviter.stop();

    // A new process: a new driver over the same keys and store, with no createSpace in it. Its
    // frame stream can only open for the couple id the stored record names.
    const createSpaceCalls = a.transport.calls.filter((c) => c === 'createSpace').length;
    const again = await a.startInviter({ name: 'Alex' });
    await again.restart();
    await eventually(() => a.inviterLog.allow.length === 2, 'the Allow prompt again');
    expect(a.inviterLog.allow[1]).toEqual(['Sam', 'Pixel 9']);
    expect(a.transport.calls.filter((c) => c === 'createSpace')).toHaveLength(createSpaceCalls);

    // The restarted driver's stream is live: B's confirm reaches it and the pairing finishes.
    await again.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await expectConfirmingBeforeYes(c);
    await again.yes();
    await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.paired.length === 1, 'B paired');
    expect((await (await a.relay()).devices()).map((d) => d.slot)).toEqual([0, 1]);
  });

  it('a cancelled invite leaves nothing to resume, no fresh invite, and the phone then joins another code', async () => {
    const c = await newCouple('cancel');
    const { a, inviter } = c;
    await inviter.start();
    await eventually(() => a.inviterLog.qrs.length === 1, 'the QR');
    const oldCouple = await a.coupleId();
    expect(await a.relayFor(oldCouple).hasInvite()).toBe(true);
    const invites = a.transport.calls.filter((n) => n === 'putInvite').length;

    await inviter.cancel();
    await quiesce();
    expect((await a.store.load())?.phase).toBe('idle');
    expect(await a.relayFor(oldCouple).ended()).toBe(true);
    expect(a.timer.pending()).toEqual([]);
    // Time passes: the QR deadline brings no fresh invite, and a restart finds nothing to resume.
    await advance(QR_TTL_MS + 1000);
    expect(a.transport.calls.filter((n) => n === 'putInvite')).toHaveLength(invites);
    await inviter.stop();
    const again = await a.startInviter({ name: 'Alex' });
    await again.restart();
    await quiesce();
    expect(a.inviterLog.qrs).toHaveLength(1);
    expect(a.transport.calls.filter((n) => n === 'putInvite')).toHaveLength(invites);

    // The same phone now scans another phone's code: the stored idle inviter record is no obstacle.
    const other = newPhone('cancel-other');
    const otherInviter = await other.startInviter({ name: 'Sam' });
    await otherInviter.start();
    await eventually(() => other.inviterLog.qrs.length === 1, "the other phone's QR");
    const joiner = a.startJoiner({ name: 'Alex' });
    await joiner.scan(other.inviterLog.qrs[0]!.slice());
    await eventually(() => other.inviterLog.allow.length === 1, 'the Allow prompt');
    expect(a.joinerLog.notices).toEqual([]);
    expect(other.inviterLog.allow).toEqual([['Alex', 'Pixel 9']]);
    await otherInviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => other.inviterLog.yesno.length === 1, 'the Yes or No question');
    await otherInviter.yes();
    await eventually(() => other.inviterLog.paired.length === 1, 'the other phone paired');
    await advance(JOIN_POLL_MS);
    await eventually(() => a.joinerLog.paired.length === 1, 'Alex paired');
  });

  it('the inviter stores the joiner name through the pairing and a restart (finding 1)', async () => {
    const c = await newCouple('name');
    await pairThrough(c);
    const stored = await c.a.store.load();
    if (stored?.role !== 'inviter' || stored.phase !== 'final') throw new Error('not final');
    expect(stored.join.joinerName).toBe('Sam');
    expect(stored.join.joinerModel).toBe('Pixel 9');
    // After a reboot the driver reads the same record and still reports the name.
    const again = await c.a.startInviter({ name: 'Alex' });
    await again.restart();
    await quiesce();
    const after = await c.a.store.load();
    if (after?.role !== 'inviter' || after.phase !== 'final') throw new Error('not final');
    expect(after.join.joinerName).toBe('Sam');
  });

  it('a poll after the welcome was deleted reads approved_gone and the joiner keeps waiting', async () => {
    const c = await newCouple('gone');
    const { a, b, inviter, joiner } = c;
    await inviter.start();
    await eventually(() => a.inviterLog.qrs.length === 1, 'the QR');
    await joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt');
    await inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    expect(b.transport.joinStatuses).toEqual(['approved']);

    // The relay still says `approved`, but with no fields: B deleted the welcome.
    await advance(JOIN_POLL_MS);
    await eventually(() => b.transport.joinStatuses.length === 2, 'the next poll');
    expect(b.transport.joinStatuses).toEqual(['approved', 'approved_gone']);
    expect(b.joinerLog.startOver).toEqual([]);
    expect(joiner.phase()).toBe('joining');
    await expectConfirmingBeforeYes(c);

    await inviter.yes();
    await eventually(() => a.inviterLog.paired.length === 1, 'A paired');
    await advance(JOIN_POLL_MS);
    await eventually(() => b.joinerLog.paired.length === 1, 'B paired');
    expect(b.transport.joinStatuses.slice(-1)).toEqual(['final']);
  });
});
