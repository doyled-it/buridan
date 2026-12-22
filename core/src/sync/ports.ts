// Ports of the pairing drivers (qr-pairing design, "Driver and ports"). Core defines the shapes;
// the app and the simulation supply the implementations. This file holds interfaces and data
// types only: no I/O, no clock, no randomness. The per-session event and effect unions live with
// each session, not here.

import type { InviterLock, InviterPhase } from './inviter';
import type { DeviceRecord, RosterEntry } from './layouts';

// ---- Relay errors and results ----

/** Every error code of sync protocol section 5, including the ones reserved for 1b. */
export type RelayErrorCode =
  | 'bad_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'exists'
  | 'gone'
  | 'expired'
  | 'used'
  | 'rate_limited'
  | 'quota_full'
  | 'too_large'
  | 'counter_gap'
  | 'unsupported_version'
  | 'clock_skew'
  | 'pair_aborted'
  | 'stale_epoch'
  | 'future_epoch'
  | 'epoch_conflict'
  | 'final_counter_stale'
  | 'frozen'
  | 'personal_full'
  | 'revoked'
  | 'not_confirmed';

/** A relay refusal, the `{ error: code }` body of section 5 with its optional extras. */
export type RelayFailure = {
  ok: false;
  error: RelayErrorCode;
  /** From `retry_after_ms` on `rate_limited`. */
  retryAfterMs?: number;
  /** From `server_time` on `clock_skew`, in ms. */
  serverTimeMs?: bigint;
};

/** A call's outcome: its success fields, or a relay refusal. A transport fault rejects the promise. */
export type RelayResult<T extends object = Record<never, never>> =
  ({ ok: true } & T) | RelayFailure;

// ---- Request and message shapes (spec 5.1 and 5.2; base64url is the Transport's job) ----

/** The fields of a join, as the joiner posts them (`POST joins`, without `jt`). */
export type JoinBody = {
  /** The joiner's encoded DR (1265 bytes, slot 1). */
  drJoiner: Uint8Array;
  nameNonce: Uint8Array;
  nameCt: Uint8Array;
  /** JOIN_MAC, 32 bytes. */
  mac: Uint8Array;
  /** SIG_JOIN, 64 bytes. */
  sigJoin: Uint8Array;
};

/** A join as the inviter receives it: the body plus the relay's join id (16 bytes). */
export type JoinRequestFields = JoinBody & { joinId: Uint8Array };

export type CreateSpaceRequest = {
  coupleId: Uint8Array;
  coupleNonce: Uint8Array;
  /** The creator's DR, slot 0. */
  dr: DeviceRecord;
};

export type PutInviteRequest = {
  coupleId: Uint8Array;
  /** VERIFIER = SHA-256(Z("pair-verifier") || jt), 32 bytes. */
  verifier: Uint8Array;
  /** The inviter's QR deadline in ms; the relay's expiry is advisory. */
  expiresAtMs: bigint;
};

export type PostJoinRequest = { coupleId: Uint8Array; jt: Uint8Array } & JoinBody;

/** The joiner's calls carry `jt` in a header and name the join. */
export type JoinerCall = { coupleId: Uint8Array; joinId: Uint8Array; jt: Uint8Array };

/** The inviter's calls are signed by its device and name the join. */
export type InviterCall = { coupleId: Uint8Array; joinId: Uint8Array };

export type PutDecisionRequest = InviterCall &
  (
    | { approve: true; welcome: Uint8Array; welcomeSig: Uint8Array }
    | { approve: false; welcome?: undefined; welcomeSig?: undefined }
  );

export type PostConfirmRequest = JoinerCall & { confirm: Uint8Array };

export type DeleteSpaceRequest = {
  coupleId: Uint8Array;
  /** `deleted_at` of SIG_LEAVE, in ms. The Transport signs it through `Keys`. */
  deletedAtMs: bigint;
};

/**
 * `GET joins/{j}`: the joiner's poll. `inviterId` and the welcome ride only with `approved`.
 *
 * `approved_gone` is the relay's `approved` after the joiner deleted the welcome: the status has
 * no fields left. The Transport maps a field-less `approved` to it, so `approved` always carries
 * a welcome.
 */
