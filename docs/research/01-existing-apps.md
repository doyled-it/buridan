# 01: Existing apps and market research for the Couples Decision App

Research date: 2026-12-08. Every app status, rating, price, and update date below was checked on 2026-12-08 unless a different date is given.

## How to read this report

- **Store data.** App Store figures (rating, rating count, current version date, first release date, price) come from Apple's iTunes Lookup API for the US storefront, queried 2026-12-08. In-app purchase prices come from the US `apps.apple.com` product pages fetched the same day. Google Play figures (rating, review count, downloads, "Updated on" date) come from `play.google.com` product pages fetched 2026-12-08 (US, English). "Ratings" on iOS are US-only counts, so global numbers are higher.
- **Features** come from the developers' own store descriptions and websites unless marked otherwise. I did not install or test any app. Treat feature claims as marketing copy.
- **Reviews** are real user reviews from Apple's public customer-review feed (US) and the reviews shown on Google Play pages, read 2026-12-08. Quotes are trimmed but not reworded.
- **"Removed"** means the `apps.apple.com` page returned HTTP 404 on 2026-12-08 and the iTunes Lookup API returned no result in any of 20 storefronts checked (US, GB, AU, CA, MX, BH, DE, FR, IN, KR, ES, BR, JP, PH, NZ, IE, SG, ZA, IT, NL).
- **[Unverified]** marks anything I could not confirm from a primary source.
- **Limits.** Reddit blocks this environment's fetchers, so Reddit content is cited through articles that quote it (marked). My web-search budget ran out near the end, so a few items (Google Maps group planning status, some funding figures) rest on search-result summaries and are marked. Android availability is marked "not found" when I could not find a Play listing, which is weaker than "not on Android".

## Summary

1. **Nobody ships the whole concept.** I found no app, on either store or the web, that combines a couple-owned, two-device, real-time idea backlog spanning food, activities, shows, and games, plus custom tags and combinable filters, plus several fairness protocols (rate, rank, three-and-cut, alternating decider), plus a whose-turn ledger, plus history-based novelty nudges and dislike memory.
2. **The pieces are scattered across about five crowded sub-categories:**
   - restaurant swipe-to-match apps (more than 15, nearly all tiny)
   - random wheels (very large: Tiny Decisions has about 90k US ratings, and Wheel of Names reports 462 million spins in 2026)
   - relationship apps with date-idea libraries and wishlists (Lovewick, Cupla, Candle, Couply, Flamme, TandemFire)
   - shared couple bucket lists (brochi, Withly, iBucket, and others)
   - movie swipe-matchers (Movie Night, Queue, WePick, Film Feud, Matched)
3. **The closest concept matches are all very new and very small** (0 to 25 US ratings), and most run on one phone:
   - Now What? Decide Together: list of ideas, several decision modes, history, no account.
   - Date-Night (datenight.live): your own saved spots, His/Hers/Both tags, slot-machine pick, data on device only.
   - WeDo: one-phone hidden swipe, then Both/Mine/Partner shortlists.
   - whatnow: pass-the-phone mood categories, then a random draw.
   - List or Pick: list two or three options and the other person picks.
   - TandemFire: a wish list showing only where you overlap.
4. **Well served today:** discovering nearby restaurants by swiping, random spinning, date-idea inspiration libraries, shared bucket lists, and matching on a streaming title.
5. **Under-served today:**
   - deciding from *our own* backlog rather than a generic deck or a places API
   - graded preferences (maybe, 1 to 10) instead of yes/no
   - fairness over time (whose turn, who always ends up choosing)
   - the "three options, cut one, pick one" style of protocol that people already use by hand
   - history-aware novelty and dislike memory
6. **Category pitfalls are clear from reviews:**
   - paywalling previously free core features (Lovewick 2024, Tiny Decisions 2026, Cupla)
   - weekly subscriptions for a simple utility (Movie Night at $7.99 a week)
   - the same items in the same order every session
   - swipe fatigue on long lists
   - partner-pairing bugs
   - iOS-only apps when partners use different phones
7. **Market signals:**
   - Couples apps can earn money. Candle reported more than $150k in monthly revenue six months after launch (TechCrunch, Sept 2025). Paired has about 212k US iOS ratings and more than 1M Android downloads.
   - The decision-tool niche itself shows low traction and high churn. At least 14 relevant indie apps seen in search results are now removed from the App Store, and many others have not been updated in 18 months or more.

## 1. Does this already exist?

Partly, in fragments. The closest matches fall into four groups:

| Group | Closest examples | What they share with this concept | What they lack |
|---|---|---|---|
| Couple "decide tonight" apps | Now What?, Date-Night, WeDo, whatnow, List or Pick, TandemFire | Explicitly target "I don't know, what do you want?"; some use your own list | Mostly single-device, single mechanic, no turn tracking, tiny user base |
| Relationship apps with date features | Lovewick, Cupla, Candle, Couply, Flamme, Tinydates | Two linked partners, synced wishlists or date ideas, reminders | No decision protocols beyond browsing or a swipe-match beta |
| Group decision apps for food or movies | Chicken Tender, Where2Eat, Tonight's Bite, ForkYes, Unforkd, Food Flip, Queue, Movie Night, WePick, Film Feud | Fair simultaneous voting, tie-breaks, filters | Options come from a places or streaming catalogue, not a persistent couple list; one domain only |
| Random pickers and shared lists | Tiny Decisions, Spin The Wheel, Decide Now!, Wheel of Names; brochi, Withly, iBucket | Your own list (wheels) or a persistent shared list (bucket lists) | Wheels have no partner or tags; bucket lists have no decision mechanics |

## 2. Comparison table

Abbreviations: A = App Store (US), P = Google Play (US). "Rating" is average stars and count. "Updated" is the current version date (iOS) or "Updated on" date (Play). Prices are from the US App Store in-app purchase list. All rows checked 2026-12-08.

### 2a. Closest competitors (couple or small-group idea backlog plus a decision step)

