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

/** One atomic write. Omitted fields are left as they are. */
export type StoreBatch = {
  /** Replaces the pairing record; `null` deletes it. */
  pairing?: PersistedPairing | null;
};

export interface Store {
  /**
   * The persisted pairing record, or null when there is none. The record is the caller's to keep
   * and change: an implementation must return buffers it does not retain (a copy), because the
   * drivers zero-fill the secrets they hold.
   */
  load(): Promise<PersistedPairing | null>;
  /**
   * Applies the whole batch or none of it. The driver awaits it before running the next effect;
   * a rejection leaves the stored state as it was. The caller may zero-fill the buffers it passed
   * once the call settles, so an implementation must copy them in (or serialize them before it
   * resolves) and never keep a reference to a buffer it was given.
   */
  commit(batch: StoreBatch): Promise<void>;
}

// ---- Outbox ----

/** The hook the sync client implements for the inviter after Yes. */
export interface Outbox {
  /**
   * Seals and queues A's pre-pairing ops under `coupleKey` and a `device_add` for B. Resolves
   * after one durable commit; the ordinary drain uploads.
   *
   * Must be idempotent: the driver calls it again after a crash between the call and the
   * pairing record noting it, and a second call for the same pairing must not duplicate ops.
   */
  enqueuePrePairing(p: { coupleKey: Uint8Array; deviceAddFor: DeviceRecord }): Promise<void>;
}