export type JoinStatus =
  | { status: 'pending' | 'final' | 'aborted' | 'expired' | 'approved_gone' }
  | {
      status: 'approved';
      /** The inviter's device_id (16 bytes), which AAD_WELCOME binds. */
      inviterId: Uint8Array;
      welcome: Uint8Array;
      welcomeSig: Uint8Array;
    };

/**
 * A frame on the inviter's WebSocket (spec 5.1). `ops`, `ready` and the like are the sync
 * client's business and never reach this stream.
 */
export type RelayMessage =
  | ({ t: 'join_request' } & JoinRequestFields)
  | { t: 'join_confirm'; joinId: Uint8Array; confirm: Uint8Array }
  /** A second join attempt on the same invite was refused; the inviter checks it (6.2 step 3). */
  | ({ t: 'join_extra' } & JoinRequestFields)
  | { t: 'space_deleted'; deletedAtMs: bigint };

/**
 * The relay, one method per pairing call (spec 5.2) plus the inviter's frame stream.
 *
 * Authentication is the implementation's job. It signs SIG_CREATE and SIG_HTTP with `Keys` and
 * reads time from `Clock`; the joiner's calls carry `jt` in the `jt` header. The request types
 * hold the semantic fields only.
 *
 * A relay refusal comes back as `{ ok: false, error }`. A transport fault (no network, a closed
 * socket) rejects the promise; the driver treats that as "try again later".
 */
export interface Transport {
  /** `POST /spaces` (SIG_CREATE). */
  createSpace(
    r: CreateSpaceRequest,
  ): Promise<
    RelayResult<{ unpairedExpiresAtMs: bigint; limits: Readonly<Record<string, number>> }>
  >;
  /** `PUT /spaces/{c}/invite`. Replaces any older invite. */
  putInvite(r: PutInviteRequest): Promise<RelayResult>;
  /** `POST /spaces/{c}/joins` (joiner, `jt` in the body). */
  postJoin(r: PostJoinRequest): Promise<RelayResult<{ joinId: Uint8Array }>>;
  /** `GET /spaces/{c}/joins/{j}` (joiner, `jt` header). */
  getJoin(r: JoinerCall): Promise<RelayResult<{ join: JoinStatus }>>;
  /** `DELETE /spaces/{c}/joins/{j}/welcome` (joiner). */
  deleteWelcome(r: JoinerCall): Promise<RelayResult>;
  /** `POST /spaces/{c}/joins/{j}/decision` (inviter): Allow with the welcome, or Deny. */
  putDecision(r: PutDecisionRequest): Promise<RelayResult>;
  /** `POST /spaces/{c}/joins/{j}/confirm` (joiner). */
  postConfirm(r: PostConfirmRequest): Promise<RelayResult>;
  /** `POST /spaces/{c}/joins/{j}/finalize` (inviter, after the human tapped Yes). */
  finalize(r: InviterCall): Promise<RelayResult>;
  /** `POST /spaces/{c}/joins/{j}/abort` (inviter). */
  abort(r: InviterCall): Promise<RelayResult>;
  /** `DELETE /spaces/{c}` (inviter; SIG_LEAVE). */
  deleteSpace(r: DeleteSpaceRequest): Promise<RelayResult>;

  /**
   * The inviter's frames: `join_request`, `join_confirm`, `join_extra` and `space_deleted`.
   *
   * The stream survives reconnects: the implementation reconnects and re-authenticates by itself
   * and keeps yielding. After a reconnect the relay re-sends its pending frames in a fixed order
   * (`join_request`, then `join_confirm`, then `join_extra`), so a consumer must treat every
   * frame as possibly repeated. It ends only when the space is deleted or the implementation is
   * closed.
   *
   * `coupleId` is the id of the space whose pairing frames to receive. A restarted phone calls
   * this without having created or joined a space in this process, so the implementation cannot
   * learn the id from an earlier call.
   */
  messages(coupleId: Uint8Array): AsyncIterable<RelayMessage>;
}

// ---- Keys ----

/**
 * A phone's device keys. The Ed25519 and X-Wing secret halves stay inside; the driver supplies
 * seeds from `Random` and gets the public halves back.
 *
 * The implementation durably stores its own device keys when it generates them (the app's `Keys`
 * uses secure storage) and forgets them only on `discard`. The joiner's `persist_paired` effect
 * therefore carries only CK_1, the couple_nonce and the roster, never a device key.
 */
