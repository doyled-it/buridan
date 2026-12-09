# 04: Backend, sync, identity and distribution for a two-person shared-data app

Research date: 2026-12-08. Every price, limit, version and status below was checked on 2026-12-08 against the vendor page, docs, or package registry named next to it. Items I could not verify are marked "not verified" and listed again in section 10.

How this was checked:

- Vendor pricing pages, docs and changelogs were fetched directly.
- Package versions and publish dates come from the npm registry (`registry.npmjs.org`) and pub.dev (`pub.dev/api/packages`) on 2026-12-08.
- The GitHub API was not reachable from this session, so repository activity comes from release dates on npm and pub.dev instead.
- The shared web-search budget ran out partway through. After that, only official URLs were fetched directly, and some secondary questions stayed open (section 10).

## 1. Summary

- **The app's data is tiny.** About 1 to 5 MB per couple, a few dozen writes a day, and one sharing boundary per couple. That shape suits "one small server object per couple" or "one shared zone per couple", and it keeps cost close to zero at small scale on several platforms.
- **The vendor landscape changed a lot in 2025 to 2026.** Instant Cloud is closed to new signups and shuts down on 2027-08-31 (its team joined OpenAI). Triplit's team joined Supabase (2025-10-08) and its client has had no release since 2025-07-31. Supabase is acquiring Turso (announced 2026-10-02). Deno joined Cloudflare (2026-10-09) and Deno Deploy sunsets in April 2027. Jazz split into a maintenance-mode "classic" line and a rewritten Jazz 2 beta. Realm/Atlas Device Sync reached end of life on 2025-09-30. Replicache is in maintenance mode. **Conclusion: keep the sync protocol and data format small and your own.**
- **React Native/Expo has many more local-first options than Flutter.** TinyBase, Evolu, LiveStore, Jazz, Instant and Zero are JavaScript-only. Flutter is well served only by Firebase, Supabase, Appwrite, PowerSync, Ditto, PocketBase, and a hand-built Drift (SQLite) plus custom sync.
- **Recommended default:** Expo app, local SQLite, a last-writer-wins plus append-only event-log data model, and one Cloudflare Durable Object per couple as the relay. It is $0 on Workers Free up to roughly 500 to 1,000 active couples, then $5 a month. Add end-to-end encryption if privacy is a selling point.
- **"Free" is $0 only if both phones are Android, or if you ship a PWA.** Any native iPhone install beyond Xcode's 7-day free provisioning needs the Apple Developer Program at 99 USD a year. Push notifications, TestFlight, CloudKit and Sign in with Apple all sit behind that fee.

## 2. Workload assumptions used for every cost estimate

These are illustrative, not measured.

- An active couple has 2 devices, about 8 app sessions a day in total, about 40 writes a day in total (ideas, ratings, session moves), and each write fanned out to the other device.
- Server-side footprint per couple is about 3 MB: ideas plus history plus sync metadata, with a few thousand records of under 1 KB each.
- Sync egress is about 5 MB per couple per month: deltas plus an occasional full resync to a new device.
- "10 / 1,000 / 100,000 couples" assumes every couple is active, so the figures are upper bounds. Real monthly-active ratios are usually far lower.
- Costs are USD per month and leave out the Apple fee (99 USD a year) and the Google Play fee (25 USD one-time).

## 3. What changed recently (verified 2026-12-08)

