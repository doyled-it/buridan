# Couples decision app: research synthesis

Compiled 2026-12-09 from six research reports written on 2026-12-08. Each report
lists its sources and marks what it could not verify. Read this page first, then
the report behind any point you want to check.

| Report | Question it answers |
| --- | --- |
| [01-existing-apps.md](01-existing-apps.md) | Does this already exist? |
| [02-psychology.md](02-psychology.md) | Does the brief's psychology hold up? |
| [03-mobile-ux.md](03-mobile-ux.md) | What do good iOS and Android apps look like now? |
| [04-backend-sync.md](04-backend-sync.md) | Can two partners share data without anyone hosting a big database, for free? |
| [05-tech-stack.md](05-tech-stack.md) | Which framework, and how do we build it without a Mac? |
| [06-names.md](06-names.md) | What do we call it? |

## How far to trust this

Research agents wrote the reports, and no independent reviewer has checked
them yet. Two agents reported InstantDB's shutdown independently, and the lead
session spot-checked a few psychology citations. Everything else rests on the reports' own sourcing. All five
research reports ran out of web searches near the end and list their gaps.
Treat prices, free-tier limits and release dates as true on 2026-12-08 only.

## The short answers

**Does it exist?** No app found combines a shared list the couple owns, used
from two phones, with tags and filters, several fair ways to decide, turn-taking
and nudges toward new things. The pieces exist separately:
- "Now What? Decide Together" has lists and several decision modes but appears
  to work on one phone.
- Cupla and Lovewick sync wishlists but don't help you decide.
- Chicken Tender swipes nearby restaurants, not your own ideas.

Couples already run a manual "5-2-1" method by hand, which is close to three
and cut. The niche churns: at least 14 similar apps are gone. Paywalls added
after launch and failed partner pairing cause the worst reviews.

**Does the psychology hold up?** Partly. See the reframing below.

**Free to run?** Mostly. Each couple's data can live in a database on both
phones, with a small relay passing encrypted changes between them. The relay
fits Cloudflare's free tier until an estimated 600 to 1,250 active couples, then
costs $5 a month. The unavoidable cost is Apple's $99 a year to put a native app
on an iPhone. Android can be $0, and so can a home-screen web app.

**Which stack?** React Native with Expo (SDK 58), in TypeScript. Expo now
renders native tabs and controls, including Liquid Glass. Its cloud builds work
without a Mac, and most local-first sync libraries are JavaScript-only. Flutter
is the runner-up, held back by missing Liquid Glass support and fewer sync
options.

**Name?** Top three: Either Way, Wired Together, Buridan. Suggested codename for
the repo: `buridan`.

## Psychology: what changes in the brief

| Brief claim | Verdict | Proposed change |
| --- | --- | --- |
| Show 3 options (choice overload) | Partly supported: the average effect is near zero, but this app's situation matches the conditions where it appears | Keep 3 as the default, not a rule |
| Decision fatigue | Not supported: large replications found effects near zero | Frame the app as cutting effort and the social risk of stating a preference |
| Avoid ideas one partner dislikes | Supported | Both partners must rate 6 or more (relaxed to 5 if fewer than 3 ideas qualify) |
| Rank by the lower score | Contested | Default to a balanced score that corrects for a generous rater; offer "play it safe" as a setting |
| Honest-list rule | Partly | "Add freely, rate honestly for yourself" |
| Novelty nudge (self-expansion) | Modest evidence | Keep it light: one fresh slot among the three, no pressure |
| Visible turn-taking | Turn-taking fits; scorekeeping hurts | Show whose turn it is, never a tally |
| Three and cut | Favors the proposer | Draw the three from ideas you both like, and alternate roles |
| Easy veto | Supported | One tap, no reason asked, partner not notified |

Findings that go beyond the brief:

1. **The real problem is getting preferences said, not choosing.** Partners
   predict each other's preferences poorly, and worse the longer they have
   been together (Scheibehenne, Mata and Todd 2011). Seeing the other's answer
   first changes yours. So ratings stay hidden until both partners have
   rated, and nobody rates for the other.