export interface Keys {
  /** Derives the Ed25519 and X-Wing keypairs from the two 32-byte seeds and keeps the secrets. */
  generateDevice(seeds: {
    sign: Uint8Array;
    kem: Uint8Array;
  }): Promise<{ signPk: Uint8Array; kemPk: Uint8Array }>;
  /** The Ed25519 public key of the generated device. Rejects before `generateDevice`. */
  signPk(): Promise<Uint8Array>;
  /** An Ed25519 signature over `message` with the device key. */
  sign(message: Uint8Array): Promise<Uint8Array>;
  /**
   * The X-Wing secret key (32 bytes). This is the single deliberate place a KEM secret leaves
   * `Keys`: pass it straight to `openWelcome` as `kemSk` and zero it afterwards. Never store it,
   * log it or put it in an effect.
   */
  kemSecret(): Promise<Uint8Array>;
  /** Forgets the generated keys (pairing abandoned or failed). */
  discard(): Promise<void>;
}

// ---- Time and randomness ----

/** Wall-clock time in ms since the epoch. */
export interface Clock {
  now(): bigint;
}

/**
 * Deadlines. The simulation advances it together with the relay's test clock.
 *
 * A deadline already in the past fires on the next tick. The drivers rely on this on restart: a
 * stored record whose deadline passed while the process was down arms its timer and expects the
 * event to arrive.
 */
export interface Timer {
  /** Arms (or re-arms) the timer `id` to fire at `atMs`. */
  set(id: string, atMs: bigint): void;
  cancel(id: string): void;
  /** Registers the callback for every timer that fires. */
  onFire(cb: (id: string) => void): void;
}

export interface Random {
  bytes(n: number): Uint8Array;
}

// ---- Store ----

/** The locked or pending join an inviter keeps, with the human-facing name it carried. */
export type PersistedJoin = JoinRequestFields & {
  /** The joiner's display name and device model, opened from `name_ct` (display only). */
  joinerName: string;
  joinerModel: string;
};

type InviterBase = { role: 'inviter'; coupleNonce: Uint8Array };

/** What the inviter keeps between steps (6.2 step 1 set, plus what a restart needs). */
export type PersistedInviter =
  | (InviterBase & { phase: Extract<InviterPhase, 'idle'> })
  | (InviterBase & {
      phase: Extract<InviterPhase, 'invite'>;
      /** The pairing secret `s` of the QR on screen. SECRET. */
      secretS: Uint8Array;
      qrExpiresAtMs: bigint;
    })
  | (InviterBase & {
      phase: Extract<InviterPhase, 'locked'>;
      secretS: Uint8Array;
      lock: InviterLock;
      join: PersistedJoin;
      lockedAtMs: bigint;
    })
  | (InviterBase & {
      phase: Extract<InviterPhase, 'allowed'>;
      secretS: Uint8Array;
      lock: InviterLock;
      join: PersistedJoin;
      /** CK_1, generated at Allow and sealed into the welcome. SECRET. */
      coupleKeyCk: Uint8Array;
      /**
       * Until `confirmed`, the deadline is "a valid CONFIRM within YESNO_TTL of Allow". From the
       * valid CONFIRM on it is the yes/no question's deadline.
       */
      yesNoDeadlineMs: bigint;
      /**
       * SHA-256 of the welcome blob sent at Allow (public, not a secret). A CONFIRM is checked
       * against it, so a restart in `allowed` can still verify one. It is stored before the
       * decision leaves the phone. A record without it has not sent the welcome yet.
       */
      welcomeSha256?: Uint8Array;
      /** A valid CONFIRM arrived and the human was asked. Absent means not yet. */
      confirmed?: boolean;
    })
  | (InviterBase & {
      phase: Extract<InviterPhase, 'final'>;
      join: PersistedJoin;
      /** CK_1, kept for the pre-pairing outbox. SECRET. */
      coupleKeyCk: Uint8Array;
      /**
       * False when the record is first stored. True once `Outbox.enqueuePrePairing` resolved; a
       * restart in `final` with false asks for the enqueue again.
       */
      prePairingEnqueued: boolean;
    });

type JoinerBase = { role: 'joiner'; coupleId: Uint8Array };

/**
 * What the joiner keeps. Before status `final` only non-secret join fields are stored, so a
 * restart can tell the human "start over" (the pairing secret and `CK_1` are memory only). The
 * keys live in `Keys`; the roster and `CK_1` are written once, after `final`.
 */
