# Buridan: design

Date: 2026-12-09. Status: approved by the owner on 2026-12-09.
Research behind this design: [docs/research/](../../research/00-synthesis.md).

## 1. Intent

Some couples are both so accommodating that every plan stalls. One offers
"Indian, Thai or Mexican?" and the other answers "they all sound good." Buridan
removes that answer. It gives a couple a shared list of things they could do
with their time or their food, and quick, fair ways to narrow the list to one
choice, fitted to the day, their energy and how much effort they want to spend.

The name comes from Buridan's donkey, which starved between two equally good
haystacks because it could not choose.

The owner is building it first for themselves and their partner. If other couples adopt
it, it must cost the owner next to nothing, and the owner must be unable to
read any couple's data.

## 2. Users and context

- **First two users:** the owner (Android, GrapheneOS with sandboxed Google
  Play, so standard push works) and their partner (iPhone). The owner already
  pays for an Apple Developer account.
- **When they decide:** about equally together in the same room and apart
  (planning by phone during the day). Every decision flow works both ways.
- **Later users:** other couples, on any mix of iPhone and Android.
- **Who builds it:** the owner, mostly through Claude Code. Assume no Mac and
  no device simulator in the development container.

## 3. Goals

1. A couple can go from "what should we do?" to one choice in under a minute,
   without either partner having to be "the one who decides."
2. Adding an idea takes a few seconds, including from other apps through the
   share sheet.
3. Defaults are sensible and backed by the research. Every default can be
   changed, and other ways of deciding are one tap away.
4. Fairness is visible as a pointer ("Next pick: you"), never as a scoreboard.
5. Data is end-to-end encrypted. Nobody but the couple can read it: not the
   owner, not Cloudflare, not an attacker who copies the relay's storage.
6. It runs at $0 for the two of them and stays cheap if it grows.
7. It is free and open source, funded only by voluntary donations.

## 4. Non-goals (first version)

- Splitting chores between partners. Designed for, built in a later stage
  (section 10).
- Streaming catalogs ("what can we watch on our services tonight"). Next stage
  after the core (section 10).
- Custom lists (baby names, couch options, gift ideas), and separate kinds for
  games and trips. Games fit under Do for now; all three are later ideas.
- Location-aware or weather-aware suggestions, calendar planning, couple stats.
- AI-generated suggestions. Reviewers of competing apps call them generic and
  say they "take away thoughtfulness."
- Social features, sharing ideas with other couples, chat, ads, accounts with
  email or social login.
- Payments of any kind inside the app.

## 5. Anti-goals

The owner named all four of these as reasons a couple would quietly stop using
the app. Defaults are set hardest against them.

| Failure | Design response |
| --- | --- |
| Feels like homework | Fields are pre-filled with sensible guesses; reactions are optional; nothing must be rated before a decision can start. |
| Notifications nag | Notify only when it is your move in something your partner started. Quiet hours on by default. No reminders, no streaks. |
| Same few suggestions | Recently offered options are held back; one slot favors something new or not done lately. |
| One partner does it all | Who goes first alternates; options mix both partners' ideas; "You choose for us" hands the decision over without guilt. |

Two more come from the research:

- **No scorekeeping.** No counts, ratios or win tallies. Keeping score is
  linked to lower satisfaction in close relationships.
- **No paywalls, ever.** The worst reviews in this category come from free
  features moved behind a paywall after launch.

## 6. Approaches considered

### Sync and data (decided by the owner: approach 1)

1. **Own end-to-end encrypted relay (chosen).** Each phone keeps the data in
   SQLite. Every change is sealed on the phone. One small Cloudflare relay per
   couple stores and forwards sealed changes, and phones merge them. $0 at the
   start; the owner holds only ciphertext. Cost: we write and test our own sync
   and key handling.
2. **TinyBase's ready-made relay, plaintext.** Fastest, but the relay holds
   readable data, and adding encryption later means migrating every couple.
3. **Firebase.** Least code, but data sits readable in the owner's Google
   project, with quotas and lock-in.