| App (developer) | Platforms | Core mechanic | Couple-owned persistent list? | Tags / filters | Decision modes | Price | Rating (count) | Updated / first release | Status |
|---|---|---|---|---|---|---|---|---|---|
| Now What? Decide Together (Eduardo Graffe) | iOS; Play not found | Build a list of ideas (dinner, going out, activities, movies, TV, games, recipes), then run "playful decision modes" | Your own list, but no account; appears to be single-device [Unverified: sync] | Moods and occasions (suggestions) | Named modes: "Group Round", "Quick Pick", plus tie-break; replay past picks; stats and badges | Free, no IAP listed | A 5.0 (3) | 2026-07-06 / 2026-06-25 | Live |
| Date-Night (Daniel Cuevas, datenight.live) | iOS | Save restaurants and activities, then a casino slot machine picks one | Own list, but "All your data stays on your device" (no sync) | His / Hers / Both, cuisine, price, activity type | Slot machine only; post-date ratings and photos | Free, no IAP section | A no ratings | 2025-12-07 / 2025-12-03 | Live, no update in 12 months |
| WeDo: Date Ideas & Couple Game (Erik Garaj) | iOS; site links Google Play [Unverified: Play listing] | One phone: each partner secretly swipes a curated deck, then sees mutual yeses | Both / Mine / Partner shortlists and Memories kept; one phone, no pairing | Vibe (Relax, Active, Foodie, Romantic, Spicy), season, card count, max budget | Hidden simultaneous yes/no, then mutual match | Free 20 cards a day; Pro $3.99 weekly, $8.99, $44.99 a year, lifetime $34.99 | A no ratings | 2026-11-25 / 2026-01-16 | Live |
| whatnow: What To Do Tonight (Junior Brito) | iOS | Pass the phone; each of 2 to 20 people privately taps mood categories; app draws one activity from the overlap | Custom categories and activities saved on device; no account | 8 built-in categories (chill at home, food in, eat out, low-energy, and more) | Private category vote, then random draw | Free, no ads | A no ratings | 2026-11-05 / 2026-01-12 | Live |
| List or Pick: Decide Together (List or Pick LLC) | iOS, iMessage, Apple Watch; voters can use a web link | Creator lists 2 or 3 options; others vote; majority wins; on a tie the creator decides | Per-decision lists, not a backlog | Places, Movies & TV, Video Games, Custom | Majority vote; "you list three spots, they pick one" | Premium $4.99 a month, $24.99 a year | A 5.0 (5) | 2026-11-04 / 2026-07-13 | Live |
| TandemFire (Blue Ridge Hollow LLC) | iOS, Android, web | Couples hub: "a wish list for two... shown only where you overlap", weekend plan you both swipe on, AI planner | Yes, linked partners | Not described | Overlap-only wish list; swipe on a weekend plan; surprise dates | Pro $7.99 or $59.99; one subscription covers both | A 5.0 (4); P 1+ downloads | A 2026-11-19; P 2026-11-18 | Live |
| Tinydates: Couple Date Planner | iOS | Save date ideas "from anywhere, including social media" into a shared list, schedule, calendar sync | Yes (shared list) | Not described | None (plan and remind) | Subscription required for full access (monthly or annual) | A 5.0 (7) | 2026-03-29 (v0.0.12) / 2025-06-20 | Live |
| Date Jar: Couples Dating Ideas (V. Stoyanov) | iOS | Physics jar: shake, pick a ball; curated plus custom ideas; "done" jar; streaks | On device only ("data stays on your device") | Category (Adventure, Romance, Foodie, Creative), weather-aware | Random draw | Free with IAP [Unverified: prices] | A 5.0 (2) | 2026-07-21 / 2025-08-31 | Live |
| Scratch: Couples Date Ideas (Tolson Lyman) | iOS | Scratch-off cards from curated seasonal decks; paired partners share decks and a memory wall | Shared decks, not your own ideas | Deck themes; card shows vibe, cost, best time | Random reveal | $7.99, $34.99 a year, lifetime $69.99, or $7.99 per deck | A 4.53 (15) | 2026-12-01 / 2026-07-23 | Live |
| Twogether (shared date ideas, Tom De Villiers) | Was iOS | "A shared & synced date idea list"; favorite what you both love; random surfacing; AI assistant "Luna" (Product Hunt 2025, 106 upvotes) | Was yes | Not known | Random surfacing | Was free plus Twogether+ | n/a | n/a | **Removed** (App Store id6754606984 returns 404) |

### 2b. Relationship apps with date-idea or shared-list features (linked partners)

| App | Platforms | Relevant features | Decision modes | Price | Rating (count) | Updated | Status |
|---|---|---|---|---|---|---|---|
| Lovewick | iOS, Android | 750+ date ideas filterable by time, cost, long distance; collaborative Wishlists; can hide ideas from partner; memory timeline | None (browse and save) | Plus $9.99 a month, $14.99 for 3 months, $29.99 a year | A 4.77 (1,933); P 3.5 (417 reviews), 100K+ | A 2026-06-30; P 2026-10-31 | Live |
| Cupla | iOS, Android | Shared calendar; wishlists for date ideas, gifts, travel; save from Instagram or TikTok; date-night frequency goal with reminders; memories; AI date planning | None | $4.99 a month, $34.99 a year (other tiers listed) | A 4.69 (2,369); P 4.0 (1.19K), 100K+ | A 2026-11-10; P 2026-10-22 | Live |
| Candle | iOS, Android | Daily questions, photo prompts, games, streaks; "Curated Local Date Ideas (Beta): 60+ unique ideas... Swipe to match" | Swipe-to-match on curated local ideas | $4.99 a week, $12.99 a month, $39.99 or $49.99 a year | A 4.75 (12,041); P 4.7 (13.4K), 500K+ | A 2026-11-29; P 2026-11-22 | Live |
| Couply | iOS, Android | Quizzes, AI coach, date ideas tailored to personality, calendar sync | None | Premium $9.49 to $70.99 | A 4.61 (267); P 4.4 (1.96K), 100K+ | A 2025-03-03; P 2025-10-15 | Live, iOS stale 21 months |
| Flamme | iOS, Android | Daily questions, quizzes, AI coach with "Date Planner" mode; Shared Bucket List (Premium) | None | $6.99 a week, $12.99 a month, $44.99 a year | A 4.72 (422); P 4.4 (3.37K), 100K+ | A 2026-11-21; P 2026-11-21 | Live |
| Paired (market reference) | iOS, Android | Daily questions, quizzes, guided journeys; no decision tooling | None | $14.99 a month; $29.99 to $74.99 a year | A 4.72 (212,346); P 4.6 (64.7K), 1M+ | A 2026-12-03; P 2026-12-05 | Live |
| Best Date Ever | iOS | AI "Cupid Engine" date and gift ideas, "decide what to eat tonight" | AI suggestion | Free with IAP [Unverified: prices] | A 4.59 (22) | 2026-11-20 | Live |

### 2c. Shared bucket lists (persistent couple lists, no decision step)