export type PersistedJoiner =
  | (JoinerBase & {
      phase: 'joining';
      pairId: Uint8Array;
      inviterFp: Uint8Array;
      /** Null until the relay answers `POST joins`. */
      joinId: Uint8Array | null;
      startedAtMs: bigint;
    })
  | (JoinerBase & {
      phase: 'final';
      coupleNonce: Uint8Array;
      epoch: number;
      /** CK_1. SECRET. */
      coupleKeyCk1: Uint8Array;
      roster: RosterEntry[];
    });

export type PersistedPairing = PersistedInviter | PersistedJoiner;

// ---- Sync records (sync-client design, "Ports", "Writing", "Cursor") ----
//
// Counters, seqs and HLC values are bigint (u64). Device ids are lowercase hex (32 characters),
// the key the receiver state and the data model use. Every `Uint8Array` is the caller's to keep
// and change: a Store copies it in and hands out copies, like the pairing record.

/**
 * An op the receiver applied, kept with its exact wire so a later app update that widens the
 * known op types can open it again (`parseWire`, `openInner`, `applyOp`).
 */
export type PersistedOp = {
  /**
   * Position in the order the client applied the op (1, 2, 3 ...). Replaying `ops` by `order`
   * rebuilds the model; the client assigns it, a Store only keeps it.
   */
  order: number;
  /** The author's device id, lowercase hex. */
  device: string;
  /** The author's counter for the op. */
  counter: bigint;
  /** The exact envelope bytes as the relay delivered them. */
  wire: Uint8Array;
};

/**
 * An own op sealed and waiting for its echo. The exact wire stays until the echo returns: an `ack`
 * alone never deletes it, because a lying relay can ack and drop (and a re-seal would change the
 * nonce, which the partner's receiver reads as equivocation).
 */
export type PersistedOutboxEntry = {
  /** Our counter for the op; unique within one outbox. */
  counter: bigint;
  /** The exact sealed wire, kept for retransmission. */
  wire: Uint8Array;
  /** The op came back in an `ops` frame and its hash matched. */
  echoed: boolean;
};

/**
 * An op written before pairing, stored unsealed because nothing may be sealed under `CK_1` before
 * Yes. Counters are device-local (1..n) and survive an aborted pairing. It lives in the device's
 * `PersistedSolo`, never under a couple id: a phone writes before any space exists.
 */
export type PersistedPrePairingOp = {
  counter: bigint;
  /** The HLC value fixed at write time (64-bit packed value). */
  hlc: bigint;
  /** The op type of the draft (a data op type). */
  opType: number;
  /** The payload JSON text, exactly as written. */
  payload: string;
};

/**
 * What a phone keeps of its own writes before it is paired (sync-client design, "Pre-pairing
 * ops"). It is keyed by device id, not by couple, because the ops are written before any space
 * exists and must survive an aborted pairing into a NEW space.
 *
 * `ops` holds every op written so far, ascending by `counter` (1..n, no gaps), unsealed. Sealing
 * them into a couple's outbox does not delete them: they stay so that a later space can seal the
 * same counters under its own key. `sealedInto` names the couple whose outbox holds them now; once
 * it is set, solo writes are refused and the app writes through the `SyncClient`.
 */
export type PersistedSolo = {
  /** 16 bytes, the phone's device id. */
  deviceId: Uint8Array;
  /** The highest counter allocated (0n when none); equals the last op's counter. */
  localCounter: bigint;
  /** The last HLC value an op was written with (0n when none). */
  hlc: bigint;
  /** Unsealed ops, ascending by `counter`. */
  ops: PersistedPrePairingOp[];
  /** The couple (16 bytes) whose outbox holds these ops sealed. Absent until the Yes of a pairing. */
  sealedInto?: Uint8Array;
};

/** `PersistedSolo` without its ops: what a write needs to know to append, read in one statement. */
export type PersistedSoloHead = Omit<PersistedSolo, 'ops'>;

/**
 * New solo ops to add to the record of `deviceId` (`StoreBatch.soloAppend`). The record must be at
 * `fromCounter` (0n when it does not exist yet) and not sealed, `ops` are exactly counters
 * `fromCounter + 1 .. localCounter` in order (at least one), and `hlc` replaces the record's.
 */
