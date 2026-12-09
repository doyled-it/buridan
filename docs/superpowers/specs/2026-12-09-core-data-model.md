# Buridan: core data model (operations and merge rules)

Date: 2026-12-09. Status: implemented in `core/` by the data-model issue; design
approved by the owner on 2026-12-09. Implements design sections 7.1, 7.3, 8.3
and 8.11, and fills the `payload` that the
[sync protocol](2026-12-09-sync-protocol.md) leaves opaque (section 3.2,
section 4 type range 0x0100 to 0x7FFF).

## Inputs and ordering

The sync layer hands the core an authenticated op: `device`, `counter`, `hlc`,
`type` and the decoded JSON `payload`, plus a roster function from device to
partner slot (0 creator, 1 joiner). Who wrote an op always comes from the
device, never from the payload.

- **Total order:** `(hlc, device id, counter)`. Distinct ops never tie.
- **hlc:** the protocol's u64 `(unix ms << 16) | logical`, a bigint. The core
  merges with the author's raw hlc. The 24 h future limit only stops a phone's
  own clock from jumping ahead (protocol rule 7).
- **Ids:** an idea, label, preset, history entry or decision is named by the op
  key `<device>:<counter>` of the op that created it. "Added by" is therefore the
  creating device and cannot be forged. Starter labels use fixed ids `std:*`.
- **Order independence:** every effect is a commutative, idempotent merge. An
  op that refers to something not yet created waits harmlessly. Each
  `(device, counter)` must always carry one content; the envelope layer stops a
  device that does otherwise.
- **Fixed limits keep verdicts identical on every phone:** payloads are at most
  16 KiB and 32 levels deep (checked before anything else, unsupported types
  included); text counts characters (code points), refuses control characters
  other than tab and newline, bidi overrides and lone surrogates; names, labels
  and similar fields are one line; `link` must be an http or https address.
  Other limits: cuisine 60, genre 40, preset name 40, up to 32 observed tags in a
  remove, up to 20 labels in a preset's require or exclude lists.
- **Extending a payload needs a new type number.** Payloads reject unknown keys,
  so a phone on an older version drops (rather than keeps) an op with a field it
  does not know. A new field therefore goes in a new op type, which older phones
  keep and replay after an update.
- **Rejected versus unsupported:** a known type with a bad payload is rejected
  (dropped the same way on every phone). An unknown type in the data range, or a
  reserved private or chore-preference type, is kept and replayed after an
  update. Types outside 0x0100 to 0x7FFF belong to other layers.

## Operation types

| Type | Name | Payload (strict: unknown keys are rejected) | Merge rule |
| --- | --- | --- | --- |
| 0x0100 | idea_create | `kind`, `fields` (must include `name`) | creates the idea; each field is a last-writer-wins register; kind is fixed |
| 0x0101 | idea_edit | `idea`, `fields` (any subset) | per-field last writer wins |
| 0x0102, 0x0103 | idea_delete, idea_restore | `idea` | one last-writer-wins flag; edits never undelete |
| 0x0110 | label_add | `idea`, `label` | add-wins set: the op key is the add tag |
| 0x0111 | label_remove | `idea`, `label`, `observed` (add tags seen) | removes only the tags it names; a tag from the author's own device at or after the op's own counter is rejected (an author cannot have seen its own future). A tag from the partner cannot be checked, so a hostile partner could pre-cancel one add; the effect is limited to that label on that idea |
| 0x0120 | reaction_set | `idea`, `value` (`love`, `fine`, `not_for_me` or null) | register per (idea, author slot); the slot comes from the device |
| 0x0130 | label_create | `name` | creates a label |
| 0x0131 | label_edit | `label`, `name` and/or `removed` | per-field last writer wins; a removed label keeps its idea links |
| 0x0140 | setting_set | `key`, `value` | per-key last writer wins; keys `defaultOptionCount`, `defaultMethod`, `ratingMode`, `freshSlot` |
| 0x0150, 0x0151 | preset_create, preset_edit | `name`, `conditions`; edit takes `preset` plus any of `name`, `conditions`, `deleted` | per-field last writer wins |
| 0x0160 | history_add | `idea`, `name`, `kind`, `date` (YYYY-MM-DD), optional `decision` | grow-only set keyed by op |
| 0x0161 | history_void | `entry`, `voided` | last-writer-wins flag; hides the entry and stops it counting for "last done" |
| 0x0200 to 0x02FF | reserved: private ideas | | kept, not applied |
| 0x0300 | decision_start | decision-defined | stored under its own key |
| 0x0301 to 0x03FF | decision events | `d` (the decision id) plus decision-defined | stored per decision as an event set |
| 0x0400 to 0x04FF | reserved: chore preferences | | kept, not applied |

Fields (unique names across kinds): `name`, `link`, `notes`, `timeOfDay`,
`dayType`, `cost`, `how`, `cuisine`, `cookTime`, `cookEffort`, `energy`,
`timeNeeded`, `place`, `format`, `length`, `genre`, `choreEffort`. Each kind
uses a subset with defaults (see `core/src/kinds.ts`). Limits: name 120
characters, notes 2,000, link 2,048, label name 40, 20 labels per idea (checked
when writing locally), payload 16 KiB.

## Privacy of reactions

Screens use `reactionView`, which returns the viewer's own reaction and a
`bothLove` flag, never the partner's single answer. Only option drawing uses
`reactionsForDrawing`. "Hidden" is a promise of the screens, not of the
encryption (design 7.1).

## History

History is grow-only underneath. "We did it" adds an entry; an undo adds a void
flag (`historyUndo` voids every live entry for the same decision, since both
partners may have tapped). Two entries for the same decision (both partners tapped) show once. "Last
done" and "not done in 60 days" are derived from unvoided entries.

## Display of who changed what

Views keep who last changed each shown idea field, whether and by whom an idea
was deleted, a label's name and removed flag, a setting, and a preset's name and
conditions. A "changed by" line needs only these.

## Guards in code

ESLint stops `core/src` from reading the clock or random numbers (`Date.now`,
`new Date()` with no argument, `Math.random`, `crypto.getRandomValues`,
`crypto.randomUUID`, `performance.now`), and stops `core/src` and `app/` from
using `reactionsForDrawing` except in the drawing code. One-line text also
refuses U+2028 and U+2029, and a clock value outside the u64 is refused.

These are guard rails against accidents, not a security boundary: a deliberate
alias (`const D = Date`) or `Reflect.construct` gets past a lint rule. Screens
read reactions only through `reactionView`, and `app/` may not touch the raw
`reactions` map.