| App | Platforms | Notes | Price | Rating (count) | Updated | Status |
|---|---|---|---|---|---|---|
| brochi | iOS; Play not found | One partner creates the list and invites the other with a code; real-time edit and complete; photos and notes | Free, no IAP section | A 4.72 (274) | 2026-05-03 | Live |
| Withly | iOS, Android | Unlimited shared items, **tags**, a joint review after completing an item, virtual pet | Free | A 4.91 (11); P 3.6 (116), 5K+ | A 2026-05-11; P 2026-05-11 | Live |
| iBucket | iOS, iPad, Mac, Android | Shared bucket lists with partner, friends, family; travel tracking | Free with IAP | A 4.55 (83); P 3.9 (149), 10K+ | A 2026-12-07; P 2026-12-05 | Live |
| TwoDo | iOS (iPad build) | Curated plus custom items, folders, streaks, "personalized nudges", invite code | Free with IAP | A 4.41 (34) | 2025-11-24 | Live |
| Our Bucket List (Y&U) | iOS, Android | Shared bucket list, to-dos, memories, pet | Free; Android shows ads | A no ratings; P 2.9, 10K+ | A 2026-09-26; P 2026-09-25 | Live |

### 2d. Restaurant group-decision apps (options come from a places API)

| App | Platforms | Mechanic | Filters | Price | Rating (count) | Updated | Status |
|---|---|---|---|---|---|---|---|
| Chicken Tender | iOS, Android | Phones find each other over Bluetooth, no accounts; everyone swipes nearby places; first unanimous yes wins; "Spin for it" to break ties; personal favorites with notes | Cuisine, distance, Open Now on by default, pin a neighborhood | Free (no IAP section) | A 4.65 (333); P 3.0 (34), 5K+ | A 2026-11-25; P 2026-11-20 | Live (since 2020) |
| Where2Eat: Swipe & Match (MooNana) | iOS, Android, browser join | Lobby link, everyone swipes; Premium "Multi-Select Winners: gather all your matches, then vote again" | Premium cuisine filter, search anywhere, favorites | Free with Premium | A 4.5 (8); P 4.0 (12), 500+ | 2026-11-13 (both) | Live |
| Tonight's Bite | iOS; Play not found | Session code; swipe yes, no, or **maybe**; match alert; happy-hour deals (strongest in Southern California) | Distance, price, rating | Free with Premium subscription | A 4.64 (11) | 2026-12-08 | Live |
| ForkYes | iOS, Android | "Nope, Maybe, or Yum" votes; app **ranks** results; added group activities (trivia, karaoke) | Price, distance, availability | Free | A 4.88 (16); P 100+ | A 2026-11-25; P 2026-11-25 | Live |
| Unforkd | iOS, Android | Yelp data; sessions up to 4 people; swipe to match | Cuisine, distance, price | Free | A 5.0 (5); P 50+ | 2026-04-30 | Live |
| Food Flip | iOS | Head-to-head tournament bracket; coin flip for the final two | Nearby | Free (ad-free for early supporters) | A 4.96 (28) | 2025-02-11 | Live, stale 22 months |
| Dinner Decider - Let's Eat! | iOS | Each person **rates 6 places**, app shows combined preference; group play via IAP | Location, time | Free with IAP | A 4.83 (23) | 2021-03-03 | Live, abandoned since 2021 |
| Tenderly Eats, Tastebuddy, DinnerWhere | iOS | Room code, swipe, match | Cuisine, open now (Tenderly) | Free | A 5.0 (6), 5.0 (9), 5.0 (5) | 2026-05-19, 2026-04-19, 2026-08-02 | Live |
| The IDC App; Where to eat?; Food Match; Tenders | iOS | Random pick or swipe match | Categories (Where to eat? also has a user "favorites" category) | Free | A 4.56 (9); 5.0 (8); 5.0 (11); 4.64 (11) | 2019-05-03; 2019-08-31; 2021-08-14; 2022-04-07 | Live but abandoned |
| Where Are We Eating Tonight? (Matt McInerney) | Unclear (Product Hunt; "2yr ago") | Add your own restaurants or use a finder; both swipe; matches; "Spin the Wheel" | ZIP code | Free, no login | n/a | Unknown | [Unverified: still live] |
| Let's Spoon | Unclear (Product Hunt 2025) | Swipe until match; AI review summaries | n/a | Free | PH 5 upvotes | Unknown | [Unverified: still live] |

### 2e. Movie and show pickers

| App | Platforms | Mechanic | Price | Rating (count) | Updated | Status |
|---|---|---|---|---|---|---|
| Queue | iOS, Android | Watch tracker; lists you can build with a partner (per user review); "Swiping with a Friend" (new filters added); spin to pick | Queue+ $3.99 a month, $34.99 a year, lifetime $100 | A 4.69 (12,699); P 3.1 (1.99K), 500K+ | A 2026-12-05; P 2026-12-04 | Live |
| Movie Night: Film & TV Picker (MWM) | iOS; Play not found | Group swipe to match on streaming titles | $7.99 a week; $29.99 to $59.99 a year | A 4.55 (4,381) | 2026-11-17 | Live |
| WePick | iOS, Android | Rooms; swipe titles from your services until a match; the same rooms work for restaurants with reservations | Free | A 4.68 (25) | 2026-11-30 | Live |
| Film Feud | iOS | 2 to 6 phones, short code, no accounts; everyone swipes; liked titles go to a finalists board; Plex library rounds | Free | A 5.0 (9) | 2026-11-23 | Live |
| Matched (Taste Labs) / Taste | Android (Matched); iOS (Taste) | Partners swipe; match when both swipe right | Free with IAP | P 3.7 (782), 100K+; A 4.59 (2,232) | P 2024-11-16; A 2025-03-05 | Live, stale |

### 2f. Random pickers and decision wheels

| App | Platforms | Notes | Price | Rating (count) | Updated |
|---|---|---|---|---|---|
| Tiny Decisions | iOS, Android | Custom wheels, weighted options, coin, numbers | PRO $1.99 a month, $9.99 a year, lifetime $17.99 or $22.99; Android has ads | A 4.71 (89,965); P 3.4 (4.74K), 1M+ | A 2026-12-03; P 2026-12-03 |
| Spin The Wheel - Random Picker | iOS | Custom wheels, presets | Free with ads | A 4.87 (98,922) | 2026-09-14 |
| Decide Now! Spin the Wheel | iOS | Wheels; new weighted options (x0.25 to x10); markets itself on "Where should we eat?" | $1.99 paid | A 4.75 (734) | 2026-08-11 |
| Wheel of Names | Web | Free, ad-supported, cloud save with sign-in, share links; site shows 462,479,318 spins "in 2026" | Free | n/a | Live |