Ruled out: Apple CloudKit (Apple-only; the owner's phone is Android), Jazz
(mid-rewrite, beta), InstantDB (hosted service closing 2027-08-31), Evolu (no
free production relay, frequent breaking changes).

### App framework (recommended by research, not contested)

React Native with Expo, in TypeScript. Expo renders native tabs and controls on
both platforms, including Liquid Glass on iOS, builds in the cloud without a
Mac, and nearly every local-first library is JavaScript-only. Flutter lacks
Liquid Glass and most sync options; two native codebases need a Mac and double
the work; a web app would lose the share sheet, widgets and reliable push on
iPhone.

### Money (decided by the owner: free plus donations)

- **Chosen:** free and open source, encrypted backup included for every couple,
  donation links (for example Buy Me a Coffee, Ko-fi or GitHub Sponsors) on the
  project website and GitHub only.
- **Rejected:** a $1 to $3 monthly subscription through the stores. It needs a
  Play payments profile, which makes the owner a "trader" whose home address
  Google shows publicly, plus store billing and tax setup.
- **Not inside the app:** donation links. Apple reviewers have rejected
  external tip links inside apps.

## 7. Product design

### 7.1 Ideas

An **idea** is anything the couple might choose: a restaurant, a takeout
cuisine, a dish to cook, an activity or game, a movie or show, a chore.

**Kinds and required fields.** Every idea has one kind. Each kind has a few
fields that must have a value, but Buridan fills each with a sensible guess so
adding stays a few taps. The user corrects a guess with one tap on a chip.

| Kind | Required fields (default guess) |
| --- | --- |
| Eat | How: cook at home, order in, go out (guessed from the source: a maps place means go out, a delivery app means order in, a recipe means cook; with no signal, the three choices appear for one tap); cost: free, $, $$, $$$ ($$); cuisine (optional, filled when obvious); for cooking also cook time: under 30 minutes, 30 to 60, over an hour (30 to 60) and effort: low, some, lots (some) |
| Do | Energy: low, some, lots (some); time needed: under 1 hour, 1 to 3 hours, half day, all day (1 to 3 hours); home or out (out); cost ($) |
| Watch | Movie or show (movie); length: short, regular, long (regular); genre (optional) |
| Chore | Effort: light, medium, heavy (medium); time needed (1 to 3 hours); last done (never) |

Time of day (morning, afternoon, evening, any) and day type (weekday, weekend,
any) apply to every kind and default to "any." Kinds, their fields and choices
are fixed in the first version; custom kinds and fields are out of scope.

**Labels** attach to any idea, any number of them. Starter labels: just us,
with friends, alcohol, no alcohol, outdoors, date night. Either partner can add,
rename or remove labels; label changes are shared.

**Reactions.** Each partner may react to any shared idea: love it, fine, or not
for me. Reactions are optional and private (my call):
- A partner's individual reaction is never shown to the other. Seeing the
  other's answer first shifts your own, and partners predict each other's
  preferences poorly.
- The app shows "you both love this" only when both chose love it.
- "Not for me" is never revealed. It removes the idea from that partner's
  options silently, so saying no costs nothing socially.
- "Hidden" is a promise of the screens, not of the encryption. To draw
  options, each phone needs both partners' reactions, so they are sealed with
  the couple key and stored on both phones. A partner who digs into their own
  phone's storage could find them. The privacy policy says "never shown," not
  "secret from your partner."

### 7.2 Adding ideas

- **Type it:** a name, a kind (guessed from words like "pizza" or "hike" when
  possible), and the pre-filled fields. Saving is one tap.
- **Share it in** from another app (Google Maps, Apple Maps, Instagram, a
  browser): the idea saves immediately with the shared title and link, kind and
  fields guessed from the source, and can be tidied later. Uses an iOS share
  extension and an Android share target.
- **Starter ideas:** at setup, a pack of 30 to 50 common ideas across the four
  kinds (takeout night, walk somewhere new, board games, deep-clean the kitchen)
  that the couple can accept or skip in a quick stack. Not required.
- **Home screen widget:** shows "Next pick: you" (or "Your move" during an open
  decision) with buttons to add an idea or start a decision.

### 7.3 Shared list and private lists

- The **shared list** holds everything both partners can see and decide from.
  Each idea records who added it.
- Each partner also has a **private list** for ideas they are not ready to
  share (a surprise date, a gift idea). Private ideas are encrypted with that
  partner's own key, so the other partner's phone cannot read them. They never
  appear in decisions. "Share" moves one to the shared list in one tap.
- The partner's phone cannot back up a private list, so the recovery key is
  its only backup. The first time a partner adds a private idea, Buridan asks
  them to save their recovery key before it continues (my call).

### 7.4 Decisions

A **decision** is a set of options plus a method that narrows them to one.

**Starting one.** Either partner starts a decision by choosing:
- **What:** Eat, Do, Watch or Chore.
- **Tonight's conditions:** energy, time available, home or out, cost ceiling,
  labels to require (for example "just us") or exclude (for example "alcohol").
  Saved presets such as "weeknight in" or "Saturday out" make this one tap.
- **How many options:** 3 (default), or any number from 2 to 10.
- **Method:** blind cut (default) or one of the others below.

**How Buridan draws the options.** From the shared list, it keeps ideas that
match the kind and conditions and that neither partner marked "not for me"
(for chores, "not for me" does not apply: someone has to do it). Among those
it prefers, in order: ideas both love, then ideas one loves, then the rest.
It also:
- Holds back options offered in either of the last two decisions of the same
  kind, unless too few remain.
- Fills one slot (when there are 3 or more options) with something new or not
  done in the last 60 days. For chores, that slot goes to the most overdue
  chore.
- Mixes ideas added by each partner so neither's list dominates.
- Breaks ties at random.

If fewer ideas match than requested, it offers what it has and says so; with
none, it suggests relaxing one condition.

**Learning from cuts.** Accommodating partners rarely mark anything "not for
me," so the app learns from what they do instead. When a partner has cut the
same idea three times, Buridan privately asks only that partner: "Hide this
from your options?" Yes marks it "not for me," silently as usual. The app also
records whether the "new or not lately" option survives cuts. If it is almost
always cut, the slot appears less often.

**Next picker.** The decision engine tracks a **next picker**, who makes the
final choice whenever a method needs one person to decide (a tie in blind cut,
the last choice in cut and pick). After a decision completes, the next picker
is the partner who did not make its final choice. The home screen shows only
the pointer ("Next pick: you"), plus two actions:
- **Pass it** hands the pick to the partner for this decision only. Each
  decision allows one pass and no pass-back, so "you pick / no, you pick"
  cannot happen inside the app.
- **I'd really like to choose tonight** asks the partner to swap, and they can
  accept.

A test checks that 20 decisions in which one partner always passes never leave
the same partner making every final choice. No counts, ratios or history of who
picked are ever shown.

**Methods** (the first is the default; all are in the first version):

1. **Blind cut (default).** Both partners privately cross off one option at
   the same time. Neither sees the other's cut until both are in.
   - With 3 options, if they cut different ones, the remaining option is the
     answer and nobody had to decide.
   - If they cut the same one, the next picker chooses between the other two.
   - With more options, blind rounds repeat until one or two are left.

   This is the research-backed default:
   - it is a small set;
   - cutting is easier than choosing;
   - both answer before seeing the other's answer (the research's most
     important protection, since partners guess each other's preferences
     badly);
   - nobody has to cut for the other;
   - the options come from the app rather than one partner.

   Live, both cut at once. Apart, each cuts when they see it.