| Event | Date | Impact | Source |
|---|---|---|---|
| Instant team joins OpenAI. Instant Cloud closed to new signups, apps shut down 2027-08-31, backups kept to 2028-08-31. Self-hosting guide published. | Announcement in 2026 (one report says Aug 22). Shutdown 2027-08-31 | Do not start on Instant Cloud | instantdb.com/pricing, instantdb.com/essays/instant_team_joins_openai |
| Triplit team joins Supabase. Supabase "will not directly integrate Triplit". | 2025-10-08 | Treat as unmaintained. Last @triplit/client is 1.0.50 (2025-07-31). | supabase.com/blog/triplit-joins-supabase, npm |
| Supabase acquiring Turso. "For existing users, nothing changes." | 2026-10-02 | Turso Sync future tied to Supabase's agent-database strategy | supabase.com/blog/supabase-is-acquiring-turso |
| Deno joins Cloudflare. Deno Deploy runs 6 more months (banner: "sunset in April 2027"). Runtime gets 1 more year of fixes. | 2026-10-09 | Do not start on Deno Deploy or Deno KV | deno.com/blog/cloudflare, deno.com/deploy/pricing |
| Jazz 2 (relational, server-authoritative, self-host first) replaces classic Jazz. Classic gets security and blocking fixes only. Classic Jazz Cloud stays up "until everyone has had a fair chance to migrate". | Jazz 2 alpha 2026-02-17, SQLite pivot 2026-11-07, beta.8 2026-12-07 | Classic is a dead end. Jazz 2 is beta. | jazz.tools, jazz.tools/blog, npm |
| Atlas Device Sync (Realm) end of life | 2025-09-30 | Realm is local-only now | mongodb.com/docs/atlas/device-sdks/deprecation |
| Replicache in maintenance mode; Zero is the successor | Ongoing | Do not start on Replicache | replicache.dev |
| Firebase Cloud Storage requires the Blaze plan; Spark projects lost default-bucket access | 2026-02-03 | Spark has no file storage | firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024 |
| Android developer verification enforced in BR, ID, SG and TH. Global in 2027. Free "limited distribution" accounts launched. | 2026-09-30 | Sideloading needs a registered developer (or the advanced flow) from 2027 | developer.android.com/developer-verification |
| Jamsocket (y-sweet's host) joined Modal. Last y-sweet client 0.9.1 (2025-09-16). | 2025 (date not verified) | Prefer Hocuspocus or y-partyserver for Yjs | jamsocket.xyz/blog, npm |

## 4. Comparison table

One comparison, split in two for width. Part A covers capabilities. Part B covers limits, cost, lock-in and risk. Versions are the latest on npm or pub.dev on 2026-12-08.

### Part A: capabilities

| Option | Offline | Realtime | Two-user sharing model | Auth | E2EE | React Native / Expo | Flutter |
|---|---|---|---|---|---|---|---|
| Jazz classic (0.20.x) + Jazz Cloud | Yes (local-first CoValues) | Yes | Groups with roles; invite links with the secret in the URL fragment. "Invites do not expire and cannot be revoked." | Built in (passkey/passphrase in classic docs; not re-verified) | Yes: permissions are cryptographic in classic | Yes (classic RN; not re-verified) | No |
| Jazz 2 (jazz-tools 2.0.0-beta.8) | Yes ("React Native is always local-first") | Yes | Server-enforced policies on roles, claims, membership | Your backend's claims | Optional: "sensitive fields can be encrypted and hidden from the server" | Yes (jazz-rn 2.0.0-beta.8) | No (Rust/Swift/Kotlin/Go clients experimental) |
| InstantDB | Yes | Yes | Permission rules | Built in | No | Yes (@instantdb/react-native 1.0.67, 2026-08-31) | No |
| Triplit | Yes | Yes | Schema roles/permissions | JWT | No | Yes | No |
| Evolu (@evolu/common 8.30.0) | Yes (SQLite) | Yes, via relay | Owners: a SharedOwner (write) or SharedReadonlyOwner shared by link | Local keys/mnemonic; no accounts | Yes, by default; relays store ciphertext | Yes (@evolu/react-native 16.4.1) | No |
| LiveStore (0.5.1) | Yes (SQLite plus event log) | Yes, via sync provider | One store per couple (storeId); auth in your sync backend | Yours | Not built in | Yes (@livestore/adapter-expo) | No |
| TinyBase (10.1.0) | Yes (expo-sqlite persister) | Yes (WsSynchronizer) | One path per couple on WsServer or WsServerDurableObject; `authorize`, `canWriteCell`, `canWriteValue` since v10.1 | Yours (token in URL query) | No; server holds a merged copy | Yes, works in Expo Go (Expo guide) | No |
| Automerge (3.5.0; repo 2.x, 3.0 alpha) | Yes | Yes | Share a document URL with a sync server; access control (Keyhive) still in development | None built in | Not yet (Keyhive/BeeKEM research) | Awkward: WASM on Hermes needs workarounds | Experimental Dart bindings (0.0.0) |
| Yjs (13.6.33) + Hocuspocus 4.10 / y-partyserver 2.2 / y-sweet 0.9.1 | Yes (community y-expo-sqlite 0.1.0, 2024) | Yes | One room per couple; server auth hooks | Yours | No (server sees updates) unless custom | Yes (JS) | y_crdt Dart port 0.2.0 (2025-07), experimental |
| Ditto (5.2.0) | Yes | Yes: cloud plus P2P mesh | Shared collections | Ditto identity (not re-verified) | Not verified | Yes | Yes (ditto_live 5.2.0) |
| PowerSync (RN 2.4.3, Dart 2.6.5) | Yes (SQLite) | Yes | Sync Streams over your Postgres/MongoDB/MySQL; writes go through your backend | Your JWT (for example Supabase Auth) | No | Yes | Yes |
| ElectricSQL (client 1.5.28) | Read path only; offline writes are yours | Yes | Shapes behind your auth proxy | Yours | No | JS client; RN not documented | Legacy Dart pkg (0.8.2, 2024) |
| Zero (1.12.0) | Reads only: "writes are rejected" offline | Yes | Server-side permissions | Your JWT | No | Yes (needs kvStore: expo-sqlite or op-sqlite) | No |
| Replicache (15.3.0) | Yes | Yes (with your poke channel) | Your backend | Yours | No | Yes | No |
| RxDB (17.6.0) | Yes | With replication plugins | Backend-defined | Backend | Encryption is premium | Yes; SQLite storage is premium | Stale (2023 beta) |
| WatermelonDB (0.28.0) | Yes | You build pull/push | Your backend | Yours | No | Yes (needs dev build) | No |
| Legend-State v3 (beta) | Yes (MMKV, AsyncStorage, expo-sqlite) | Via plugins (Supabase, Keel, CRUD) | Backend's | Backend's | No | Yes | No |
| PouchDB 9.0 / CouchDB | Yes | Live replication | One database per couple with members | CouchDB users | No | Community adapters only | No |
| Couchbase Lite + Capella App Services | Yes | Yes (+ P2P) | Collections/channels with grants | App Services users | No | Yes (@couchbase/couchbase-lite-react-native 1.1.2, "Enterprise") | Community cbl 4.0.0 |
| Realm (20.2.0) | Local only | Sync end of life 2025-09-30 | n/a | n/a | n/a | Local only | Local only |
| Turso + Turso Sync | Yes (local SQLite, push/pull) | Pull-based (realtime not verified) | One database per couple or a shared database | Tokens | Encryption at rest | Yes (@tursodatabase/sync-react-native 0.8.4), public beta | Not verified |
| TanStack DB (1.0.0-rc, new entrant) | Client collections over a backend | Via backend | n/a | n/a | n/a | JS | No |
| Firebase (Firestore, Auth, FCM) | Yes: on by default on mobile, 100 MB cache, writes queued, last write wins | Yes (listeners) | One couple document with a member list; security rules | Anonymous, email, Google, Apple; phone auth not on Spark | No (client-side only) | Yes (JS SDK 13.4.0, @react-native-firebase 27.2.0) | Yes (cloud_firestore 7.2.0) |
| Supabase | No built-in offline (pair with PowerSync, Legend-State or Brick) | Yes (Realtime) | Row-level security on couple_id | Supabase Auth incl. anonymous | No | Yes | Yes (supabase_flutter 2.18.4) |
| Appwrite Cloud | No built-in offline | Yes | Teams plus document permissions | Appwrite Auth | No | Yes (react-native-appwrite 4.0.0) | Yes |
| Convex (1.51.1) | Offline not documented (not verified) | Yes (reactive queries) | Membership checks in functions | Convex Auth or third party | No | Yes | Community convex_flutter 3.0.1 |
| PocketBase (server v0.43.1) | No built-in offline sync | Yes (SSE subscriptions) | Record API rules | Built in: email/password, OAuth2 | No | Yes (JS SDK 0.29.0) | Yes (Dart SDK 0.26.0) |
| Cloudflare Workers + Durable Objects (SQLite) + D1 | You build it (client keeps a local DB) | Yes (WebSockets with hibernation) | One Durable Object per couple is a natural boundary | Yours | Easy: the DO can store ciphertext only | Any JS client | Any WebSocket/HTTP client |
| Deno Deploy + KV | n/a | n/a | n/a | n/a | n/a | n/a | n/a (sunset April 2027) |
| Apple CloudKit + CKShare | Yes (local cache is yours, or Apple's sync frameworks) | Near realtime via silent push from database subscriptions | Share a record zone; participants need an iCloud account; shared records count against the owner's quota | iCloud account, no sign-in screen | `encryptedValues`; keys owner- and participant-only with Advanced Data Protection | Needs a native module (no maintained RN CloudKit sharing library found) | Stale plugins (cloud_kit 1.3.0, 2024-09) |
| Google Drive | Files you cache | No (poll, or webhooks to a server) | appDataFolder cannot be shared; shared files need `drive.file` plus a picker | Google OAuth | Encrypt yourself | REST | Yes (googleapis) |
| Dropbox | Files you cache | Longpoll (not verified) | App folder per user | OAuth with PKCE | Encrypt yourself | REST | REST |
| WebRTC data channel | Only while both online | Yes when connected | Pair through a signaling channel | Yours | DTLS transport plus your own | react-native-webrtc 155.0.2 | flutter_webrtc 1.7.0 |
| Local radio (Ditto mesh, Apple Multipeer, Android Nearby) | Yes | Only when near each other | Pairing | None | Transport | Ditto RN; native modules otherwise | Ditto Flutter |
| Holepunch (Hypercore/Autobase on Bare) | Yes | When a peer is online | Autobase multi-writer | Keypairs | Encrypted transport | react-native-bare-kit 0.17.1 | No |
| iroh (1.6.0, 2026-12-02) | n/a (networking library) | When both online | Node IDs/tickets | Keypairs | QUIC/TLS | No RN binding found (Swift/Kotlin SDKs listed) | Not verified |
| Nostr relays | Stored per relay policy | Yes (subscriptions) | Encrypted events between two keypairs (NIP-44) | Keypairs | Yes, NIP-44 (no forward secrecy) | nostr-tools 2.26.1 | nostr 2.0.0, ndk 0.10.1 |

### Part B: free-tier limits, rough cost, lock-in, risk

Cost is per month at 10 / 1,000 / 100,000 active couples, using the section 2 assumptions.

| Option | Free-tier limits (seen 2026-12-08) | Rough cost: 10 / 1,000 / 100,000 couples | Lock-in | Maturity and maintenance risk |
|---|---|---|---|---|
| Jazz classic + Jazz Cloud | **Starter $0:** 100 MAU, 10 GB storage, 0.2 GB sync egress, 2 GB blob egress. **Indie $4:** 10,000 MAU, 2 GB sync egress. **Pro from $19:** $1/GB sync egress, $0.02/GB storage. | $0 / about $20 to $25 / about $500+ (sync egress dominates) | Medium (CoValue format; sync server self-hostable) | High: maintenance-only, last classic 0.20.19 (2026-07-03) |
| Jazz 2 | MIT single server free. "Jazz Pro" free with sharding up to 4 GB RAM. Scale $200/mo includes 1,000 peak active sessions, then $50 per extra 1,000. No hosted cloud announced. | Hosting only: about $0 to $5 / $5 to $20 / $50 to $400+ | Medium | High: beta, new API, pivot announced 2026-11-07 and 2026-12-01 |
| InstantDB | Cloud closed to new signups | Self-host only | High | Very high for cloud (shutdown 2027-08-31) |
| Triplit | Cloud status not verified (site returned 503) | Self-host only | Medium | Very high: no release since 2025-07-31 |
| Evolu | `free.evoluhq.com` relay "for testing", test data may be deleted. Self-host relay: npm @evolu/relay 4.3.7 or Docker. | About $0 to $5 / $5 / $20 to $60 (VPS plus disk; typical market prices, not verified) | Low (MIT, SQLite, E2EE) | Medium: small team, frequent majors, very active (releases 2026-11-21) |
| LiveStore | No hosted service. You run sync-cf (Workers plus Durable Objects). | $0 / $0 to $5 / about $100 to $400 (Cloudflare) | Medium (event-sourced schema) | Medium-high: "BETA", 0.5.1 (2026-11-25), says it "doesn't scale for unbounded amounts of data" |
| TinyBase | Library free; server is your Node process or a Durable Object | $0 / $0 to $5 / about $150 to $400 (Cloudflare) | Low (small MIT library, JSON content) | Low-medium: 10.1.0 (2026-11-12), steady releases |
| Automerge | Library free; self-host a sync server (public test server policy not verified) | $0 to $5 / $5 to $20 / $100 to $300+ | Low (open format) | Medium: repo 3.0 alpha on a new protocol (Subduction), access control not shipped |
| Yjs + server | Library free; Hocuspocus self-host or y-partyserver on Cloudflare | $0 / $0 to $10 / $100 to $300 | Low | Low for Yjs core (v14 in beta); medium for y-sweet |
| Ditto | **Free:** 10 concurrent cloud device connections, 2 GB storage, 5 GB transfer, Ditto-hosted AWS only. Pro and Enterprise: "Contact Us". | $0 / contact sales / contact sales | High (proprietary) | Low-medium: active; pricing opaque |
| PowerSync | **Free:** 2 GB synced/month, 50 peak concurrent clients, 500 MB hosted, 2 instances; "deactivated after 1 week of inactivity" (the same page also says 2 weeks). **Pro from $49:** 30 GB synced, 1,000 concurrent, then $1/GB synced, $30 per 1,000 clients. | $0 / about $74 (with Supabase Pro) / about $1,000+ | Medium (Postgres is yours; self-hostable Open Edition) | Low: active |
| ElectricSQL | **PAYG:** usage under $5/month waived; $1 per 1M writes (+$2 per 1M with Postgres Sync); $0.10/GB-month | $0 / about $0 to $5 plus Postgres / about $400 plus Postgres | Medium | Medium: pivot to durable streams (electric.ax); you build the write path |
| Zero | Open source, self-host. Cloud Zero Hobby $30/month (onboarding). | About $10 to $30 / $30 / $300+ | Medium | Poor fit: no offline writes |
| Replicache | Free, open source | Your backend | Medium | High: maintenance mode |
| RxDB | Core free (Apache 2.0); RN SQLite storage and encryption are premium (Pro $99/month, billed annually) | Backend-dependent (+$1,188/year premium) | Medium | Low-medium |
| WatermelonDB | Free | Your backend | Medium | Medium-high: last release 2025-04-07 |
| Legend-State | Free | Your backend | Low-medium | Medium: v3 still beta (3.0.0-beta.48); stable is 2.1.15 (2024-08-30) |
| PouchDB / CouchDB | Free; self-host CouchDB | $0 to $5 / $5 to $10 / $100+ | Low (open replication protocol) | Medium-high: PouchDB 9.0.0 (2024-06-21); RN support community-only |
| Couchbase Lite + Capella | Capella free tier includes App Services; turns off after 72 h idle, deleted after 30 days (Couchbase pages disagree) | $0 with shutdowns / paid (not verified) / paid | High | Medium: RN package labeled Enterprise (licensing to check) |
| Realm | n/a | n/a | n/a | Do not use for sync |
| Turso + Sync | **Free:** 100 databases, 5 GB, 500M rows read/month, 10M rows written/month, 3 GB syncs/month. **Developer $4.99.** | $0 / about $5 / not estimated | Medium | Medium-high: Sync in public beta with no automatic conflict resolution (Expo guide, updated 2026-08-27); ownership change |
| TanStack DB | n/a | n/a | n/a | New (1.0 RC, 2026-12-02); client layer, not a backend |
| Firebase | **Spark:** Firestore 1 GiB stored, 50K reads/day, 20K writes/day, 20K deletes/day, 10 GiB/month egress; Auth 50K MAU (Identity Platform), no phone auth; FCM no-cost. Functions and Cloud Storage need Blaze. **Blaze:** keeps the same no-cost quotas; Functions no-cost to 2M invocations/month, then $0.40 per million. | $0 / about $3 to $10 / about $450 to $600+ (careful design; naive listeners can be 10x) | High (proprietary API and rules) | Low |
| Supabase | **Free:** 2 projects, 500 MB DB, 5 GB egress, 50K MAU, 1 GB files, 200 concurrent realtime, 2M realtime messages/month, 500K edge invocations, pause after 7 days inactive, no backups. **Pro from $25.** | $0 (pause risk) / $25 / about $500 to $1,500 (overage rates not verified) | Low-medium (Postgres) | Low |
| Appwrite Cloud | **Free:** 2 projects, 5 GB bandwidth, 2 GB storage, 500K reads and 250K writes/month, 75K MAU, 750K executions, 250 realtime connections, 2M realtime messages, 1,000 push messages/month, pause after 1 week inactive. **Pro from $25.** | $0 / $25+ / not estimated (overage not verified) | Medium (self-hostable) | Medium: several free-plan tightenings in 2026 |
| Convex | **Free:** 1M function calls/month, 0.5 GB DB, 1 GB egress, 1 GB files, 20 GB-hours actions. Then $2.20 per 1M calls, $0.22/GB DB. | $0 / about $10 / about $1,000+ | Medium-high | Low (active); offline is not its focus |
| PocketBase | Free; self-host a single binary | $0 to $5 / $5 / $20 to $100 | Low (SQLite) | Medium: pre-1.0 (v0.43.1) |
| Cloudflare Workers + DO + D1 | **Workers Free:** 100K requests/day, 10 ms CPU/invocation. **DO Free:** 100K requests/day, 13,000 GB-s/day, 5M SQLite rows read/day, 100K rows written/day, 5 GB stored total (SQLite-backed DOs only). **D1 Free:** 5M rows read/day, 100K written/day, 5 GB, 10 DBs. **Paid $5/month minimum;** DO Paid includes 1M requests, 400K GB-s, 50M rows written, 5 GB-month, then $0.15/M requests, $12.50/M GB-s, $1.00/M rows written, $0.20/GB-month. | $0 / $0 to $5 / about $150 to $350 | Low-medium (small code; DO API is Cloudflare-specific) | Low |
| Deno Deploy | 1M requests/month, KV 1 GiB; Pro $20 | n/a | n/a | Do not start: sunset April 2027 |
| CloudKit + CKShare | Private and shared data live in users' iCloud accounts ("counted towards the originating owner's iCloud account storage quota"). Public DB "up to 1PB". Needs the 99 USD/year program. | $0 / $0 / $0 server cost | Very high (Apple-only) | Low for Apple; Android excluded |
| Google Drive | appDataFolder: hidden, app-private, cannot be shared, `drive.appdata` is non-sensitive. `drive.file` non-sensitive. Full `drive` is restricted (security assessment). | $0 for storage; realtime still needs a server | Medium | Low (API); heavy UX |
| Dropbox | App folder or full access; PKCE for mobile | $0 | Medium | Low; few couples both have Dropbox |
| WebRTC | Signaling (free on Workers); Cloudflare TURN $0.05/GB, free with Realtime SFU | About $0 / $0 to $5 / $50+ | Low | Works only while both apps are open |
| Local radio | Free | $0 | Low to medium | Only when together |
| Holepunch | Free DHT; asynchronous use needs an always-on peer ("blind peering") | $0 to $5 | Low | Medium-high: Bare on mobile is young |
| iroh | Public relays free, "with rate limits", "No uptime guarantee". Hosted relay $19/month. | $0 / $19 / not estimated | Low | Medium; still needs both online or a store-and-forward node |
| Nostr | Public relays free with no guarantees; own relay on a VPS | $0 / $0 to $5 / $20 to $100 | Low | Medium: retention not guaranteed; metadata visible |

## 5. Notes by area

### 5.1 Local-first sync engines

- **Jazz.** Classic Jazz (0.x) matched this app well:
  - Groups with roles, invite links, and cryptographic permissions that worked end to end.
  - Jazz Cloud Starter was free for 100 MAU, which is 50 couples.

  But classic is now in maintenance ("security patches, blocking bug fixes and smaller missing features", blog dated 2026-04-18). Jazz 2 is a different product: a relational, server-authoritative database you self-host. Its homepage warns against following classic examples that use `co.map`, `CoValue` or `Group`. The 2026-12-01 post describes Jazz 2 as "the data layer you own", with free open-source and Pro tiers and a $200/month Scale license. **Revisit Jazz 2 once it leaves beta. Do not start on classic.**
- **InstantDB.** Cloud signups are closed. The stack is open source and self-hostable, but self-hosting a Postgres-backed sync server removes the "$0, nothing to run" appeal.
- **Triplit.** Acquired as a team, with no npm release since 2025-07-31. Avoid.
- **Evolu.** The closest thing to "data lives with the users" that also works cross-platform:
  - E2EE by default ("post-quantum resistant"). Relays store ciphertext and can be self-hosted.
  - Sharing uses a `SharedOwner` (write) or `SharedReadonlyOwner`, passed by link ("Alice creates a SharedOwner and shares a link with Bob").
  - The free relay is "for testing", "test data may be deleted", and Evolu provides "no hosting", so production needs your own relay.
  - Downsides: JS only, frequent major versions (@evolu/react-native went from 12 to 16 in the visible tags), and a small team.
- **LiveStore.** Event-sourced SQLite with an Expo adapter and a Cloudflare sync backend. A good conceptual fit for a "history of what they did" log, but labeled BETA (0.5.1).
- **TinyBase.** The best low-effort fit for Expo:
  - The Expo guide says TinyBase "works with Expo Go".
  - `MergeableStore` gives cell-level last-writer-wins with hybrid logical clock timestamps, "allows the MergeableStore to act as a CRDT".
  - There is a ready-made Cloudflare Durable Object server (`WsServerDurableObject`), with authorization hooks (`authorize`, `canWriteCell`, `canWriteValue`) since v10.1.
  - Limitation: the server sees plaintext data. You would need a custom synchronizer to add E2EE.
- **Automerge.** Very active in 2026: Keyhive (E2EE and access control), the Subduction sync protocol, and an automerge-repo 3.0 alpha. React Native is still awkward because of WASM on Hermes. Overkill for short records; best kept for rich collaborative text.
- **Yjs.** Mature. Server choices are Hocuspocus (4.10.0, 2026-12-07), Cloudflare's y-partyserver (2.2.0), or y-sweet (hosting moved to Modal with Jamsocket; last client 2025-09). Its document model is a poor match for relational lists plus per-user data.
- **Ditto.** Unique peer-to-peer mesh (devices sync directly, with Flutter and RN SDKs), but pricing beyond the free plan is unpublished. The free plan's 10 concurrent cloud connections are enough for testing only.
- **PowerSync.** Solid, with Flutter and RN SDKs, but you also run Postgres. The free tier deactivates after inactivity, and the page contradicts itself about whether that is 1 or 2 weeks.
- **ElectricSQL.** Now a read-path and "durable streams" product (electric.ax). You build the write path and offline writes yourself.
- **Zero.** Official docs: "Zero does not support offline writes". That rules it out for this app.
- **Replicache.** Maintenance mode.
- **RxDB.** The React Native SQLite storage is premium.
- **WatermelonDB.** You implement the whole sync backend; releases are slow.
- **Legend-State.** v3 sync is still beta.
- **PouchDB/CouchDB.** RN support is community-only.
- **Couchbase Lite.** The new RN package is labeled "Enterprise", and the Capella free tier shuts down when idle.
- **Realm.** Sync is gone.
- **Notable new entrants:**
  - Jazz 2.
  - Turso Sync: local SQLite with push/pull, RN bindings 0.8.4, public beta, "Automatic conflict resolution isn't available yet" per the Expo guide.
  - TanStack DB 1.0 RC: a client query and collection layer, not a backend.
  - Automerge Subduction.

### 5.2 BaaS free tiers

- **Firebase Spark.** The most capable free mobile backend, with offline built in, but there are traps:
  - A listener "disconnected for more than 30 minutes" is billed "as if you issued a new query". A naive "listen to all 2,000 ideas" design re-reads 2,000 documents every time the app comes back from the background. That uses up the 50K reads/day in about 3 couples.
  - Fix: query only by `updatedAt > lastSyncCursor`.
  - Cloud Functions (needed for server-triggered push) require Blaze. Blaze keeps the no-cost quotas, so the bill can stay at $0, but it needs a billing account and has no hard spending cap. Budget alerts only alert (not re-verified in this pass).
  - Cloud Storage also requires Blaze since 2026-02-03.
  - The 50K-MAU Auth quota is for Identity Platform. Pricing beyond that was not verified.
- **Supabase Free.** Generous, but "Projects pause after 1 week of inactivity". A two-person app that goes unused over a holiday pauses, and someone must unpause it from the dashboard. No built-in offline client; you pair it with PowerSync or similar.
- **Appwrite Cloud Free.** Also pauses after 1 week of inactivity. The 250K writes/month and 1,000 push messages/month are the binding limits. Several free-plan restrictions were added in 2026: realtime limits enforced from 2026-04-30, functions at most hourly from 2026-10-19, old deployments deleted from 2026-11-05.
- **Convex.** Generous free plan (1M calls/month) and reactive queries, but no documented offline-first story.
- **PocketBase.** A single SQLite binary with realtime and auth. You need a machine to host it, and it is pre-1.0.
- **Cloudflare.** Workers Free plus SQLite-backed Durable Objects is the best $0 realtime relay:
  - One DO per couple holds the couple's log and WebSockets.
  - The Hibernation API avoids duration charges between messages.
  - Incoming WebSocket messages bill at 20:1 against requests.
  - The free-plan limit most likely to be hit first is 100K SQLite rows written per day. Other limits: 100K requests/day, 5 GB stored.
  - D1 has similar free limits but no WebSockets, so use it only for global tables such as pairing codes.
- **Turso.** Generous free tier (100 databases, 10M rows written/month), but Sync is beta and ownership is changing.
- **Deno Deploy.** Sunsetting. Skip.

### 5.3 User-owned storage

- **CloudKit with CKShare.** The only mainstream option where a couple's shared data truly lives in a user's own cloud account:
  - Records in the owner's private database are shared by zone or hierarchy.
  - The participant sees them in their shared database.
  - Shared records "are counted towards the originating owner's iCloud account storage quota" and "are not visible to the application developer".
  - Developer cost is $0 for private and shared data at any scale, plus the 99 USD/year program.
  - `encryptedValues` encrypts fields on device. "When you enable Advanced Data Protection, the encryption keys are available exclusively to the record's owner and, if the user shares the record, that share's participants."
  - Accepting a share requires "an active iCloud account".

  Android access is impractical:
  - CloudKit JS still exists (version 2, "public and private databases" plus share APIs) and could run in a WebView with an Apple Account sign-in.
  - But the Android partner would need an Apple Account.
  - A developer forum thread reports encrypted fields are not accessible through CloudKit JS or Web Services (not an official statement).
  - No maintained React Native or Flutter plugin for CloudKit sharing was found: Flutter's cloud_kit 1.3.0 is from 2024-09 and icloud_storage 2.2.0 from 2023. You would write a Swift module.
  - Change notifications for the shared database arrive as database-subscription pushes. Whether these can show a visible alert, or only wake the app silently, was not verified.
- **Google Drive.** The appDataFolder is hidden and app-private, and "You can't share files or folders inside the application data folder". That makes it a good per-user encrypted backup target with the non-sensitive `drive.appdata` scope, but not a shared couple store.
  - A shared file needs `drive.file` (non-sensitive), and the partner must open it through a picker.
  - Full `drive` access is restricted and needs a security assessment.
  - Apps using sensitive or restricted scopes without verification are capped at 100 new users for the project's lifetime.
  - Drive has no realtime channel, so you still need a server for push.
- **Dropbox.** App-folder access with PKCE works for backups. It has the same "not a realtime shared store" problem, and fewer users have accounts.
- **OS backups also put data in the user's cloud.** Android Auto Backup stores up to 25 MB per app in the user's Google Drive. It does not count toward the user's quota and is end-to-end encrypted with the screen lock on Android 9+. iOS device backups include app data by default (standard iOS behavior; not re-verified in this pass).

### 5.4 Pure peer-to-peer

- **WebRTC** needs signaling (free on a Worker, or over Nostr) and TURN for some networks (Cloudflare TURN $0.05/GB). Both apps must be open at the same time.
- **Local radio** (Ditto mesh, Apple Multipeer, Android Nearby, which is documented as Android-centric) helps only when partners are together.
- **Holepunch** (Hypercore/Autobase on Bare, react-native-bare-kit 0.17.1) and **iroh** (1.6.0; free public relays "with rate limits", "No uptime guarantee") both solve connectivity, not availability.
- **Nostr relays** can act as a free encrypted mailbox:
  - NIP-44 v2 (ChaCha20 plus HMAC-SHA256, audited by Cure53 in December 2023) protects content.
  - The spec warns of "No forward secrecy", "IP address leak" and "Date leak".
  - Free public relays promise no retention, so they work only as a best-effort message bus, never the sole store.
- **Verdict for partners who are often apart:** iOS suspends background apps, so two phones are rarely online together. Asynchronous turns ("your turn to cut one") need a store-and-forward node plus push anyway. Use P2P only as an optional "same room" accelerator, not as the transport.

### 5.5 Identity and sign-in

- **Recommended identity:**
  - Generate a device keypair on first launch and store it in the Keychain or Keystore (for example with `expo-secure-store`).
  - Create a "couple" on the relay. Partner A shows a short pairing code or QR code (single use, 10-minute TTL, rate-limited). B scans or enters it, and the relay records both public keys.
  - The WebSocket authenticates with a signed challenge. No email, no password, no third-party login.
- **App Store Guideline 4.8 (current text).** Apps that use a third-party or social login "to set up or authenticate the user's primary account" must also offer an equivalent login service that:
  - limits data collection to name and email,
  - lets users keep their email private, and
  - does not track for advertising without consent.

  Sign in with Apple qualifies. The rule does not apply if "Your app exclusively uses your company's own account setup and sign-in systems". A pairing-code identity is your own system.
- **Guideline 5.1.1(v).** "If your app doesn't include significant account-based features, let people use it without a login". If you support account creation, "you must also offer account deletion within the app". Add an "unpair and delete our data" action.
- **Free auth if you want it later.** Firebase Auth or Supabase Auth (50K MAU free each), Appwrite (75K MAU). Or verify Apple and Google ID tokens yourself in a Worker against their public keys ($0).
- **Passkeys** need a relying-party server, a domain with associated domains (paid Apple program), and Android asset links. Good for recovery later, not for v1. `react-native-passkey` 3.7.1 and Flutter `passkeys` 2.24.2 are current.
- **Recovery and backup, ranked for a couple:**
  1. **The partner's phone is the backup.** A reinstalled phone re-pairs from the partner's phone and resyncs the whole dataset. This is unique to a two-person app and costs nothing.
  2. **The relay copy** (ciphertext if you use E2EE).
  3. **OS backups.** iOS device and iCloud backups include the SQLite file. Android Auto Backup covers up to 25 MB, end-to-end encrypted with the screen lock.
  4. **"Export" to a file** via the share sheet (JSON, optionally encrypted).
  5. **A recovery phrase** (BIP39-style, as Evolu does), needed only if you use E2EE and want recovery when both phones are lost.
  6. **An optional encrypted snapshot** in the user's iCloud Drive or Google Drive appDataFolder.

### 5.6 Push notifications to the partner

- **APNs** is included with the 99 USD program. **FCM** is listed as no-cost on every plan.
- **The Expo push service** is free ("There is no cost associated with sending notifications"). It is limited to 600 notifications per second per project. Expo Go does not support push from SDK 53 on, so you need a development build.
- **A server-side trigger is required** for "your partner did X while your app was closed". Cheapest options:
  1. **No server (two-person v1).** The acting device calls `https://exp.host/--/api/v2/push/send` with the partner's Expo push token. Expo documents sending "straight from your app" and says access tokens are optional. The risk: a leaked token lets anyone push to that device. Enable "enhanced push security" once a server sends instead.
  2. **The Durable Object that receives the change** sends the push after a short debounce, only if the partner has no live WebSocket. This costs $0 on Workers Free.
  3. **Firebase Cloud Functions** triggered on Firestore writes. Needs Blaze, but has 2M invocations/month at no cost.
- **Keep payloads generic** ("Your partner added an idea") if you use E2EE.
- **PWA alternative.** iOS Home Screen web apps support Web Push, and Declarative Web Push since iOS 18.4. Send from a Worker with VAPID.

### 5.7 End-to-end encryption

- **It matters here.** Couples' idea lists can be intimate (dates, gifts, sex, finances). "We cannot read your list" is a real feature. A relay that stores only ciphertext also means you hold no readable user content: smaller breach impact, simpler privacy answers. You still hold metadata such as public keys, timestamps and IPs, and you should still get legal advice.
- **What it costs you:**
  - No server-side queries or merges. The relay becomes an append-only encrypted log, and clients merge.
  - Generic push text.
  - Harder support and debugging.
  - Key-loss risk (both phones lost and no recovery phrase means data loss).
- **Ways to get it:**
  - Evolu (built in).
  - Classic Jazz (built in, but legacy).
  - CloudKit `encryptedValues` (Apple-only, keys owner- and participant-only with Advanced Data Protection).
  - A custom scheme: a 32-byte couple key exchanged at pairing via X25519 with a short code to compare, or carried in the QR. Each operation is sealed with XChaCha20-Poly1305 (`@noble/ciphers` 2.5.0 on npm or libsodium).
  - Nostr NIP-44 is fine for messages but lacks forward secrecy.
- **Recommendation:** design the relay as "opaque op log per couple" from day 1, even if v1 ships plaintext. Turning on encryption is then a client-only change.

### 5.8 Conflict handling for this data model

| Data | Writers | Strategy | Why |
|---|---|---|---|
| Idea fields (title, notes, archived) | Both | Per-field last-writer-wins with a hybrid logical clock (TinyBase MergeableStore does exactly this; Firestore is document-level last write wins unless you split fields) | Concurrent edits to the same field are rare; losing one is acceptable |
| Deletion | Both | Tombstone plus last-writer-wins; never hard-delete before both devices acknowledge | Prevents "zombie" resurrection |
| Tags on an idea | Both | Add-wins set: a map of `tag -> {present, hlc}`, or tag rows keyed `ideaId:tag` | Both adding different tags keeps both |
| Per-partner ratings and rankings | One owner each | Row key `ideaId:userId`; only that user writes it | Single writer, so conflict-free by construction |
| Shared list order | Both | Fractional index keys (`a0`, `a0V`, ...) stored as a field, last-writer-wins per item, ties broken by id | Avoids array CRDTs; concurrent moves converge to some valid order |
| Decision sessions | Alternating | Append-only event log: `start{options}`, `cut{option}`, `pick{option}`, `cancel`. State is a pure fold over events in causal or HLC order. An event is valid only if the state machine accepts it from its author at that step. | Each step has exactly one legitimate actor, so true conflicts are rare and resolvable deterministically |
| Two sessions started at once | Both | Allow both as separate sessions, or keep the earliest by HLC and mark the other "superseded" | Deterministic on both devices |
| Turn counter | Both | Do not store a counter. Derive "whose turn" from the event log (for example, from the initiator of the last completed session). If a counter is needed, use per-user grow-only counters. | A last-writer-wins counter loses increments |
| History | Both | Grow-only set of events keyed by a random id | Merges by union |

- **Full CRDT sequences** (Automerge or Yjs text) are only worth it if you add long shared notes edited simultaneously.
- **For live sessions on two phones,** a server-authoritative Durable Object can also serialize events in real time. The same event log then works offline and asynchronously, and the DO is just the fastest path.

### 5.9 Distribution cost to reach two phones

| Path | Cost | Limits and notes (verified 2026-12-08) |
|---|---|---|
| iPhone, free Apple Account (Xcode, `npx expo run:ios --device`) | $0 plus a Mac | Up to 3 registered devices, 3 apps per device, 10 App IDs; profiles "expire 7 days after issuance". Expo: "the only way to install a development build on an iPhone without a paid Apple Developer account". Apple lists capabilities per membership type (the marks did not extract in my fetch). Push, iCloud/CloudKit and Sign in with Apple have long required the paid program; not re-verified here. |
| Apple Developer Program | 99 USD/year (fee waiver only for nonprofits, accredited education, government) | Required for App Store, TestFlight (internal: up to 100 App Store Connect users; external: up to 10,000, first build reviewed; builds expire after 90 days), ad hoc, and Certificates, Identifiers and Profiles. Includes CloudKit "up to 1PB" public storage per app. |
| EU alternative distribution | Not a way around the fee | Marketplace distribution requires Apple Developer Program membership and notarized apps; the marketplace entitlement has financial criteria; 5% Core Technology Commission on paid digital sales |
| Android sideload APK | $0 | Developer verification enforced from 2026-09-30 in Brazil, Indonesia, Singapore and Thailand (participating stores, certified devices), globally in 2027. Free "limited distribution" accounts can "share apps with up to 50 devices without a government-issued ID or registration fee" (Google's March 2026 blog said 20). An "advanced flow" lets power users install unverified apps. |
| Google Play | 25 USD one-time | Personal accounts created after 2023-11-13 need "a minimum of 12 testers who have been opted in continuously for at least 14 days" before production. Internal testing for two people is the practical route (exemption not re-verified). |
| Expo (EAS) Free plan | $0 | 15 Android and 15 iOS builds (limits "reset monthly"), low priority (90+ minute waits at peak), 45-minute timeout; Expo Update 1,000 MAU; Submit included. iOS device builds through EAS need the paid Apple program. |
| PWA | $0 (workers.dev or pages.dev hosting) | iOS Home Screen web apps get Web Push (Declarative Web Push from iOS 18.4). WebKit storage: an origin can use up to 60% of disk in a browser app, eviction is least-recently-used under pressure, and `persist()` is granted by heuristics "like whether the website is opened as a Home Screen Web App". Home Screen apps have "their own counter of days of use" for the 7-day script-storage deletion rule (WebKit, 2020). No Bluetooth or Multipeer; manual "Add to Home Screen"; push only after install. |

**Bottom line:** two Android phones cost $0. Any iPhone means 99 USD a year, or a PWA, or reinstalling every 7 days with no push. For an iPhone couple, the realistic minimum is 99 USD a year.

## 6. Recommended architectures

### A. Recommended: Expo + local SQLite + one Cloudflare Durable Object per couple (optionally E2EE)

- **Client:** Expo (React Native) with a development build.
- **Local store:** TinyBase `MergeableStore` persisted to `expo-sqlite`, with tables `ideas`, `idea_tags`, `ratings`, `ranks`, `sessions`, `events`.
- **Sync:**
  - **Fastest path:** TinyBase `WsSynchronizer` to `WsServerDurableObject`, using the v10.1 `authorize` and `canWriteCell` hooks so only the couple's two device keys can join the path, and only the owner can write their own rating rows.
  - **Privacy path:** a 200 to 400 line custom DO that stores an encrypted op log (`seq, deviceId, hlc, ciphertext`) and serves "ops since seq N". Clients merge with the section 5.8 rules.
- **Push:** the DO sends via Expo push when the partner has no open socket. For v1, the client can send directly.
- **Identity:** device keys plus pairing code (section 5.5).
- **Backup:** partner device, OS backups, export file; plus a recovery phrase if E2EE.
- **Why:**
  - $0 on Workers Free for the two of you and well beyond.
  - Linear, small costs later.
  - The couple boundary maps one-to-one to a DO.
  - Data is portable (SQLite on device; the DO is replaceable).
  - With E2EE, the server is a disposable mailbox and devices are the source of truth, which is as close to "data lives with the users" as cross-platform allows.
- **Costs to accept:** you own a small server codebase. TinyBase plaintext sync and E2EE are mutually exclusive unless you write the custom synchronizer.
- **Flutter variant:** Drift (SQLite) plus the same custom op-log DO over WebSocket. No off-the-shelf library is needed on the server side.

### B. Fastest managed path: Firebase (Spark, then Blaze with a $0 bill)

- **Setup:** Firestore with offline persistence (on by default on mobile), anonymous Auth upgraded later to Apple/Google, FCM.
- **Data model:**
  - One `couples/{id}` document with two member UIDs.
  - Subcollections `ideas`, `ratings` (doc id `ideaId_uid`), `sessions`, `events`.
  - Security rules on membership.
  - Every query filtered by `updatedAt > cursor` so the 30-minute listener re-read rule stays cheap.
- **Push:** client-sent Expo/FCM for v1, or Cloud Functions on Blaze (2M invocations/month no-cost).
- **Why:** least code, first-class Flutter and RN SDKs, built-in offline queueing. Good if Flutter is chosen.
- **Costs:** data sits in your Google project (not user-owned), lock-in is high, and E2EE is client-side only. Spark's first limits are 50K reads/day and 1 GiB.

### C. Apple-only, zero server: CloudKit + CKShare

- **Setup:** native Swift module (or SwiftUI app) using CloudKit with a custom zone shared via `CKShare`. Local cache in SQLite or SwiftData. Database subscriptions for change pushes. `encryptedValues` for sensitive fields.
- **Why:** the shared data lives in the owner's iCloud quota; the developer pays $0 at any scale beyond the 99 USD program fee; no server; E2EE with Advanced Data Protection; no sign-in screen.
- **Costs:**
  - Both partners must be on Apple devices with iCloud.
  - No maintained RN or Flutter bridge for sharing.
  - CloudKit's change pushes for shared data may be silent only, so visible "your turn" alerts may still need a small push relay (not verified).
  - Hardest to port to Android later.
- **Choose only if** you are sure both users are on iPhone.

**Honorable mention: Evolu** with a self-hosted relay. It has the best built-in E2EE and "owner" model, but you must host a Node/Docker relay (no $0 production relay), it is JS-only, and its APIs change often. Re-evaluate if architecture A's custom E2EE feels like too much work.

## 7. "$0 for the two of us, cheap if it grows" path

1. **Now, the two of you ($0 if both Android; 99 USD/year if an iPhone is involved):**
   - Expo app, TinyBase plus expo-sqlite, one Worker plus one DO per couple on Workers Free (a `workers.dev` subdomain needs no domain).
   - Pairing code identity, client-sent Expo push, export button.
   - Distribute by APK, Play internal testing, or TestFlight internal testing.
   - Build locally (`npx expo run:*`) or use the 15 + 15 free EAS builds a month.
2. **Hardening before strangers use it ($0):**
   - Move push sending into the DO and enable Expo enhanced push security.
   - Rate-limit pairing codes.
   - Add "unpair and delete" (Guideline 5.1.1(v)).
   - Decide on E2EE. If yes, switch to the opaque op-log DO and add a recovery phrase.
3. **Growth ($5/month at Workers Paid, then usage):** upgrade when the first free limit binds. Roughly $150 to $350 a month at 100,000 fully active couples, dominated by SQLite rows written. Batching ops into fewer rows, or compacting the log, cuts that further.

**Limits that bind first, in order, for architecture A on Workers Free:**

- **DO SQLite rows written: 100,000/day.** At about 40 writes per couple per day and 2 to 4 rows per write (row plus index), this binds at roughly 600 to 1,250 fully active couples. It may be later with batching.
- **Requests: 100,000/day** each for Workers and DO. At about 10 to 20 per couple per day, this binds at about 5,000 to 10,000 couples.
- **DO duration: 13,000 GB-s/day.** Only a risk if you forget the Hibernation API: a non-hibernating socket costs 450 GB-s per connected hour, so about 29 socket-hours a day.
- **DO SQLite storage: 5 GB total.** About 1,700 couples at 3 MB each.
- **Worker CPU: 10 ms per invocation.** Keep crypto on clients.
- **Outside Cloudflare:**
  - Apple: 99 USD/year from day 1 for any iPhone beyond 7-day sideloads.
  - Expo: 15 iOS builds a month on the free plan.
  - Expo Update: 1,000 MAU on the free plan.
  - Expo push: 600 per second.

**Same exercise for the alternatives:**

| Option | First limit hit |
|---|---|
| Firebase Spark | 50K reads/day (about 3 couples with naive listeners, about 450 with cursor queries), then 1 GiB storage (about 300 couples), 20K writes/day (about 500 couples), and no Cloud Functions without Blaze |
| Supabase Free | The 7-day inactivity pause (affects even 1 couple), then 500 MB DB (about 150 couples) and 200 concurrent realtime connections |
| PowerSync Free | Inactivity deactivation, then 50 peak concurrent clients (about 25 couples online at once) |
| Jazz classic Starter | 0.2 GB sync egress a month, then 100 MAU (50 couples) |
| Appwrite Free | 1-week pause, then 250K writes/month (about 200 couples), then 1,000 push messages a month |
| Convex Free | 1M function calls/month (about 200 couples) |
| Ditto Free | 10 concurrent cloud connections |
| CloudKit | No developer-side limit; the owner's iCloud storage quota (5 GB on Apple's free iCloud tier; not re-verified) is the practical cap, far above 5 MB |

## 8. Biggest risks

1. **Vendor churn.** Six relevant products changed hands, pivoted or announced shutdowns between 2025-09 and 2026-12 (Instant, Triplit, Turso, Deno Deploy, Jazz, Realm Sync). Mitigation: a small protocol you own, SQLite on device, an exportable event log.
2. **Free-tier policy drift.** Firebase moved Storage to Blaze-only (2026-02-03). Appwrite added several Free restrictions in 2026. Supabase, Appwrite and PowerSync pause idle free projects. Cloudflare started billing DO SQLite storage (2026-01-07).
3. **iOS cost and background limits.** The 99 USD a year is unavoidable for a native iPhone app. Background execution limits make P2P or long-lived sockets unreliable, so push is essential.
4. **Data loss.** If both phones are lost without backup or a recovery phrase (especially with E2EE), data is gone. Relying on the partner's phone covers single-device loss only.
5. **Abuse of unauthenticated endpoints.** Pairing-code brute force; client-side Expo push tokens. Rate-limit, use short TTLs, and move push to the server early.
6. **Cost traps.** Firestore's 30-minute listener re-read rule; DO WebSockets without hibernation; per-row SQLite writes.
7. **Store policy.** Guideline 4.8 applies if you add Google sign-in without Sign in with Apple. 5.1.1(v) requires in-app account deletion once accounts exist. Android developer verification goes global in 2027.
8. **Flutter narrows choices.** Most local-first engines are JS-only. Choosing Flutter means Firebase, PowerSync or hand-built sync.

## 9. Recommendation in one paragraph

Pick Expo. Build architecture A with TinyBase and a Durable Object per couple, and model data as last-writer-wins fields plus a single-writer ratings table plus an append-only event log for sessions and history. Ship pairing-code identity and client-sent Expo push to the two of you. Spend the 99 USD only if one of you has an iPhone and a PWA is not acceptable. Move push and an encrypted op log to the DO before inviting other couples. Keep CloudKit as an Apple-only alternative and Firebase as the fallback if Flutter wins.

## 10. Not verified or open questions

- The web-search budget ran out mid-research. Questions that would have needed further searching were answered from official pages where possible, and otherwise are listed here.
- The GitHub API was blocked in this session. Repository activity is inferred from npm and pub.dev publish dates.
- Triplit Cloud's status (triplit.dev returned HTTP 503).
- Whether classic Jazz Cloud still accepts new signups (jazz.tools/cloud returned 404; the classic pricing page still lists tiers).
- Firestore per-operation Blaze rates. The Google Cloud pricing page did not render. Estimates use approximately $0.06 per 100K reads, $0.18 per 100K writes and $0.18/GiB-month from earlier knowledge.
- Firebase Auth pricing beyond 50K MAU, and whether legacy (non-Identity Platform) projects differ.
- Supabase and Appwrite overage rates. Cloudflare Workers Paid per-request overage (the DO rates were verified).
- Ditto Pro pricing (unpublished) and Ditto P2P licensing terms.
- The exact per-capability matrix for free Apple Accounts (Apple's table marks did not extract). Push, CloudKit and Sign in with Apple requiring the paid program is long-standing behavior, not re-checked.
- Whether CloudKit shared-database subscriptions can show visible alerts, or only silent pushes.
- CloudKit JS access to encrypted fields (only a forum report).
- Apple's free iCloud tier size (5 GB).
- Whether Play internal testing is exempt from the 12-tester rule.
- The Android limited-distribution device cap: the current page says 50, an earlier Google blog said 20.
- Convex offline behavior. ElectricSQL React Native support. Automerge's public sync server policy. Holepunch and iroh mobile bindings beyond package versions.
- Zero 1.0 timing (an InfoQ headline from 2026-06 suggests a 1.0 release; not opened).
- All VPS prices are typical market rates, not checked.

## 11. Sources

All accessed 2026-12-08.

Sync engines and status:
- https://www.instantdb.com/pricing
- https://instantdb.com/essays/instant_team_joins_openai
- https://supabase.com/blog/triplit-joins-supabase
- https://supabase.com/blog/supabase-is-acquiring-turso
- https://jazz.tools/
- https://jazz.tools/blog
- https://jazz.tools/blog/the-data-layer-you-own
- https://jazz.tools/blog/what-we-learned-from-classic-jazz
- https://classic.jazz.tools/pricing
- https://classic.jazz.tools/docs/permissions-and-sharing/sharing
- https://www.evolu.dev/
- https://www.evolu.dev/docs
- https://www.evolu.dev/docs/relay
- https://evolu.vercel.app/docs/api-reference/common/local-first/interfaces/Owner
- https://livestore.dev/
- https://tinybase.org/guides/synchronization/
- https://tinybase.org/guides/synchronization/using-a-synchronizer/
- https://tinybase.org/guides/synchronization/using-a-mergeablestore/
- https://automerge.org/docs/hello/
- https://automerge.org/blog/
- https://jamsocket.xyz/blog
- https://thenewstack.io/jamsockets-session-lived-infra-gets-a-new-home-with-modal/
- https://docs.jamsocket.com/y-sweet/advanced/migrating-to-jamsocket
- https://www.ditto.com/pricing
- https://docs.ditto.live/
- https://www.powersync.com/pricing
- https://electric.ax/pricing
- https://zero.rocicorp.dev/
- https://zero.rocicorp.dev/docs/offline
- https://zero.rocicorp.dev/docs/react-native
- https://replicache.dev/
- https://rxdb.info/premium/
- https://legendapp.com/open-source/state/v3/sync/persist-sync/
- https://www.mongodb.com/docs/atlas/device-sdks/deprecation
- https://www.mongodb.com/docs/device-sync-deprecation/
- https://docs.couchbase.com/cloud/get-started/configuring-app-services.html
- https://www.couchbase.com/pricing/
- https://docs.expo.dev/guides/local-first/ (last updated 2026-08-27)
- https://docs.turso.tech/features/embedded-replicas/introduction
- https://turso.tech/pricing

BaaS and platforms:
- https://firebase.google.com/pricing
- https://firebase.google.com/docs/firestore/pricing
- https://firebase.google.com/docs/firestore/manage-data/enable-offline
- https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024
- https://firebase.google.com/docs/functions
- https://cloud.google.com/functions/pricing
- https://supabase.com/pricing
- https://appwrite.io/pricing.md
- https://appwrite.io/changelog/entry/2026-03-19
- https://www.convex.dev/pricing
- https://docs.convex.dev/client/react-native
- https://pocketbase.io/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/realtime/turn/
- https://deno.com/deploy/pricing
- https://deno.com/blog/cloudflare
- https://docs.deno.com/deploy/migration_guide/

User-owned storage:
- https://developer.apple.com/icloud/cloudkit/
- https://developer.apple.com/documentation/cloudkit/shared-records
- https://developer.apple.com/documentation/cloudkit/ckdatabase/scope/shared
- https://developer.apple.com/documentation/cloudkit/ckrecord/encryptedvalues
- https://developer.apple.com/documentation/cloudkitjs
- https://developer.apple.com/forums/thread/839408
- https://developers.google.com/workspace/drive/api/guides/appdata
- https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- https://support.google.com/cloud/answer/7454865
- https://docs.dropboxapi.com/dropbox-api/docs/oauth
- https://developer.android.com/identity/data/autobackup

Peer-to-peer:
- https://www.iroh.computer/
- https://docs.pears.com/
- https://github.com/nostr-protocol/nips/blob/master/44.md
- https://developers.google.com/nearby/connections/overview

Identity, push, distribution:
- https://developer.apple.com/app-store/review/guidelines/
- https://developer.apple.com/support/compare-memberships/
- https://developer.apple.com/programs/whats-included/
- https://developer.apple.com/help/account/reference/supported-capabilities-ios
- https://developer.apple.com/testflight/
- https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview
- https://developer.apple.com/support/alternative-app-marketplace-in-the-eu/
- https://support.google.com/googleplay/android-developer/answer/6112435
- https://support.google.com/googleplay/android-developer/answer/14151465
- https://developer.android.com/developer-verification
- https://android-developers.googleblog.com/2026/03/android-developer-verification-rolling-out-to-all-developers.html
- https://expo.dev/pricing
- https://docs.expo.dev/billing/plans/
- https://docs.expo.dev/push-notifications/faq/
- https://docs.expo.dev/push-notifications/sending-notifications/
- https://docs.expo.dev/develop/development-builds/introduction/
- https://webkit.org/blog/14403/updates-to-storage-policy/
- https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/
- https://webkit.org/?p=16535 (Meet Declarative Web Push)
- https://developer.apple.com/videos/play/wwdc2025/235

Package versions and dates:
- npm registry, https://registry.npmjs.org/PACKAGE, for: @evolu/common, @evolu/react-native, @evolu/relay, @livestore/livestore, @livestore/adapter-expo, @livestore/sync-cf, tinybase, @automerge/automerge, @automerge/automerge-repo, yjs, @hocuspocus/server, y-partyserver, @y-sweet/client, @triplit/client, @instantdb/react-native, jazz-tools, jazz-rn, @powersync/react-native, @electric-sql/client, @rocicorp/zero, replicache, rxdb, @nozbe/watermelondb, @legendapp/state, pouchdb, @couchbase/couchbase-lite-react-native, cbl-reactnative, realm, @tursodatabase/sync-react-native, @tanstack/db, convex, react-native-appwrite, @supabase/supabase-js, firebase, @react-native-firebase/app, expo-notifications, expo-sqlite, react-native-webrtc, react-native-bare-kit, @number0/iroh, nostr-tools, @noble/ciphers, react-native-passkey, y-expo-sqlite.
- pub.dev, https://pub.dev/api/packages/PACKAGE, for: powersync, ditto_live, cbl, cbl_flutter, supabase_flutter, cloud_firestore, firebase_auth, appwrite, pocketbase, convex_flutter, automerge, y_crdt, drift, realm, electricsql, rxdb, nostr, ndk, flutter_webrtc, cloud_kit, icloud_storage, googleapis, passkeys, sign_in_with_apple.