## 3. App notes: what reviewers praise and complain about

Only apps with enough reviews to say something are covered here. Quotes are from US App Store reviews unless marked (P) for Google Play.

### Chicken Tender (closest established restaurant decider, about 6 years old)
- **Praise:** "My wife and I have never decided on a place so quickly. Out of 119 restaurants we only matched on one" (2021-08-22). "A great app for an indecisive family" (2020-08-08). The developer is responsive: filters were added after reviews asked for them (2021-11-20), and Play reviewers in Sept and Oct 2026 praise a redesign.
- **Complaints that map directly onto this concept:**
  - Swipe fatigue and fixed order: "141 places to choose from... always in the same order, there is no element of surprise. I think we only have the patience to swipe 10-15 times before we are over it" (2024-10-29).
  - Wanting their own list: "it'd be nice if it would... let me add my own restaurants. I honestly wouldn't mind sitting and typing out every place" (2020-11-08).
  - Cross-platform: "My husband and I have different phones so he cannot get this app" (2021-12-19; Android has since launched).
  - Wanting to exclude closed places and categories (2021, 2026).

### Lovewick
- **Praise:** couples use the questions on date nights and long drives; Wishlists and "notes on what your partner likes".
- **Complaints:** a June 2024 change cut free cards from 10 a day to 1. This triggered a run of 1-star reviews ("cutting 90% of the daily free content to push me into a paid subscription feels incredibly greedy", 2024-08-22). The complaint still appears in 2026 (P, 2026-07-19: "about to delete app after they have changed it to one card a day"). Also: app freezes from notifications (2025-10-13), repetitive notifications (2025-06-16), photos not saving (P, 2026-07-27). Some users defended the paid tier ("the fee is so minimal if you do the yearly subscription").

### Cupla
- **Praise:** "being able to save wishlists for date nights" (2026-10-28); "helps us to connect and remind us to go on dates" (2026-07-30); couples with ADHD value shared structure (2026-05-12).
- **Complaints:**
  - Basic views paywalled ("Makes you pay money to see a full month view", 2026-05-20; "$35 a year to view a month", 2026-04-02).
  - Partner-invite failure (2026-06-14) and photos that do not sync (2026-08-05, 2026-02-11).
  - Calendar bugs (2026-05-31, 2026-11-07, P 2026-11-25).
  - Pushy upsells.
  - Pushback on AI: "They implemented AI to essentially plan date nights for you... This takes away the human creativity and thoughtfulness" (2026-05-13).

### Candle
- **Praise:** daily connection; "we even tried a farmers market date the app suggested" (2025-07-23); "fun date ideas in your area" (2025-11-04).
- **Complaints:** the onboarding subscribe page has no obvious exit (2025-07-19); accessibility gaps (2026-02-28).

### Couply and Flamme
- **Couply:** "The free questions are extremely limited... the paid version is outrageously expensive" (2023-08-19); pairing bug "Two profiles of me?? Where is my partner? And I paid for Premium" (2024-04-02); iOS not updated since 2025-03-03.
- **Flamme:** mostly 5-star daily-question reviews; one 1-star calls it "a worse version of couplejoy and candle" where "everything feels like it's ai" (2026-03-01).

### Movie Night (MWM)
- **Complaints dominate:**
  - "$8 a week? Seriously?" (2025-10-02); "3 DAY TRIAL"; charges after cancelling (2026-02-04, 2025-08-07).
  - "it made me wait 2 minutes and 30 seconds for an ad I could not skip" after a match with a husband (2025-08-23).
  - "all movies in the same order for each matching session... I guess it works once" (2025-11-14).
  - The deck is "just the most popular movies" (2026-04-03).
  - Several users say they would pay a one-time $5 or watch ads instead.

### Queue
- **Praise:** "perfect to use with your partner because you can collaborate on a list together" (2026-07-07); spin and swipe make picking fun (2025-02-04, Queue+ "well worth the $3 per month").
- **Complaints:**
  - The swipe deck lacks descriptions ("How am I supposed to know if I'm interested... without a description?", 2025-01-10).
  - The same titles keep appearing (2025-07-09).
  - "We swiped for about 15 minutes and only had 5 matches" (2025-06-13).
  - The room code screen never loads (2025-01-05).

### Matched (Taste Labs, Android)
- (P, 2025-10-22): "make it better is a 'maybe' option... if one swipes yes and the other swipes maybe" they could be a "near match".
- (P, 2026-11-09): "I just wish I could have multiple partners on the app at one time".
- (P, 2024-08-11): users get stuck at the "Add Partner" screen until notifications are allowed.

### Tiny Decisions (largest wheel)
- **Use:** people use it to settle dinner ("Couldn't decide what to eat tonight", 2026-12-06).
- **Complaints:** an August 2026 redesign moved the coin flip and other tools behind the wheel, and some users read this as a paywall. This produced a cluster of 1- and 2-star reviews ("Update ruined this app", Aug to Nov 2026). Earlier: ads every one to two minutes (2026-05-21).

### Small new entrants (WeDo, whatnow, List or Pick, Now What?, Where2Eat, ForkYes, Tonight's Bite, WePick, Scratch)
- Few reviews, mostly 5-star and clustered near launch dates, which suggests friends-and-family reviews. Treat them as a weak signal.
- Two useful exceptions:
  - ForkYes: "It also gives each person in the party a voice in picking a restaurant where they otherwise might not speak up" (2026-07-16). This is the accommodating-partner problem.
  - Scratch: "They should at least offer a free scratch date a month or something" (2026-08-13; the reviewer quotes lower prices than the current IAP list, so pricing has probably changed).
- Best Date Ever (AI): "It'll just give you the same date idea over and over again" (2026-04-14) and "It just keeps searching, the app isn't working" (2026-05-03).

## 4. Gap analysis

Legend: Y = yes, P = partial, N = no, ? = not stated in listing. Columns:

- **A:** couple-owned list shared across two phones in real time
- **B:** user-authored ideas across food, activities, shows, and games
- **C:** custom tags with combinable filters
- **D:** more than one decision protocol
- **E:** graded preference (rating, rank, or "maybe") rather than yes/no
- **F:** turn-taking ("whose pick") tracked
- **G:** history of what was done plus novelty nudges
- **H:** remembers dislikes or vetoes in later decisions
- **I:** both iOS and Android

