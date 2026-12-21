// What the Us sheet and the avatars button show, from one `UsSnapshot` (pairing-screens plan, Task 24;
// design 6.4). Pure: no React, no clock, no platform. The words come from `copy.ts`. The partner's name
// is handed on raw because the component that draws it (`PeerCard`) sanitises it; nothing here puts it
// into a sentence.
//
// Rows by mode:
//   solo      invite, join. No Leave, no connection line.
//   paired    names, the connection line, the notices, the earlier ideas row (only when there are
//             earlier ideas), Leave.
//   readonly  the ended entry (Task 28). No Leave.
//   lost      the recovery entry (Task 31). No Leave.
// Rename is deferred (owner decision): the model has no name control.

import type { SyncNoticeView } from './notice-map';
import { visibleNotices } from './notice-map';
import { COPY } from './copy';
import { spaceStatus } from './space-model';
import type { UsSnapshot } from './us-session';
import type { IconName } from '../icons/Icon';

export type UsRowKind = 'invite' | 'join' | 'earlier' | 'leave' | 'ended' | 'recovery';

export type ConnectionLine = {
  readonly status: UsSnapshot['status'];
  readonly text: string;
  /** Never colour alone: the line has an icon and words. */
  readonly icon: IconName;
};

export type UsModel = {
  readonly mode: UsSnapshot['mode'];
  /** Whose list this is on this phone: the person's own name, or null before one is set. */
  readonly selfName: string | null;
  /** The partner's raw, untrusted name, or null when there is no partner. Sanitised where drawn. */
  readonly partnerName: string | null;
  /** Only a paired phone has a connection to describe. */
  readonly connection: ConnectionLine | null;
  readonly notices: readonly SyncNoticeView[];
  readonly earlierIdeaCount: number;
  /** In display order. */
  readonly rows: readonly UsRowKind[];
  /** A notice or a banner is active: the avatars button shows its badge. */
  readonly attention: boolean;
};

const CONNECTION: Record<UsSnapshot['status'], { text: string; icon: IconName }> = {
  live: { text: COPY.us.status.live, icon: 'circle-check' },
  catching_up: { text: COPY.us.status.catching_up, icon: 'refresh-cw' },
  connecting: { text: COPY.extra.statusConnecting, icon: 'refresh-cw' },
  offline: { text: COPY.us.status.offline, icon: 'triangle-alert' },
};

/** The notices the sheet lists now. A `gap` shows once its first-seen time (the snapshot's) is an hour old. */
export function usNotices(s: UsSnapshot): readonly SyncNoticeView[] {
  return visibleNotices(s.notices, {
    partnerName: s.partner?.name ?? null,
    partnerDeviceId: s.partner?.deviceId ?? null,
    nowMs: s.nowMs,
    firstSeenMs: s.firstSeenMs,
  });
}

/** True while a notice with words or any banner is active. The badge and its accessible name follow it. */
export function usNeedsAttention(s: UsSnapshot): boolean {
  return usNotices(s).length > 0 || spaceStatus(s).banner !== 'none';
}

function rowsFor(s: UsSnapshot): readonly UsRowKind[] {
  switch (s.mode) {
    case 'solo':
      return ['invite', 'join'];
    case 'paired':
      return s.earlierIdeaCount > 0 ? ['earlier', 'leave'] : ['leave'];
    case 'readonly':
      // A read-only copy with no ended record is shown as lost (space-model), so it gets recovery.
      return s.ended === null ? ['recovery'] : ['ended'];
    case 'lost':
      return ['recovery'];
  }
}

export function usModel(s: UsSnapshot): UsModel {
  return {
    mode: s.mode,
    selfName: s.selfName,
    partnerName: s.partner === null ? null : s.partner.name,
    connection: s.mode === 'paired' ? { status: s.status, ...CONNECTION[s.status] } : null,
    notices: usNotices(s),
    earlierIdeaCount: s.earlierIdeaCount,
    rows: rowsFor(s),
    attention: usNeedsAttention(s),
  };
}

/** The routes the rows open. Three are built by later tasks; the paths are reserved here. */
export const US_ROUTES = {
  invite: '/pair/invite',
  join: '/pair/join',
  /** Task 30. */
  earlier: '/earlier',
  /** Task 28. */
  ended: '/ended',
  /** Task 31. */
  recovery: '/recovery',
  /** This sheet. */
  us: '/us',
} as const;