2. **Cut and pick.** Partners take turns crossing off one option until one is
   left; the next picker always makes the last cut. With 3 options: the
   partner cuts one, the next picker takes one of the remaining two. This is
   the owner's original "Indian, Thai or Mexican?" with the stuck point
   removed.
3. **Knockout rounds.** Each round, both partners privately keep half of the
   remaining options (rounded up). Options kept by both score 2, by one score
   1. The top half by score advances, ties broken at random. Rounds repeat
   until one is left. Suits larger sets (5 to 10).
4. **Rate.** Both privately score every option from 1 to 10. Scores stay
   hidden until both are in, then revealed together. The winner has the best
   balanced score: each person's scores are converted to their rank among that
   person's own scores (so a generous rater counts the same as a stingy one),
   and options are ordered by the geometric mean of the two. Ties go to the
   option whose lower score is higher, then at random. A setting switches to
   "play it safe," which picks the option whose lower raw score is highest.
5. **Rank.** Both privately put the options in order (dragging, or answering
   "this or that" pairs with a "too close to call" answer). The winner is the
   option whose worse position of the two is best; ties go to the better
   combined position, then at random.
6. **Surprise me.** Buridan suggests one option from the set, weighted toward
   ideas both love. It is a suggestion to react to, not a verdict: "Let's do
   it" or "Not this," which draws another.
7. **You choose for us.** Either partner hands the whole set to the other, who
   simply picks one. Choosing for someone else is easier than choosing for
   yourself, and handing over a hard choice is a real relief.

**Sealed answers.** Several steps have both partners answer privately: blind
cut, rate, rank and the knockout keeps.
- **Stage 1:** the screens hide each answer until both are in, like
  reactions.
- **Stage 2:** each phone first sends a commitment (a hash of its answers plus
  a random value) and reveals the answers only after both commitments are in.
  Even a modified app then cannot see the other's answers first or change its
  own afterwards. A commitment never revealed within the decision's lifetime
  closes the decision quietly.

