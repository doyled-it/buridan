import type { Hlc } from './hlc';
import { HlcClock } from './hlc';
import type {
  Conditions,
  FieldName,
  FieldValue,
  Kind,
  Reaction,
  SettingKey,
  SettingValue,
} from './kinds';
import { LIMITS } from './kinds';
import { OP, parseOp } from './payloads';
import type { ModelState } from './state';
import { observedLabelTags } from './views';

/** An op the local phone wants to write. The sync layer adds device and counter when it seals it. */
export interface OpDraft {
  type: number;
  payload: Record<string, unknown>;
  hlc: Hlc;
}

/**
 * Builds drafts for local changes. Every draft is checked with the same
 * validator the receiving phone uses, so the app cannot write an op the other
 * phone would drop. Ids of earlier-created things come back from the sync layer
 * (an id is the op key of the op that created it).
 */
export class DraftWriter {
  constructor(private readonly clock: HlcClock) {}

  private draft(nowMs: number, type: number, payload: Record<string, unknown>): OpDraft {
    const checked = parseOp(type, payload);
    if (!checked.ok) {
      throw new RangeError(
        `invalid op 0x${type.toString(16)}: ${checked.verdict === 'invalid' ? checked.reason : checked.verdict}`,
      );
    }
    return { type, payload, hlc: this.clock.send(nowMs) };
  }

  ideaCreate(nowMs: number, kind: Kind, fields: Partial<Record<FieldName, FieldValue>>): OpDraft {
    return this.draft(nowMs, OP.IDEA_CREATE, { kind, fields });
  }

  ideaEdit(nowMs: number, idea: string, fields: Partial<Record<FieldName, FieldValue>>): OpDraft {
    return this.draft(nowMs, OP.IDEA_EDIT, { idea, fields });
  }

  ideaDelete(nowMs: number, idea: string): OpDraft {
    return this.draft(nowMs, OP.IDEA_DELETE, { idea });
  }

  ideaRestore(nowMs: number, idea: string): OpDraft {
    return this.draft(nowMs, OP.IDEA_RESTORE, { idea });
  }

  /**
   * Returns null when the label is already on the idea (nothing to write, so tags
   * never pile up). Throws when the idea already has the most labels allowed.
   */
  labelAdd(nowMs: number, state: ModelState, idea: string, label: string): OpDraft | null {
    const tags = state.ideas.get(idea)?.labels;
    const live = tags
      ? [...tags.keys()].filter((id) => observedLabelTags(state, idea, id).length > 0)
      : [];
    if (live.includes(label)) return null;
    if (live.length >= LIMITS.labelsPerIdea) {
      throw new RangeError('an idea can have at most 20 labels');
    }
    return this.draft(nowMs, OP.LABEL_ADD, { idea, label });
  }

  /** Names the adds this phone can see, so it cannot cancel a concurrent add from the partner. */
  labelRemove(nowMs: number, state: ModelState, idea: string, label: string): OpDraft {
    const observed = observedLabelTags(state, idea, label).slice(-LIMITS.observedTags);
    return this.draft(nowMs, OP.LABEL_REMOVE, { idea, label, observed });
  }

  reactionSet(nowMs: number, idea: string, value: Reaction | null): OpDraft {
    return this.draft(nowMs, OP.REACTION_SET, { idea, value });
  }

  labelCreate(nowMs: number, name: string): OpDraft {
    return this.draft(nowMs, OP.LABEL_CREATE, { name });
  }

  labelEdit(nowMs: number, label: string, change: { name?: string; removed?: boolean }): OpDraft {
    return this.draft(nowMs, OP.LABEL_EDIT, { label, ...change });
  }

  settingSet(nowMs: number, key: SettingKey, value: SettingValue): OpDraft {
    return this.draft(nowMs, OP.SETTING_SET, { key, value });
  }

  presetCreate(nowMs: number, name: string, conditions: Conditions): OpDraft {
    return this.draft(nowMs, OP.PRESET_CREATE, { name, conditions });
  }

  presetEdit(
    nowMs: number,
    preset: string,
    change: { name?: string; conditions?: Conditions; deleted?: boolean },
  ): OpDraft {
    return this.draft(nowMs, OP.PRESET_EDIT, { preset, ...change });
  }

  historyAdd(
    nowMs: number,
    entry: { idea: string; name: string; kind: Kind; date: string; decision?: string },
  ): OpDraft {
    return this.draft(nowMs, OP.HISTORY_ADD, entry);
  }

  historyVoid(nowMs: number, entry: string, voided: boolean): OpDraft {
    return this.draft(nowMs, OP.HISTORY_VOID, { entry, voided });
  }

  /**
   * Undoes a "We did it". When both partners tapped it for the same decision
   * there are two entries, so this voids every live one for that decision;
   * otherwise the other would show again.
   */
  historyUndo(nowMs: number, state: ModelState, entry: string): OpDraft[] {
    const target = state.history.get(entry);
    if (!target) throw new RangeError('unknown history entry');
    const keys = [...state.history.values()]
      .filter(
        (e) =>
          e.key === entry ||
          (target.decision !== null && e.decision === target.decision && e.idea === target.idea),
      )
      .filter((e) => state.historyVoid.get(e.key)?.value !== true)
      .map((e) => e.key);
    return keys.map((key) => this.historyVoid(nowMs, key, true));
  }
}