2. **Counting who gave what is corrosive in close relationships** (Clark and
   colleagues). Track turns, but don't count wins.
3. **People overestimate the cost of saying no** (Givi and Kirk 2024), and
   suppressing feelings while giving in predicts worse outcomes (Impett et al.
   2012).
4. **Handing the choice over is a real relief** (Steffel and Williams 2018), and
   choosing for someone else reverses choice overload (Polman 2012). "You
   choose for us" could be a first-class action.
5. **A random pick works best as a prompt to react to.** A coin flip sharpens
   your gut feeling but doesn't decide better. "Surprise me" should suggest,
   not rule.

Proposed scoring default: an idea is eligible when both rated it 6 or more. Each
rating is converted to where it sits among that person's own ratings, so a
generous rater doesn't dominate. Eligible ideas are ranked by the geometric mean
of the two (a Nash-product rule), and the top 3 are shown, kept different from
each other.

## UI and UX direction

- **Native frame, own look inside it.** Each platform's own tab bar, toolbars,
  sheets, menus, widgets and share sheet. Your own look for idea cards, the
  rating control, reveals and empty states. iOS 27 and Android 17 are current;
  custom-drawn navigation breaks on the folding iPhone and large Android
  screens.
- **Capture by sharing a link.** A share extension saves at once, fills details
  later, and suggests tags as removable chips that are never required. Add
  widgets and app icon quick actions after that.
- **Home is "Tonight: 3 options".** One of the three is something you haven't
  tried. "Not tonight" and "Pass" take one tap and can be undone.
- **Hidden ratings, shown together.** Ratings stay hidden until both are in,
  then revealed at once. Rank mode asks "this or that" with a "too close"
  option.
- **One flow, three ways to play:** each on your own phone at once, taking
  turns hours apart, or passing one phone.
- **Linking:** an invite link, a 6-character code and a QR code. The app is
  useful before the partner joins.
- **Notifications** only when your partner must act or has acted on something
  you started. Quiet hours are on by default.
- **Accessibility floor:**
  - Text scales to 200% and layouts reflow.
  - Touch targets of 44 pt on iOS and 48 dp on Android.
  - 4.5:1 contrast for body text.
  - Partners are told apart by more than color.
  - Every swipe has a button.
  - Reduced motion is respected.

## Backend direction

- **Architecture:** each couple's data lives on both phones in SQLite (TinyBase),
  and one Cloudflare Durable Object per couple acts as the relay. The relay can
  hold only encrypted changes, so the owner never sees anyone's data.
- **Accounts:** none needed. Each phone creates its own identity, partners pair
  with a code, and the partner's phone is the main backup. Optional extras are
  an export file, a recovery phrase, and OS backups.
- **Data model:**
  - Ideas use last-writer-wins on each field.
  - Each rating belongs to one person, so two people never write the same one.
  - Decision sessions and history are an append-only log.
  - Whose turn it is comes from the log, not from a shared counter.
- **Recent vendor changes:**
  - InstantDB's cloud closes 2027-08-31.
  - Triplit has stalled.
  - Jazz is mid-rewrite.
  - Supabase's free tier pauses after a week without use.
  - Firebase's free plan has no server functions, so it can't send pushes from
    a server.
- **Alternatives:**
  - Firebase is the fastest to ship.
  - CloudKit is free at any scale but works only on Apple devices.

## Owner decisions so far

Answered 2026-12-09:

1. **Phones:** the owner uses Android (GrapheneOS, with sandboxed Google Play,
   so standard push works). Their partner uses an iPhone. Cross-platform is
   required, which rules out CloudKit only.
2. **Apple fee:** the owner already has an Apple Developer account. The iPhone
   gets builds through TestFlight. The Android phone installs the app file
   directly.
3. **Name:** the repository and codename are `buridan`. The store name is
   still open.
4. **When they decide:** together and apart about equally, so one decision
   flow has to work live on two phones and also over hours with
   notifications.