Cut and pick needs none of this, because its moves are taken in turn.

**Ending.** A decision ends when an option is chosen, or when either partner
taps **Not tonight** (no reason asked, the other partner is told only that the
decision was closed). A decision with no moves for 24 hours closes quietly.

**Live or apart.** The same decision works in both situations:
- **Both phones open:** moves appear on both screens within a second or two.
- **One phone, passed between partners:** the decision screen shows whose
  move it is in large type, and private steps (blind cut, rating, ranking,
  knockout picks) hide the previous answers before the hand-off.
- **Apart:** a push notification tells the other partner it is their move.

Two decisions of the same kind started at the same moment: the earlier one
wins and the other closes as superseded.

**After choosing.** The chosen idea shows with its link (directions, menu,
trailer). "We did it" records it in history with the date. This feeds "not done
lately," "last done" for chores, and the next picker. Nothing asks for a review.

### 7.5 History

A timeline of what the couple chose and did, newest first, filterable by kind.
No statistics or counts in the first version. Chores show "last done" on the
idea itself.

### 7.6 Notifications

- **Sent only when:** it is your move in a decision your partner started, your
  partner asks to swap the pick, or your partner closes a decision you started.
- **Never:** reminders to add or rate ideas, streaks, digests, or anything
  about your partner adding ideas.
- **Content:** always generic ("Your move in Buridan"), because the relay
  cannot read the content.
- **Quiet hours:** each partner sets their own, on by default from 10 pm to
  8 am. During quiet hours, notifications are held until morning.

### 7.7 Settings

- **Shared settings,** where a change shows who made it and when: default
  number of options, default method, rating mode (balanced or play it safe),
  the "new or not lately" slot on or off, labels, and presets.
- **Personal settings:** quiet hours, notifications on or off, and the
  recovery key.

### 7.8 Pairing and onboarding

1. **First launch:** create a couple space or join one. No account, email or
   login.
2. **Useful at once:** the creator can add ideas, accept starter ideas and use
   the private list immediately.
3. **Invite:**
   - **Stage 1:** a QR code scanned in person, which carries a random 256-bit
     pairing secret.
   - **Stage 2:** a link to send by text, for partners who are apart.
     - Links are single-use and expire after 10 minutes.
     - The join must be confirmed on the inviter's screen.
     - Both phones show a short code to compare (section 8.4).
   - A typed short code can only look up an invite. It is too short to carry
     a key, so it never replaces the comparison.
4. **After joining:** both phones sync and the first decision can start.
5. **Recovery key:** offered once both are in, and required before a
   partner's first private idea (section 7.3). It is a printable phrase or a
   file for a password manager. It restores the couple's data on a new phone
   if both phones are lost, and that partner's private list (section 8.5).

### 7.9 Phones, leaving and deleting

- **One phone per partner** in the first version. Identifiers and keys are
  per device, so a second phone or a tablet can be added later without
  changing the format.
- **Replacing a phone:**
  - The new phone pairs with the partner's phone, or restores with the
    recovery key.
  - A recovery-key restore while the partner's phone is active needs that
    partner's confirmation. The replaced phone also shows a notice. Otherwise
    anyone who photographed a recovery key could take over a partner's place.
  - The relay then removes the old phone, and the couple key changes, so the
    old phone cannot read anything written afterwards.
  - If the old phone still works, it can hand over the private list and
    personal key directly by QR code.