export type SoloAppend = {
  deviceId: Uint8Array;
  fromCounter: bigint;
  localCounter: bigint;
  hlc: bigint;
  ops: PersistedPrePairingOp[];
};

/**
 * The end-of-space evidence (sync protocol 5.2): the handshakes the relay refused with `not_found`
 * since the last successful `ready`. The space counts as ended only after 24 hours of attempts
 * across at least 3 distinct app launches, and only the app decides that.
 */
export type PersistedUnreachable = {
  /** Time of the first refused handshake of this streak, in ms. */
  sinceMs: bigint;
  /** How many handshakes were refused. */
  attempts: number;
  /** In how many distinct launches (see `lastLaunch`) a handshake was refused. */
  launches: number;
  /** The id of the launch that recorded the latest attempt (hex, drawn from `Random`). */
  lastLaunch: string;
};

/**
 * Everything the sync client keeps for one couple. It is the sum of the batches committed so far;
 * `loadSync` returns it whole. Before the first commit the Store has none (`loadSync` is null).
 */
export type PersistedSync = {
  /**
   * The receiver state as `encodeReceiverState` wrote it, or null until the first commit that
   * names one.
   */
  receiver: string | null;
  /** Every applied op, ascending by `order`. */
  ops: PersistedOp[];
  /** Own ops not yet removed, ascending by `counter`. */
  outbox: PersistedOutboxEntry[];
  /**
   * The catch-up cursor: the `since` of the next `hello`. Never past a frame whose item the
   * receiver did not retain. 0n at the start.
   */
  since: bigint;
  /** The highest counter this device has allocated (0n when none). */
  localCounter: bigint;
  /** The last HLC value this device issued or merged (64-bit packed value, 0n at the start). */
  hlc: bigint;
  /**
   * Per stream (author device id, hex): the relay seq of the first frame whose item the receiver
   * did not retain (`stream_stopped`, `pending_full`, `dropped_bad_sig`). A resume catches up
   * from the lowest of these minus 1. Absent means nothing unresolved.
   */
  firstUnretained: Record<string, bigint>;
  /**
   * Per author (device id, hex): the relay seq of that author's last applied op. A gap past
   * `GAP_TIMEOUT_MS` re-requests from here.
   */
  lastAppliedSeq: Record<string, bigint>;
  /** The refused-handshake streak; absent when the last handshake got through or none failed. */
  unreachable?: PersistedUnreachable;
};

/**
 * One commit's change to the sync set of one couple (`StoreBatch.sync`). Omitted fields are left
 * as they are. The list parts append and the maps replace, so a Store never merges maps:
 *
 * - `receiver`: replaces the serialized receiver state.
 * - `appliedOps`: appended to `ops` in the given order.
 * - `outbox.add`: inserts entries with `echoed: false` (an existing counter is replaced);
 *   `outbox.echoed`: marks entries echoed (unknown counters are ignored); `outbox.remove`:
 *   deletes entries (unknown counters are ignored). Applied in that order.
 * - `since`, `localCounter`, `hlc`: replace the value.
 * - `firstUnretained`, `lastAppliedSeq`: replace the whole map (the caller sends the full map).
 * - `unreachable`: replaces the refused-handshake streak; `null` clears it.
 *
 * A Store that has no set for `coupleId` starts from the defaults of `PersistedSync` (null
 * receiver, empty lists and maps, zeros), so the first batch may name only some fields.
 */
export type SyncBatch = {
  /** 16 bytes: the couple the set belongs to. */
  coupleId: Uint8Array;
  receiver?: string;
  appliedOps?: PersistedOp[];
  outbox?: {
    add?: Array<{ counter: bigint; wire: Uint8Array }>;
    echoed?: bigint[];
    remove?: bigint[];
  };
  since?: bigint;
  localCounter?: bigint;
  hlc?: bigint;
  firstUnretained?: Record<string, bigint>;
  lastAppliedSeq?: Record<string, bigint>;
  unreachable?: PersistedUnreachable | null;
};

