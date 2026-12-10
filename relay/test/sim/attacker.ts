// Someone who photographed the QR: it has the pairing secret `s` (so the join token, the MAC key
// and the name key) but no phone running the real driver. It talks to the relay with raw requests
// and builds every message with core's own pairing helpers, so what it posts is as valid as a real
// joiner's. What it lacks is the inviter's human: nothing it holds makes A show "Allow" or "Yes".

import {
  confirmKey,
  confirmMac,
  decodeQr,
  deviceIdOf,
  derivePairing,
  encodeDR,
  joinHash,
  joinMac,
  makeDeviceRecord,
  openWelcome,
  sealName,
  sigJoinInput,
} from '@buridan/core';
import type { JoinFields, OpenedWelcome } from '@buridan/core';
import { exports } from 'cloudflare:workers';
import { HOST, b64u } from '../fixtures';
import { decodeB64u } from '../client';
import { FakeKeys, FakeRandom } from '../../../core/test/sync/fakes';

const worker = exports.default;

/** What the relay answered: the status code and the parsed body. */
export type RawReply = { status: number; json: Record<string, unknown> };

async function raw(req: Request): Promise<RawReply> {
  const res = await worker.fetch(req);
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    const parsed: unknown = text === '' ? {} : JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null) json = parsed as Record<string, unknown>;
  } catch {
    // leave it empty
  }
  return { status: res.status, json };
}

export class Attacker {
  readonly keys = new FakeKeys();
  readonly name: string;
  readonly coupleId: Uint8Array;
  readonly inviterFp: Uint8Array;
  readonly pairing: ReturnType<typeof derivePairing>;
  /** The attacker's own encoded device record (slot 1). */
  drJoiner: Uint8Array = new Uint8Array(0);
  /** The join as posted, once `join()` ran. */
  fields: Required<JoinFields> | null = null;
  joinId: Uint8Array | null = null;
  /** The opened welcome, once `openWelcome()` ran. */
  opened: OpenedWelcome | null = null;
  private welcomeBlob: Uint8Array | null = null;
  private readonly random: FakeRandom;

  /** `qr` is the 84 bytes A's screen showed; `seed` makes the attacker's keys reproducible. */
  constructor(qr: Uint8Array, name: string, seed: number) {
    const q = decodeQr(qr.slice());
    this.coupleId = q.coupleId;
    this.inviterFp = q.inviterFp;
    this.pairing = derivePairing(q.s, q.coupleId);
    this.name = name;
    this.random = new FakeRandom(seed);
  }

  private path(rest = ''): string {
    return `https://${HOST}/v1/spaces/${b64u(this.coupleId)}${rest}`;
  }

  /** A valid join under the attacker's own keys: real MAC, real signature, a name it chose. */
  async join(): Promise<RawReply> {
    const { signPk, kemPk } = await this.keys.generateDevice({
      sign: this.random.bytes(32),
      kem: this.random.bytes(32),
    });
    const dr = makeDeviceRecord({ slot: 1, signPk, kemPk });
    this.drJoiner = encodeDR(dr);
    const nameNonce = this.random.bytes(24);
    const base: JoinFields = {
      coupleId: this.coupleId,
      pairId: this.pairing.pairId,
      drJoiner: this.drJoiner,
      nameNonce,
      nameCt: sealName({
        kn: this.pairing.kn,
        nameNonce,
        coupleId: this.coupleId,
        deviceId: deviceIdOf(signPk),
        displayName: this.name,
        deviceModel: 'Burner',
      }),
    };
    const mac = joinMac(this.pairing.mk, base);
    const sigJoin = await this.keys.sign(sigJoinInput(base));
    this.fields = { ...base, mac, sigJoin } as Required<JoinFields>;
    const reply = await raw(
      new Request(this.path('/joins'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jt: b64u(this.pairing.jt),
          DR_joiner: b64u(this.drJoiner),
          name_nonce: b64u(nameNonce),
          name_ct: b64u(this.fields.nameCt),
          mac: b64u(mac),
          sig_join: b64u(sigJoin),
        }),
      }),
    );
    if (reply.status === 201 || reply.status === 202) {
      this.joinId = decodeB64u(String(reply.json.join_id));
    }
    return reply;
  }

  /** The join status, as a joiner polls it (the token rides in the `jt` header). */
  async poll(): Promise<RawReply> {
    if (!this.joinId) throw new Error('join first');
    return raw(
      new Request(this.path(`/joins/${b64u(this.joinId)}`), {
        headers: { jt: b64u(this.pairing.jt) },
      }),
    );
  }

  /** Opens the welcome from a poll reply with the attacker's own key, as a real joiner does. */
  async openFrom(reply: RawReply): Promise<OpenedWelcome> {
    if (!this.fields || reply.json.status !== 'approved') throw new Error('no welcome to open');
    const welcome = decodeB64u(String(reply.json.welcome));
    const kemSk = await this.keys.kemSecret();
    try {
      this.opened = openWelcome({
        kemSk,
        sk: this.pairing.sk,
        welcome,
        welcomeSig: decodeB64u(String(reply.json.welcome_sig)),
        coupleId: this.coupleId,
        pairId: this.pairing.pairId,
        inviterId: decodeB64u(String(reply.json.inviter_id)),
        inviterFp: this.inviterFp,
        drJoiner: this.drJoiner,
        joinHash: joinHash(this.fields),
      });
    } finally {
      kemSk.fill(0);
    }
    this.welcomeBlob = welcome;
    return this.opened;
  }

  /** The CONFIRM an opened welcome allows: only someone who holds CK_1 can build it. */
  confirm(): Uint8Array {
    if (!this.opened || !this.fields || !this.welcomeBlob)
      throw new Error('open the welcome first');
    const key = confirmKey(this.opened.ck, this.coupleId);
    try {
      return confirmMac({
        confirmKey: key,
        coupleId: this.coupleId,
        pairId: this.pairing.pairId,
        joinHash: joinHash(this.fields),
        welcomeBlob: this.welcomeBlob,
      });
    } finally {
      key.fill(0);
    }
  }

  /** Posts a CONFIRM (any bytes) for the attacker's join. */
  async postConfirm(confirm: Uint8Array): Promise<RawReply> {
    if (!this.joinId) throw new Error('join first');
    return raw(
      new Request(this.path(`/joins/${b64u(this.joinId)}/confirm`), {
        method: 'POST',
        headers: { 'content-type': 'application/json', jt: b64u(this.pairing.jt) },
        body: JSON.stringify({ confirm: b64u(confirm) }),
      }),
    );
  }
}