- **Leaving** (the owner's decision: both keep a copy). Either partner can
  leave, and leaving ends the couple space:
  - Each phone keeps a read-only copy of the shared list and history as they
    were at that moment, plus its own private list. The other partner's
    reactions and private answers are removed from the copy first.
  - The relay deletes the space, its backup and its key bundles.
  - An invite after that starts a new space with new keys, and ideas can be
    copied into it from the old copy (my call: ending the space for both is
    simpler and symmetric).
- **Deleting:** "Leave and delete" also removes the read-only copy and the
  private list from that phone. This is the in-app deletion Apple requires
  for apps that create accounts (guideline 5.1.1(v)).
- **The app says plainly what deletion cannot do:** it cannot reach data a
  partner copied off their own phone beforehand.

## 8. Technical design

### 8.1 Stack

- **App:** Expo (SDK 58 or newer at build time), React Native New
  Architecture, TypeScript strict, Expo Router with native tabs.
- **Builds:** development builds, never Expo Go, because the share extension,
  widget and secure storage need native code.
- **Cloud services:** EAS Build, Update and Submit on the free plan.
- **Platform versions:** iOS 18 and later and Android 10 (API 29) and later
  (my call: covers both first users with room to spare; revisit at launch).
  Full Liquid Glass styling applies on iOS 26 and later.
- **Native look:** each platform's own tab bar, toolbars, sheets, menus,
  dialogs and form controls. Buridan's own look applies to idea cards,
  decision screens, reveals and empty states.

### 8.2 Code layout

A single repository with three parts:
- **Core** (pure TypeScript, no React Native): data model, merge rules,
  decision engines, option drawing, scoring and crypto wrappers. Most testing
  happens here.
- **App** (Expo).
- **Relay** (Cloudflare Worker with Durable Objects).

The exact tooling (workspaces, package manager) is the builder's call.

### 8.3 Data model and merging

Each phone holds the full data in SQLite (`expo-sqlite`). Every change becomes
an **operation** stamped with a hybrid logical clock and the device id. Merging
is deterministic, so both phones reach the same state from the same operations
in any order.

| Data | Who writes | Merge rule |
| --- | --- | --- |
| Idea fields (name, kind, fields, link, notes) | Both | Last writer wins per field |
| Idea deletion | Both | Tombstone, last writer wins |
| Labels on an idea | Both | Add-wins set |
| Label definitions, shared settings, presets | Both | Last writer wins per field; who changed what is kept for display |
| Reactions | One partner each (keyed by idea and partner) | Single writer, so no conflicts |
| Private ideas | One partner | Single writer; sealed with that partner's key |
| Decisions | Both, in turns | Append-only event log per decision; state is a pure function of the events; an event counts only if the state machine accepts it from that author at that step |
| History | Both | Grow-only set |
| Next picker | Derived | Computed from completed decisions and pass or swap events; never stored as a counter |
| Chore preferences (later stage) | One partner each | Single writer; reserved now so the split method fits later |

TinyBase's `MergeableStore` implements per-field last-writer-wins with a hybrid
logical clock and could serve as the local layer, with its changes sealed and
carried by our relay instead of its own synchronizer. Whether to use it or
write the small merge layer directly is the builder's call. Either way the
merge rules above are what the tests check.

### 8.4 Encryption

The goal is that only the couple's phones can read their data, including
against an attacker who records traffic now and breaks today's public-key
cryptography later with a quantum computer.

- **Keys:**
  - **Couple key:** a random 256-bit key, created by the first partner.
    Seals all shared data.
  - **Personal key:** a random 256-bit key per partner. Seals that partner's
    private list.
  - **Device keys:** each device has a signing key, which proves its requests
    to the relay and signs each operation inside the seal. It also has a
    key-agreement key pair (X25519 plus ML-KEM-768), which lets a new couple
    key be sealed to each remaining device when keys rotate.
  - **Storage:** all keys live in the iOS Keychain or Android Keystore
    (`expo-secure-store`) and never leave the phone except as described here.
- **Sealing:** each operation is encrypted with XChaCha20-Poly1305 under the
  couple key (or the personal key for private ideas). Symmetric 256-bit
  encryption is considered safe against quantum computers.
- **Envelope:** every sealed item uses a versioned envelope that records:
  - the format version;
  - the key epoch;
  - the author device, bound inside the seal and signed.

  The relay therefore cannot reattribute, reorder into invalid moves or
  replay operations unnoticed.
- **Pairing in person (stage 1):** the QR code carries a random 256-bit
  pairing secret. The couple key travels to the joining phone sealed under
  that secret. This is purely symmetric, so it is post-quantum by design and
  needs no comparison step.
- **Pairing apart (stage 2):** a hybrid key exchange, X25519 combined with
  ML-KEM-768. Both phones show a short confirmation code that the partners
  compare, by voice or a separate message, before the couple key is released.
- **Protocol spec first:** before any sync or crypto code, a one-page spec of
  every message and envelope field is written and reviewed.
- **Key epochs:** every sealed operation, snapshot and key bundle records the
  epoch of the key that sealed it. Removing a device starts a new epoch, and
  phones keep earlier keys so they can still read history.
- **Libraries:** audited, widely used code only: the `@noble` family (ciphers,
  curves, hashes, post-quantum) or libsodium. No home-made cryptographic
  primitives.
- **Keep it standard:** stay close to standard constructions so an
  independent review stays small.
- **Review:** an independent review of the key handling and protocol before
  other couples are invited (section 9).
- **What the relay can still see, stated in the privacy policy:**
  - that a couple space exists and has two paired devices;
  - when devices connect and roughly how much data they store;
  - device push tokens and IP addresses;
  - the plain "it is the partner's move" hint used to trigger push.

  The relay never sees idea names, fields, reactions, decisions or history.
- **The limit of "even the owner cannot see it":** the published app cannot
  read anyone's data off the relay, but a malicious future version of any app
  could. Two things make that visible:
  - **Open source:** releases come from the public repository.
  - **No unsigned over-the-air updates for public builds** (section 8.10).

### 8.5 Relay, backup and recovery

- **The relay:** one Cloudflare Worker, and one Durable Object per couple with
  its own SQLite storage. It keeps:
  - the list of paired device public keys;
  - a sequence of sealed operations (server-assigned sequence number, device
    id, ciphertext);
  - the latest sealed snapshot uploaded by a phone. Older operations are
    dropped only after both phones have confirmed that snapshot, so one buggy
    client cannot erase shared data. Stage 1a keeps the whole log with no
    snapshots.
- **Protocol:** phones connect over a WebSocket (with hibernation, so idle
  connections cost nothing). They push new operations and receive everything
  after the last sequence number they hold.
- **Authentication:** each request is signed with a device key registered at
  pairing. The relay cannot merge or inspect anything.
- **Backup for every couple:** the relay keeps the sealed snapshot and recent
  operations for every couple, free. A new or reinstalled phone restores from
  it after pairing again with the partner's phone.
- **Recovery key:** if both phones are lost, the recovery key unlocks a sealed
  key bundle stored on the relay, which restores the couple key and the
  recovering partner's personal key. Bundles are re-sealed whenever the keys
  rotate. Without the recovery key, nobody can
  restore the data, the owner included. The app says this plainly when
  offering the key.
- **Export:** any time, either partner can export the shared data (and their
  own private list) as an encrypted file through the share sheet.
- **Limits:**
  - per-couple storage cap, initially 25 MB;
  - a space that has not finished pairing gets a tiny quota and expires
    after a day, so scripts cannot fill the free storage with empty spaces;
  - a push budget per space;
  - operation size and rate limits;
  - couple spaces with no device activity for 12 months are deleted, after
    an in-app warning.

  Values are the builder's call within these intents. A stage 2 load test
  creates 10,000 spaces on a staging relay while one paired space keeps
  syncing.
- **Cost:** $0 on Cloudflare's free plan to start. The research estimates that
  the free daily write limit is reached at roughly 600 to 1,250 active
  couples, after which the $5 per month plan applies. Storage is small: the
  free plan includes 5 GB, and paid storage is $0.20 per GB-month.

### 8.6 Push

- **Delivery:** the relay sends push notifications through Expo's push service
  (Apple's push service on iPhone, Firebase Cloud Messaging on Android, which
  works on GrapheneOS with sandboxed Google Play) when it is someone's move
  and their device has no open connection.
- **Content:** generic text only.
- **Trigger:** a plain "partner's move" hint the relay cannot verify, so each
  space has a push budget.
- **Quiet hours:** applied on the relay from a per-device setting the phone
  sends. That setting is metadata the relay can see; keep it to a time range.
- **Without push:** the app syncs whenever it opens.

### 8.7 Platform features

- **Share in:**
  - iOS: a share extension through an Expo config plugin. The research
    marked Expo's receive-sharing support as experimental, so the builder
    should spike this early and fall back to a maintained community plugin
    or a small native extension.
  - Android: an intent filter for shared text and links.
- **Widget:** `expo-widgets` (stable on iOS; Android support is new in SDK
  58). Spike early; a native widget through a config plugin is the fallback.
- **Haptics:** light haptics on cut, pick and reveal, off with the system
  setting or an app toggle.

### 8.8 Accessibility floor

- Text scales to at least 200% and layouts reflow.
- Touch targets are at least 44 pt on iOS and 48 dp on Android.
- Contrast is at least 4.5:1 for body text and 3:1 for large text and
  controls, in light and dark mode.
- Partners are told apart by avatar and name, never by color alone.
- Every swipe has a button equivalent, and screen readers get named actions on
  cards.
- Reveals are announced to screen readers.
- Reduced motion replaces movement with crossfades.

### 8.9 Visual design

Before building screens, a visual design pass using the owner's
`interface-craft` skill produces the palette, type, iconography and mascot (a
donkey between two haystacks is the obvious start) as mockups for the owner's
approval. This document fixes behavior, not appearance.

### 8.10 Distribution

- **iPhone:** TestFlight internal testing on the owner's Apple account. The
  partner is added as an App Store Connect user. Builds expire after 90 days,
  so a new build or an App Store release is needed at least quarterly.
- **Android:** the release APK built by EAS, installed directly. Later
  options: Google Play (the existing account, declared a non-trader, since no
  money moves through Play) and F-Droid or Accrescent. F-Droid would need a
  build without Google's push library, using UnifiedPush.
- **Over-the-air updates:** whoever controls the update channel could ship
  code that reads the keys. Expo's docs say update signing needs a paid plan.
  - **Couple's own builds:** over-the-air updates are allowed in stage 1.
  - **Public builds:** ship as store releases only, until signed updates are
    in place.
- **Encryption declaration:** both stores ask about encryption. Standard
  algorithms used for user data usually qualify for the exemptions; the
  builder confirms the right answers at submission.

### 8.11 Testing

- **Core:**
  - Unit and property-based tests (`fast-check`) for merge rules (any
    operation order gives the same state), every decision method, option
    drawing, scoring and next picker.
  - Known-answer and round-trip tests for the crypto wrappers.
- **Two-phone simulation:** in-process tests run two clients against a local
  relay. They cover:
  - offline edits, reconnects and simultaneous decisions;
  - pairing, restore from snapshot and recovery-key restore;
  - a snapshot missing the partner's operations, which must lose nothing;
  - a relay that swaps device ids or replays operations, which must be
    rejected;
  - a third client holding a stolen recovery key, which must not take over
    while the partner's phone is active.
- **Relay:** tests with Vitest and Cloudflare's Workers test pool, covering
  authentication, limits and push triggering.
- **App:** component tests with Jest and React Native Testing Library.
- **End to end:** Maestro flows run in GitHub Actions on every change, on an
  iOS simulator (macOS runners) and an Android emulator. The development
  container has no emulator, and the repository is public, so these runners
  are free.
- **iPhone builds:** real builds go on the partner's iPhone at milestones,
  since the owner has no iPhone and no Mac.
- **Manual acceptance:** on the two real phones before each stage closes.

## 9. Money, open source and legal

- **License and visibility** (the owner's decisions): AGPL-3.0, public from
  now on. AGPL means anyone who runs a modified app or relay for other people
  must publish their changes, so nobody can run a closed copy of the encrypted
  relay.
- **Security review** (the owner's decision): apply to programs that fund
  audits of open-source privacy tools (candidates: NLnet and the Open
  Technology Fund; eligibility to be checked). Public launch waits for the
  result.
- **Donations:** links appear on a small project website and on GitHub, not in
  the app.
- **Documents before launch:** a privacy policy stating the metadata the
  relay sees, and store listings.
- **Store declarations:** Apple's EU trader declaration and Google's
  trader/non-trader declaration (Google's deadline is reported as February 1,
  2027). With no revenue through either store, the owner likely qualifies as a
  non-trader; legal advice is recommended.

## 10. Stages

0. **Before product code (week 1):**
   - **A throwaway smoke build on both real phones:**
     - push arrives on the GrapheneOS phone and the iPhone;
     - the iOS share extension writes into the shared app storage;
     - a shared keychain item is readable.
   - **The one-page protocol spec,** reviewed.
   - **The visual design pass** (section 8.9).
   - **Optional:** a week of blind cut by hand from a shared note, timing each
     decision.
1. **Stage 1a, the core loop for the two of you:**
   - ideas, kinds, fields, labels, reactions and the shared list (typed in,
     plus starter ideas);
   - blind cut, cut and pick, Surprise me and You choose for us, with the
     pass rules;
   - live and apart flows, and history;
   - QR pairing in person, the versioned envelope and relay sync with the
     whole log kept;
   - push.

   Then two weeks of real use. The goals (under a minute, not homework, not
   one partner's app) are measured here before more is built.
2. **Stage 1b, the rest of the first version:**
   - share in and the widget;
   - private lists;
   - the recovery key, with the partner confirming a restore;
   - export;
   - snapshots that both phones confirm;
   - Rate, Rank and Knockout, with answers hidden by the screens.
3. **Stage 2, public launch:**
   - **Pairing and sealing:** remote link pairing with the hybrid post-quantum
     exchange, and sealed answers (commit then reveal).
   - **Relay hardening:** abuse limits, checked under load.
   - **Audit:** the independent security review through a free audit program.
   - **Launch material:**
     - website with donation links;
     - privacy policy;
     - store listings and declarations;
     - public builds without unsigned over-the-air updates.
4. **Watch catalog** (the owner chose "right after the core", so it can start
   once stage 1a's two weeks of real use are done, alongside stage 1b): each
   couple lists their streaming services, and Watch
   decisions can offer real titles they can stream tonight, narrowed by genre
   or mood. Check the terms of the movie database (TMDB, whose streaming data
   comes from JustWatch) first.
5. **Chore splitting:** each partner sets chore preferences (like, fine,
   dislike). A split method proposes who does which chore:
   - Each chore goes to whoever minds it less.
   - The total effort stays balanced to within one chore.
   - Chores both dislike alternate.

   Both partners accept or swap before it is final.
6. **Later ideas:**
   - custom lists for anything else (baby or pet names, couch options, gift
     ideas, whose family for the holidays), with every deciding method;
   - Play and Trips as their own kinds;
   - location-aware and weather-aware suggestions;
   - calendar planning;
   - gentle stats ("12 new things this year");
   - more starter packs.

## 11. Decided, left to the builder, and open

**Decided by the owner:**
- Both platforms: the owner's Android (GrapheneOS) and the partner's iPhone.
- Decisions happen together and apart about equally.
- Own end-to-end encrypted relay, with encryption as a headline feature.
- Free and open source with donations; no store payments.
- Shared list plus a private list per partner.
- Several deciding methods, with a research-backed default.
- Fields that are required but pre-filled; labels with sensible defaults
  and custom ones.
- Chores as a kind now, splitting in a later stage.
- Eat covers cooking at home, ordering in and going out; no other new kinds
  in stage 1.
- Share-in, widget and starter ideas in stage 1.
- The streaming catalog right after the core.
- Leaving a couple: both partners keep a copy.
- AGPL-3.0, public repository now, and a free audit program before launch.
- Name: Buridan.
- Blind cut as the default method, with 3 options; cut and pick one tap
  away.
- The revised design, including the stage split, approved on 2026-12-09.

**My calls, open to the owner's correction:**
- One pass per decision, no pass-back; learning "not for me" from repeated
  cuts.
- Reactions private, with only "you both love this" shown.
- The option-drawing rules (section 7.4): no repeats from the last two
  decisions, a new or not-done-in-60-days slot, mixing both partners' ideas.
- Notification rules and 10 pm to 8 am quiet hours.
- Minimum iOS 18 and Android 10.
- The 24-hour quiet close.
- Backup included for every couple, the 25 MB cap and the 12-month
  inactivity deletion.
- Pairing: symmetric QR in person first; hybrid post-quantum link pairing
  in stage 2.
- The stage split (0, 1a, 1b, 2) from the stress-test.
- Public builds without unsigned over-the-air updates.
- One phone per partner; the recovery key required before the first private
  idea; a key change when a phone is removed.
- Reactions hidden by the screens, not by the encryption; sealed answers
  (commit then reveal) in stage 2.
- Leaving ends the space for both, with read-only copies.

**Left to the builder:**
- monorepo tooling;
- TinyBase or a hand-written merge layer;
- the exact relay protocol messages;
- limits within the stated intents;
- the share extension and widget implementation route;
- the starter idea list;
- test tooling details.

**Open for the owner:** nothing at this point.

## 12. Review record

- **Builder check:** a fresh agent read the design as a builder. Its five
  questions were resolved:
  - phones, keys and leaving;
  - iPhone testing (repository made public for free CI);
  - private list backup;
  - what "hidden" means;
  - the audit (a free audit program).
- **Stress-test** (review: fresh agent), using the failure-modes,
  assumptions and attack lenses. Accepted:
  - splitting stage 1 and testing both phones in week 1;
  - defining "pass";
  - learning "not for me" from cuts;
  - symmetric QR pairing first, with the versioned envelope and author
    binding;
  - no compaction without both phones' confirmation;
  - partner confirmation of restores;
  - removing the partner's reactions from a leaver's copy;
  - relay abuse limits;
  - the over-the-air update limit.
- **Changed by the proposer in response:**
  - **Blind cut** as the proposed default. It addresses the challenge that
    cut and pick lets a cutter guess the partner's preferences.
  - **Rate, Rank and Knockout stay in stage 1b,** with screen hiding, not in
    stage 2. The owner asked for Rank in the first version, and their logic
    is cheap.

## 13. Research references

- [Synthesis](../../research/00-synthesis.md)
- [Existing apps](../../research/01-existing-apps.md)
- [Psychology](../../research/02-psychology.md)
- [Mobile UX](../../research/03-mobile-ux.md)
- [Backend and sync](../../research/04-backend-sync.md)
- [Tech stack](../../research/05-tech-stack.md)
- [Names](../../research/06-names.md)