/** One atomic write. Omitted fields are left as they are. */
export type StoreBatch = {
  /** Replaces the pairing record; `null` deletes it. */
  pairing?: PersistedPairing | null;
  /**
   * The sync set of this couple is deleted (a pairing that was abandoned, or a space that was
   * left). Applied before `sync`, so one commit can move a set to a new couple id.
   */
  dropSync?: Uint8Array;
  /** A change to the sync set of one couple. */
  sync?: SyncBatch;
  /**
   * Replaces the whole solo record of `solo.deviceId` (there is no partial change). Applied with
   * the rest of the batch, so one commit can seal the solo ops into a couple's outbox and mark
   * the record sealed.
   */
  solo?: PersistedSolo;
  /**
   * Adds ops to the solo record without rewriting it: the cost is the size of the append, not of
   * the record. The record must be at `fromCounter` and not sealed, and the batch must not also
   * carry `solo`; the commit rejects with nothing applied otherwise. The result is the record a
   * whole-record `solo` replace of the same ops would leave.
   */
  soloAppend?: SoloAppend;
};

export interface Store {
  /**
   * The persisted pairing record, or null when there is none. The record is the caller's to keep
   * and change: an implementation must return buffers it does not retain (a copy), because the
   * drivers zero-fill the secrets they hold.
   */
  load(): Promise<PersistedPairing | null>;
  /**
   * The sync set of one couple, or null before the first commit that wrote one. The same copy
   * contract as `load`: nothing in the result is shared with the Store.
   */
  loadSync(coupleId: Uint8Array): Promise<PersistedSync | null>;
  /**
   * Applies the whole batch or none of it: the pairing record, the dropped set and every part of
   * `sync` (receiver state, applied ops, outbox changes, cursor, counter and HLC, the two seq
   * maps) and the solo record (whole, or an append) are written together or not at all, and a crash or a rejection
   * leaves the old set, never a mix. The driver awaits it before running the next effect. The
   * caller may zero-fill the buffers it passed once the call settles, so an implementation must
   * copy them in (or serialize them before it resolves) and never keep a reference to a buffer it
   * was given.
   */
  commit(batch: StoreBatch): Promise<void>;
  /**
   * The pre-pairing record of one device, or null before its first solo write. The same copy
   * contract as `load`.
   */
  loadSolo(deviceId: Uint8Array): Promise<PersistedSolo | null>;
  /**
   * The same record without its ops, or null before the first solo write. One cheap read whose
   * cost does not grow with the number of ops. The same copy contract as `load`.
   */
  loadSoloHead(deviceId: Uint8Array): Promise<PersistedSoloHead | null>;
}

// ---- Outbox ----

/** The hook the sync client implements for the inviter after Yes. */
export interface Outbox {
  /**
   * Seals and queues A's pre-pairing ops under `coupleKey` and a `device_add` for B, in the space
   * `coupleId` (the 16 byte id of the space this pairing created). Resolves after one durable
   * commit; the ordinary drain uploads.
   *
   * Must be idempotent: the driver calls it again after a crash between the call and the
   * pairing record noting it, and a second call for the same pairing must not duplicate ops.
   */
  enqueuePrePairing(p: {
    coupleId: Uint8Array;
    coupleKey: Uint8Array;
    deviceAddFor: DeviceRecord;
  }): Promise<void>;
}

// ---- Sync transport (sync protocol 5.1) ----

/**
 * Why a connection ended, or why `open` could not produce one. A closed set: the driver decides
 * per kind whether to back off, wait, or surface a status.
 */
export type SyncCloseReason =
  /** The relay refused the session for the phone's clock. Shown, not retried in a loop. */
  | { kind: 'clock_skew'; serverTimeMs?: bigint }
  /** `hello` came too soon after a full catch-up; wait `retryAfterMs` and try again. */
  | { kind: 'rate_limited'; retryAfterMs: number }
  /** The relay does not know the couple. */
  | { kind: 'not_found' }
  /** The couple left and only the tombstone remains. */
  | { kind: 'gone' }
  /** Signature, device or hello rejected. */
  | { kind: 'unauthenticated' }
  /** The relay speaks no protocol version this client does. */
  | { kind: 'unsupported_version' }
  /** The relay called a frame malformed; a client bug or a hostile relay. */
  | { kind: 'bad_request' }
  /** The relay closed normally (space ended or expired). */
  | { kind: 'ended' }
  /** The socket failed or could not be opened: try again later. */
  | { kind: 'network' };