| App | A | B | C | D | E | F | G | H | I |
|---|---|---|---|---|---|---|---|---|---|
| **Couples Decision App (planned)** | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Now What? | ? (no account, likely N) | Y | P | Y | ? | ? | P (history, stats) | ? | N (iOS) |
| Date-Night | N (on device) | P (food, activities) | P (His/Hers/Both, cuisine, price) | N | P (post-date ratings) | N | P | N | N |
| WeDo | N (one phone) | ? (curated deck) | P (vibe, season, budget) | N | N | N | P (memories) | N | Y [site] |
| whatnow | N | Y | P (categories) | N | N | N | N | N | N |
| List or Pick | N | Y (per decision) | N | N | N | N | ? | N | N |
| TandemFire | Y | P | ? | P (overlap list, weekend swipe) | N | N | P | N | Y (+web) |
| Tinydates | Y | Y | ? | N | N | N | P | N | N |
| Lovewick | Y | P (library plus saves) | P (time, cost filters on library) | N | N | N | P | N | Y |
| Cupla | Y | Y (wishlists, social saves) | ? | N | N | N | P (date-night goal reminders) | N | Y |
| Candle | Y | N (curated) | N | P (swipe match, beta) | N | N | P (streaks) | N | Y |
| brochi / Withly | Y | Y | N / Y (Withly tags) | N | N | N | P (completion log) | N | N / Y |
| Chicken Tender | N (session) | N (places API) | P (cuisine, open now) | P (match plus spin tie-break) | N | N | N | N | Y |
| Where2Eat | N | N | P | P (match plus re-vote, Premium) | N | N | N | N | Y |
| ForkYes / Tonight's Bite | N | N | P | N | P (Maybe tier, ranking) | N | N | N | Y / N |
| Queue | P (shared lists) | N (shows only) | P | P (swipe with friend, spin) | N | N | Y (watch history) | N | Y |
| Tiny Decisions / Decide Now! | N | Y | N | P (wheel, coin, number) | P (weights) | N | N | N | Y / N |

**What is well served (crowded, low differentiation):**
- Swipe-until-both-say-yes on nearby restaurants: more than 15 apps, most with fewer than 30 ratings.
- Random spinning of any list: very large usage, ad and freemium funded.
- Curated date-idea inspiration: Lovewick, Candle, WeDo, Scratch, Date Jar apps.
- Persistent shared couple lists without decisions: brochi, Withly, iBucket, Cupla wishlists, Tinydates.
- Movie swipe-matching: Movie Night, Queue, WePick, Film Feud, Matched.

**What is not served (no app found doing it):**
- **Deciding from the couple's own long-lived backlog across every category.** Restaurant and movie pickers pull from catalogues. Couple apps store wishlists but do not decide. The only apps that decide from your own list (Date-Night, whatnow, Now What?, wheels) are single-device.
- **Protocols beyond "unanimous yes" and "random":**
  - 1 to 10 rating with a combined score: only Dinner Decider did something like this (rate 6 places), and it has been abandoned since 2021.
  - Merged ranking: not found. Food Flip's bracket is the nearest, and it is single-user.
  - "Three and cut": not found as an app. List or Pick does "you list three spots, they pick one". Reddit's "5-2-1 system" (five options, the other picks two, the first chooses) is the same family of protocol, done by hand.
- **Fairness over time:** no app tracks whose turn it is to decide, or who usually gives way.
- **History-aware novelty:** nudges exist only as streaks, date-frequency goals (Cupla), weather hints (Date Jar), or morning-after reminders (WeDo). None says "you have not done X in 3 months" or avoids repeats based on a joint log.
- **Dislike memory and easy veto that persists:** not found. Lovewick's "hide from partner" is about surprises, not vetoes.
- **Partial preference:** "maybe" appears only in Tonight's Bite and ForkYes, and Matched users request it.
- **Private simultaneous input across two phones on a persistent list.** WeDo does hidden input but only on one phone with a curated deck. Restaurant apps do it on two phones but only for one session.

## 5. How people solve this today without a dedicated app

### The "I don't know, you pick" pattern (Reddit, via secondary sources)
I could not open Reddit directly from this environment. The quotes below come from MEL Magazine articles that link the threads. The thread URLs are listed in Sources and were not opened by me.

- r/relationships, "My (20F) boyfriend (20M) never picks where we eat": "Sometimes he says he doesn't care, sometimes he lists options and waits expectantly for me to pick between them." and "I know that this concern seems silly, but I feel like I'm putting all the effort in here." (quoted in MEL, 2021-08-19)
- r/relationship_advice, "How to deal with SO who never wants to pick": "She loves going out and doing stuff but I'm always the one who has to pick or make plans. When I ask her, all I ever get is an 'it doesn't matter to me.'" (quoted in MEL, 2021-08-19)
- MEL's own list of causes, drawn from those threads:
  - passivity that leaves one partner as the permanent decider, who grows resentful
  - fear of blame if the pick disappoints
  - politeness
  - shifting cravings
  - falling back on familiar places
- **Hand-run protocols** from r/AskMen and r/funny (quoted in MEL, 2022-02-07):
  - the "5-2-1 System": one partner lists five, the other picks two, the first makes the final choice, and roles swap each time. Its author says it "solves so many indecision-related issues".
  - a three-option variant
  - each partner names what they do not want
  - a 15-minute deadline with a penalty restaurant (the "nuclear option")
- Developers cite the same pain in their copy. Food Flip: a partner "that always wants to eat but only says 'idk' or 'idc'... (and then they still don't like what you pick)". The IDC App (2019) scripts the exact "I don't care, it's up to you!" loop.
- Not covered: r/datingoverthirty and direct searches of r/relationship_advice were blocked. [Unverified]

### Date jars
- The Gottman Institute's "Date Night in a Jar" (published 2012-11-02, updated 2026-01-16): "come up with a list of things you both want to try", keep adding as ideas come up, write each on a slip or popsicle stick, and draw for date night. This is essentially a manual shared backlog with a random draw.
- Commercial jars exist: Hallmark "A Year of Date Nights Idea Jar" (52 tickets), a personalized Date Night jar at $24.99 from Personalization Mall, and Uncommon Goods' "Personalized Date Night Decider". [Seen in search results only; not opened]
- About a dozen "date jar" apps exist. Several are already removed (see section 6).

### Spinner wheels
- Wheel of Names (web) shows 462 million spins in 2026. Tiny Decisions and Spin The Wheel each have roughly 90 to 100 thousand US ratings, and reviewers use them for dinner. These are single-user tools: no partner input, no tags, no history.

### Notion, Google Sheets, Notes
- The Notion Marketplace has couple templates, for example "Couples' Tracker for Dates & Important Days" (Rho's Flow, 5.0 from 19 ratings, reviews dated 2025-12-27 and 2026-07-29). Gridfiti lists a Notion "Date Ideas Planner" that logs and rates spots. A search summary described a Notion template that filters ideas by indoor or outdoor and picks one at random [Unverified: which template]. Paid Notion "relationship dashboards" are sold on Gumroad and Product Hunt.
- Google Sheets: an "Activity Randomizer" tutorial that drew from a Sheet now returns 404 (2026-12-08). The DIY approach is a list plus a RANDBETWEEN formula.
- What this shows: people already keep a backlog and want a random or fair draw from it. They assemble it from general tools that lack partner input, fairness, or history.

## 6. Market signals

### Demand
- **Couples apps have real scale and revenue.**
  - Paired: 212,346 US iOS ratings; 1M+ Android downloads; listing claims 8 million downloads. Raised $1M in 2020 and a $3.6M seed in 2021, when it reported 5,000+ paying subscribers (TechCrunch).
  - Candle (YC F24): about 300,000 users including 150,000 couples, DAU/MAU around 50%, and monthly revenue past $150,000 six months after launch (TechCrunch, 2025-09-24).
  - Between: 10M+ Android downloads.
  - Cupla claims 500,000+ couples.
  - Arya reportedly raised $21M in March 2026 for an "AI-enabled couples wellness platform", and LovOn $850k pre-seed in May 2025. [Search summaries only; not opened]
- **The decision niche shows interest but little traction.**
  - Dozens of "decide where to eat" and "date night decider" apps launched in 2025 and 2026. Almost none has more than 30 US ratings; Chicken Tender (333) is the established exception.
  - Generic wheels have very high usage, which suggests the habit is common but solved "good enough" for free.
  - The Twogether maker said on Product Hunt that his target market is "fairly small". [Product Hunt page summary]
- **A market-size claim of USD 265.4M for couples relationship apps in 2025** came from a market-research vendor in search results. [Unverified methodology; low confidence]

### Monetization in the category
- **Relationship apps:** freemium subscriptions, typically $30 to $75 a year or $10 to $15 a month, sometimes with weekly plans.
  - Paired $14.99 a month, up to $74.99 a year
  - Candle $39.99 or $49.99 a year, plus consumable "sparks"
  - Flamme $44.99 a year
  - Couply up to $70.99
  - Cupla $34.99 a year
  - Lovewick $29.99 a year
  - TandemFire $59.99
- **"One subscription covers you both"** is a stated selling point (TandemFire, Scratch).
- **Small decision apps:** free; free plus a small subscription (List or Pick $24.99 a year; WeDo $44.99 a year or $34.99 lifetime); lifetime unlocks (Scratch $69.99, Tiny Decisions $17.99 or $22.99); a one-time paid app (Decide Now! $1.99); or ads (Spin The Wheel, Tiny Decisions on Android, Wheel of Names).
- **Restaurant deciders** experiment with deals and rewards (Chicken Tender offers, Tonight's Bite happy hours) and reservations (WePick).

### Shutdowns, removals, and abandonment
- **Meta's Tuned** (couples messaging, shared notes and lists): launched April 2020, shut down 2022-09-19 after about 909,000 downloads (Sensor Tower via TechCrunch, 2022-07-25). No official reason was given. TechCrunch pointed to weak integration with Meta products, competition from Between and Couply, and Meta's shift away from building in-house experiments.
- **Avocado** (couples app by ex-Googlers, 2012, backed by General Catalyst and Lightspeed): a Dealroom profile says it was discontinued on 2017-02-28 after announcing the shutdown on its blog, citing a stalled product and financial pressure. [Search snippet only; Dealroom returned 403]
- **Category crowding is old news.** TechCrunch, 2013-02-11: "Couples apps, please stop mating and start consolidating", naming Avocado, Between, Couple (formerly Pair), Duet, SimplyUs, Twosome.
- **Removed from the App Store** (404 on 2026-12-08, no result in 20 storefronts). Names are as they appeared in search results:
  - SwipeBite: Swipe to Eat (id6749274588)
  - NLove (id6747909404)
  - Matchaurant (id6449405715)
  - FoodMatchUp (id6754169983)
  - DateMatch: Date Ideas App (id6759534445)
  - lovelist: couples bucket list (id6760225585)
  - 100 Date Ideas: CoupLove (id6751044690)
  - Things With You (id6443928590)
  - My Date Jar (id1613734886)
  - We Pick Eats (id6444175160)
  - The Date Jar (id6452385030)
  - Food Swipe (id6748421252)
  - an Indian-store "Date Night" (id1498044864)
  - an unnamed date-idea app (id6753636923)
  - Twogether: Shared Date Ideas (id6754606984)
  - Reasons are unknown.
- **Live but abandoned:** The IDC App (last update 2019-05-03), Where to eat? (2019-08-31), Dinner Decider (2021-03-03), Food Match (2021-08-14), Tenders (2022-04-07), Matched for Android (2024-11-16), Taste iOS (2025-03-05), Couply iOS (2025-03-03), Food Flip (2025-02-11), Shake N Date (Australia only, 2024-05-20), Date-Night (2025-12-07).
- **Google Maps group planning** (shortlist places and let friends vote, launched September 2018 per Google's blog): I could not confirm whether it still exists. [Unverified]

## 7. Features worth borrowing

| Feature | Seen in | Why it fits this app |
|---|---|---|
| Private input, revealed together | WeDo ("Answers stay hidden until both turns finish"), Candle answer reveal | Stops the accommodating partner from anchoring on the other's choice |
| A "maybe" tier and ranked results | Tonight's Bite (yes/no/maybe), ForkYes (Nope/Maybe/Yum, ranked); requested by Matched users | Supports Rate and Rank modes and avoids the empty result of unanimous yes/no |
| Spin or coin as a tie-breaker | Chicken Tender, Food Flip, Tiny Decisions | Cheap, fun last step after a fair narrowing |
| Weighted random | Decide Now! (x0.25 to x10), Tiny Decisions | "Surprise me" can weight by combined ratings |
| Both / Mine / Partner views | WeDo, Date-Night (His/Hers/Both) | Keeps one-sided favorites visible and shows whose idea it was |
| Two-round voting: collect matches, then vote again | Where2Eat Premium "Multi-Select Winners" | A natural bridge to Three and cut |
| Join from a link without installing | Where2Eat, List or Pick | Lowers partner onboarding friction for a possible small-group expansion |
| Open Now and distance defaults | Chicken Tender | For restaurant ideas, avoid suggesting closed places |
| Save from Instagram or TikTok share sheet | Cupla, Tinydates | "Add in seconds" from where ideas are found |
| Curated seasonal starter decks | Scratch, WeDo, Lovewick | Solves the empty-list cold start |
| Calendar handoff plus "Did you do it?" memory | WeDo, Tinydates, Cupla | Feeds the history and novelty features |
| Date-frequency goal reminders | Cupla | A gentle novelty nudge that users praise |
| Hide an idea from partner | Lovewick | Lets surprise ideas live in the same backlog |
| Tags on shared list items | Withly | Proof that couples will tag; keep it fast |
| One subscription covers both partners | TandemFire, Scratch | Expected in couple apps |
| No-account quick start | Chicken Tender, whatnow, Now What?, Film Feud | Reduces friction; accounts can come at pairing |

## 8. Pitfalls to avoid

1. **Taking away free value after launch.** Lovewick (10 to 1 free cards, 2024), Tiny Decisions (2026 redesign) and Cupla (month view paywalled) all drew review floods. Decide the free core on day one.
2. **Aggressive pricing for a utility.** Movie Night's $7.99 a week, 3-day trial, and unskippable 2.5-minute ads produce mostly 1-star reviews. Users say they would pay once (about $5) or accept ads.
3. **Same items, same order.** Reported for Chicken Tender, Movie Night and Queue. Shuffle and rotate, and use history.
4. **Swipe fatigue.** "Patience to swipe 10-15 times" out of 141. Small option sets (the planned default of 3) fit this evidence.
5. **iOS-only when partners differ.** "My husband and I have different phones" (Chicken Tender, 2021). Many close competitors are iOS-only, which is an opening for an iOS plus Android app.
6. **Pairing and sync failures.** Matched's partner-code dead end, Cupla's invite and photo-sync bugs, Couply's "two profiles of me". Pairing is the most fragile flow in two-person apps.
7. **Thin cards.** Queue's swipe deck without descriptions. Each idea needs enough context to rate quickly.
8. **AI that feels generic or replaces thoughtfulness.** Cupla and Best Date Ever reviews, and the Flamme "everything feels like it's ai" complaint.
9. **Repetitive or noisy notifications.** Lovewick. Novelty nudges must be rare and useful.
10. **Hard limits on group size.** Matched users want "multiple partners", and Cupla users want a family of 4. Even if v1 is for two, keep the data model open to small groups.
11. **Discoverability and churn.** Many near-identical decider apps are removed or abandoned within a year. A personal-first build avoids this risk, but growth would need a sharper hook than "swipe to match".

## 9. What I could not verify

- Whether Now What?, whatnow, and Date Jar sync between two phones. The listings say "no account" or "data stays on your device", which suggests not.
- Google Play availability for Now What?, whatnow, List or Pick, Tonight's Bite, Movie Night (MWM), brochi, Scratch, Tinydates, Date-Night and Film Feud. I did not find listings, and absence is not proven. WeDo's site links to Google Play, but I did not open that listing.
- Whether Where Are We Eating Tonight? and Let's Spoon are still live (Product Hunt pages only).
- Direct Reddit content, including r/datingoverthirty. Reddit quotes come via MEL Magazine.
- Google Maps group planning's current status.
- Funding figures for Arya and LovOn, the Avocado shutdown date, and the couples-app market size (search summaries only).
- Pricing for Date Jar (Stoyanov), Best Date Ever, Tinydates and Tonight's Bite Premium.
- Hands-on behavior of every app (nothing was installed).
- The web-search budget ran out before I could run extra searches on Google Maps lists and more Reddit-adjacent forums. `playnowwhatapp.com` (Now What?'s legal site) was not reachable from this environment.

## 10. Sources

All accessed 2026-12-08.

### Store data endpoints (method)
- Apple iTunes Lookup API (US and 19 other storefronts): https://itunes.apple.com/lookup?id=APP_ID&country=us
- Apple customer review feed: https://itunes.apple.com/us/rss/customerreviews/page=1/id=APP_ID/sortby=mostRecent/json
- Google Play pages: https://play.google.com/store/apps/details?id=PACKAGE&hl=en_US&gl=US

### App Store listings (US)
- Now What? Decide Together: https://apps.apple.com/us/app/now-what-decide-together/id6782714602
- Date-Night: https://apps.apple.com/us/app/date-night/id6755897674
- WeDo: Date Ideas & Couple Game: https://apps.apple.com/us/app/id6757436887
- whatnow: https://apps.apple.com/app/id6757652873
- List or Pick: https://apps.apple.com/us/app/id6769213510
- TandemFire: https://apps.apple.com/us/app/id6755414945
- Tinydates: https://apps.apple.com/us/app/tinydates/id6745665946
- Date Jar: Couples Dating Ideas: https://apps.apple.com/us/app/id6751650628
- Date Jar Ideas: https://apps.apple.com/app/id6761776957
- Scratch: Couples Date Ideas: https://apps.apple.com/us/app/id6790284382
- Lovewick: https://apps.apple.com/us/app/id1516199115
- Cupla: https://apps.apple.com/us/app/id1557764033
- Candle: https://apps.apple.com/us/app/id6743355635
- Couply: https://apps.apple.com/us/app/id1484241314
- Flamme: https://apps.apple.com/us/app/id1583601044
- Paired: https://apps.apple.com/us/app/id1469609343
- Best Date Ever: https://apps.apple.com/us/app/id6748460083
- brochi: https://apps.apple.com/us/app/id6754255029
- Withly: https://apps.apple.com/app/id6752386496
- iBucket: https://apps.apple.com/us/app/ibucket/id864052715
- TwoDo: https://apps.apple.com/us/app/id6748840154
- Our Bucket List: https://apps.apple.com/us/app/id6758780732
- Chicken Tender: https://apps.apple.com/us/app/chicken-tender/id1514175364
- Where2Eat: https://apps.apple.com/us/app/id6757765189
- Tonight's Bite: https://apps.apple.com/app/id6757810400
- ForkYes: https://apps.apple.com/us/app/id6759871715
- Unforkd: https://apps.apple.com/us/app/unforkd/id6760378149
- Food Flip: https://apps.apple.com/app/id6740217074
- Dinner Decider: https://apps.apple.com/us/app/id1516499023
- Tenderly Eats: https://apps.apple.com/us/app/tenderly-eats/id6758745741
- Tastebuddy: https://apps.apple.com/app/id6737732908
- DinnerWhere: https://apps.apple.com/us/app/dinnerwhere/id6760210873
- The IDC App: https://apps.apple.com/us/app/the-idc-app/id1462200398
- Where to eat?: https://apps.apple.com/us/app/id1467231793
- Food Match: https://apps.apple.com/us/app/id1473298709
- Tenders: https://apps.apple.com/us/app/id1606224787
- Queue: https://apps.apple.com/us/app/id1554132853
- Movie Night (MWM): https://apps.apple.com/us/app/id1554471846
- WePick: https://apps.apple.com/us/app/id6804851149
- Film Feud: https://apps.apple.com/us/app/id6796792825
- Taste: https://apps.apple.com/us/app/id1361180197
- Tiny Decisions: https://apps.apple.com/us/app/id1338769645
- Spin The Wheel: https://apps.apple.com/us/app/id1467343690
- Decide Now!: https://apps.apple.com/us/app/id383718755
- Between: https://apps.apple.com/us/app/id458035189
- Beli: https://apps.apple.com/us/app/id1478375386
- Shake N Date (Australia): https://apps.apple.com/au/app/shake-n-date/id1546058020

### Google Play listings
- Paired: https://play.google.com/store/apps/details?id=com.getpaired.app
- Candle: https://play.google.com/store/apps/details?id=com.encore.candleapp
- Lovewick: https://play.google.com/store/apps/details?id=com.lovewick.app
- Flamme: https://play.google.com/store/apps/details?id=app.createaspark.mobile
- Cupla: https://play.google.com/store/apps/details?id=app.cupla
- Couply: https://play.google.com/store/apps/details?id=io.couply.android
- Between: https://play.google.com/store/apps/details?id=kr.co.vcnc.android.couple
- Chicken Tender: https://play.google.com/store/apps/details?id=com.kvl.chickentender
- Where2Eat: https://play.google.com/store/apps/details?id=com.moonanastudio.where2eat
- Unforkd: https://play.google.com/store/apps/details?id=com.unforkd.app
- ForkYes: https://play.google.com/store/apps/details?id=app.forkyes.mobile
- TandemFire: https://play.google.com/store/apps/details?id=com.blueridgehollow.tandemfire
- Queue: https://play.google.com/store/apps/details?id=co.queue.app
- Tiny Decisions: https://play.google.com/store/apps/details?id=com.nixwang.tinydecisions
- Matched (Taste Labs): https://play.google.com/store/apps/details?id=io.taste.matched
- Withly: https://play.google.com/store/apps/details?id=com.chokarie.withly
- Our Bucket List: https://play.google.com/store/apps/details?id=com.yandu.ourbucketlist
- iBucket: https://play.google.com/store/apps/details?id=com.kaimallie.ibucket

### Developer sites and Product Hunt
- WeDo: https://wedo.principlesocials.com
- TandemFire: https://tandemfire.com
- whatnow: https://whatnow.click
- WePick: https://wepick.io
- Twogether on Product Hunt: https://www.producthunt.com/posts/twogether
- Where Are We Eating Tonight?: https://www.producthunt.com/p/where-are-we-eating-tonight/where-are-we-eating-tonight
- Let's Spoon: https://www.producthunt.com/posts/let-s-spoon
- Wheel of Names: https://wheelofnames.com/

### Articles, Reddit (via articles), and workaround sources
- MEL Magazine, "The longer the relationship, the harder it is to pick a restaurant" (2021-08-19): https://melmagazine.com/en-us/story/the-longer-the-relationship-the-harder-it-is-to-pick-a-restaurant
- MEL Magazine, "Where do you want to eat? solutions" (2022-02-07): https://melmagazine.com/en-us/story/where-do-you-want-to-eat-solutions
- Reddit threads cited by MEL (not opened by me):
  - https://www.reddit.com/r/relationships/comments/8b2w0j/my_20f_boyfriend_20m_never_picks_where_we_eat/
  - https://www.reddit.com/r/relationship_advice/comments/a28mgq/how_to_deal_with_so_who_never_wants_to_pick/
  - https://www.reddit.com/r/AskMen/comments/ng0o2a/dont_ask_your_wife_or_girlfriend_what_she_wants/
  - https://www.reddit.com/r/funny/comments/20b9ei/asking_your_girlfriend_what_she_wants_to_eat/
  - https://www.reddit.com/r/offmychest/comments/fqqkf7/the_real_reason_women_cant_pick_a_restaurant_on/
- Gottman Institute, "Date Night in a Jar": https://www.gottman.com/blog/weekend-homework-assignment-date-night-in-a-jar/
- Notion Marketplace, Couples' Tracker for Dates & Important Days: https://www.notion.com/en-gb/templates/couples-tracker-for-dates-important-days
- Gridfiti, Notion relationship templates (search result only): https://gridfiti.com/notion-relationship-templates/
- Activity Randomizer Google Sheet tutorial (404 on 2026-12-08): https://activity-randomizer.netlify.com/google-sheet-tutorial
- Hallmark date jar (search result only): https://www.hallmark.com/lifestyle/puzzles-and-games/party-games/a-year-of-date-nights-idea-jar-1MJV3707.html
- Personalization Mall jar (search result only): https://www.personalizationmall.com/Date-Night-Personalized-Glass-Storage-Jar-p31851.prod
- Uncommon Goods Date Night Decider (search result only): https://uncommongoods.com/product/personalized-date-night-decider

### Market and shutdown sources
- TechCrunch on Candle (2025-09-24): https://techcrunch.com/2025/09/24/these-yc-founders-pivoted-5-times-before-building-a-social-app-that-nabbed-300k-users-and-over-1m-arr-in-6-months
- TechCrunch on Paired seed (2021-05-27): https://techcrunch.com/2021/05/27/paired-pulls-in-3-6m-to-encourage-more-couples-to-get-cosy-with-app-based-relationship-care
- TechCrunch on Meta Tuned shutdown (2022-07-25): https://techcrunch.com/2022/07/25/meta-is-shutting-down-tuned-its-social-app-for-couples/
- TechCrunch, "Couples apps, please stop mating and start consolidating" (2013-02-11): https://techcrunch.com/2013/02/11/couples-apps-please-stop-mating-and-start-consolidating/amp/
- Dealroom, Avocado (403; snippet only): https://app.dealroom.co/companies/avocado
- Arya funding (search summary only): https://hitconsultant.net/2026/03/13/arya-raises-21m-ai-relationship-os-couples-wellness/
- LovOn funding (search summary only): https://startupsmagazine.co.uk/article-lovon-raises-850k-ai-relationship-coach-couples
- Google blog, group planning in Maps (2018; current status unverified): https://blog.google/products/maps/all-together-now-group-planning-google-maps/