/**
 * What the relay sent first (`challenge`) and what the driver needs for SIG_WS. The driver builds
 * `sigWsInput({ coupleId, origin, nonce, deviceId, proto, epoch, since })`, signs it through
 * `Keys.sign` and passes the signature to `hello`. `coupleId`, `deviceId` and `since` are the ones
 * given to `open`; the transport sends exactly those in the hello.
 */
export type SyncChallenge = {
  /** 32 bytes. */
  nonce: Uint8Array;
  /** The relay Host the socket connected to, framed as `originOf` frames it (LEN16 + bytes). */
  origin: Uint8Array;
  /** The relay's clock in ms, for a skew check before the hello. */
  timeMs: bigint;
  protoMin: number;
  protoMax: number;
};

/** A parsed frame from the relay. The transport decodes base64url and the decimal strings. */
export type SyncFrame =
  | {
      t: 'ready';
      /** Seq of the newest op in the relay's log (0n when empty). */
      headSeq: bigint;
      /** The highest counter of this device the relay holds (rollback check). */
      yourLastCounter: bigint;
      expiresAtMs: bigint;
      /** Advisory. */
      partnerOnline: boolean;
    }
  /** A catch-up batch or a live op. Own ops are included. Items arrive in seq order. */
  | { t: 'ops'; items: Array<{ seq: bigint; env: Uint8Array }> }
  | { t: 'caught_up'; headSeq: bigint }
  /** `put` accepted (also for a repeat of an accepted op, with its original seq). */
  | { t: 'ack'; id: string; seq: bigint }
  | {
      t: 'nack';
      /** The id of the `put`, absent when the relay could not read one. */
      id?: string;
      code: RelayErrorCode;
      /** From `retry_after_ms` on `rate_limited`. */
      retryAfterMs?: number;
      /** From `expected` on `counter_gap`: the counter the relay wants next. */
      expected?: bigint;
    }
  /** The partner made its move. */
  | { t: 'hint'; tsMs: bigint }
  /** The couple left. The connection closes after this frame. */
  | { t: 'space_deleted'; deletedAtMs: bigint }
  /**
   * The connection ended (an error frame with its close, a normal close, or a socket failure).
   * Always the last frame of `frames`, and only when the relay or the network ended it: a
   * `close()` by the client ends the stream with no `closed` frame.
   */
  | { t: 'closed'; reason: SyncCloseReason };

/** One open WebSocket to the relay, from the challenge to the close. */
export interface SyncConnection {
  /** The relay's challenge, received before `open` resolved. */
  readonly challenge: SyncChallenge;
  /**
   * Answers the challenge: sends `hello` with this signature (SIG_WS over `challenge`) and the
   * `coupleId`, `deviceId` and `since` given to `open`. Call it once. The relay's reply (`ready`
   * and the catch-up, or a refusal) arrives on `frames`.
   */
  hello(p: { proto: number; epoch: number; sig: Uint8Array }): void;
  /**
   * The relay's frames in arrival order, ending with `closed` (or without it after `close()`).
   * One consumer: iterate it once. The `challenge` frame is not in it.
   */
  readonly frames: AsyncIterable<SyncFrame>;
  /**
   * Sends a `put` for the exact `wire`. `id` is the caller's string and comes back on the `ack` or
   * `nack`. Fire and forget: a connection that is down drops the put and the outbox keeps the wire.
   * The implementation serializes `wire` before it returns.
   */
  put(id: string, wire: Uint8Array): void;
  /** Sends a `hint` (the partner's move). Dropped when the connection is down. */
  hint(): void;
  /** Closes the socket. No `closed` frame follows; `frames` ends. */
  close(): void;
}

/**
 * The relay's WebSocket for one couple. Pairing frames (join_request and the like) belong to
 * `Transport.messages` and never reach this port.
 */
export interface SyncTransport {
  /**
   * Opens the socket and waits for the relay's `challenge`. A refusal at the upgrade
   * (`not_found`, `gone`), a socket that fails or closes before the challenge (`network`, or the
   * relay's reason) comes back as `{ ok: false, reason }`; this call does not reject for them.
   */
  open(p: {
    coupleId: Uint8Array;
    deviceId: Uint8Array;
    /** The catch-up cursor the hello will carry. */
    since: bigint;
  }): Promise<{ ok: true; connection: SyncConnection } | { ok: false; reason: SyncCloseReason }>;
}
