# 05: Relay free-plan cost probe

Date: 2026-12-09. Task 0 of the relay issue. Question: is the planned write pattern of the relay (one SQLite Durable Object per couple, on the Cloudflare free plan) safe against one attacker who owns a few paired spaces and can send unauthenticated requests? The stop rule from the relay design: if the worst case reaches one tenth of any free allowance, the issue stops and escalates.

Verdict: the worst case is over one tenth of three allowances, and over the whole allowance for two of them. Stop and escalate (section 6).

## 1. Free-plan figures

All fetched on 2026-12-09 from the public pages named here (raw HTML saved and read as text, in addition to a summarising fetch; the two agreed). Daily limits reset at 00:00 UTC.

| Figure | Free plan | Source |
|---|---|---|
| Durable Object requests | 100,000 per day. Counts HTTP requests, RPC sessions, WebSocket messages and alarm invocations | https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| Durable Object duration | 13,000 GB-s per day (billed in wall-clock time while an object is active and not hibernation-eligible) | same |
| SQLite rows read | 5 million per day | same |
| SQLite rows written | 100,000 per day. Deletes count as rows written. Each `setAlarm()` is one row written. Rows read and written match D1 pricing | same |
| SQLite stored data | 5 GB total | same |
| WebSocket billing | One request to create the connection. Incoming messages are charged at 20:1 for billing (100 messages = 5 requests). No charge for outgoing messages or incoming protocol pings | same |
| Auto-response (`setWebSocketAutoResponse`) | "will not incur additional wall-clock time, and so they will not be charged". The page does not say whether the auto-response counts as a request | same |
| RPC | Each RPC method call on a stub is one billed request | same |
| On exceeding a free limit | "further operations of that type will fail with an error" | same |
| Worker requests | 100,000 per day. Worker over the limit returns Error 1027 (fail closed) or bypasses the Worker (fail open) | https://developers.cloudflare.com/workers/platform/limits/ and https://developers.cloudflare.com/workers/platform/pricing/ |
| Worker CPU | 10 ms of CPU per invocation | same |
| What counts as a Worker request | "Only requests that hit a Worker will count against your limits and your bill." Durable Object requests are a separate allowance | https://developers.cloudflare.com/workers/platform/pricing/ |
| Durable Object storage per object | The limits table says 10 GB for both plans; the FAQ says 1 GB on Free. Not relevant here, `SPACE_QUOTA` is 25 MiB | https://developers.cloudflare.com/durable-objects/platform/limits/ |
| Soft request rate per object | 1,000 per second | same |

For the paid-plan comparison in section 6 (same pages): Durable Objects paid includes 1 million requests per month, 50 million rows written per month and 25 billion rows read per month; Workers Standard includes 10 million requests per month at a $5.00 subscription.

## 2. Method

Throwaway measuring test, deleted before commit. A stub `Space` Durable Object with the planned tables (`space`, `devices`, `ops`, `invite`, `joins`, `push`, `counters`, `tombstone`) ran in the Workers vitest pool (`@cloudflare/vitest-plugin`, a separate throwaway config and wrangler file). Every statement ran as a `ctx.storage.sql.exec` cursor, was drained with `toArray()`, and then `cursor.rowsWritten` and `cursor.rowsRead` were summed. The put ran inside `transactionSync`.

Put variants, each for 1 put and for 5000 puts of a 1 KiB envelope:

- A: the plan as briefed. Insert the `ops` row (integer primary key, no secondary index), `UPDATE counters` for the day op count, `UPDATE counters` for the byte count.
- B: A plus a unique index on `ops (device, counter)` (what a `counter == last + 1` check would use if it reads `MAX(counter)`).
- C: B plus `UPDATE devices SET last_counter` (the alternative way to keep the counter check cheap).

The unauthenticated GET went through the real router shape: a Worker `fetch` routing to `getByName(couple_id)`, with a lazy schema (the object checks `sqlite_master` and creates nothing) and, for comparison, an eager schema created in the constructor. The idle ping used a hibernation WebSocket with `setWebSocketAutoResponse('ping', 'pong')`, 20 pings and a handler call counter. Durable Object request counts are not observable in the local pool; they are derived from the billing rules in section 1.

## 3. Measured numbers

| Operation | Rows written | Rows read | Durable Object requests (from billing rules) |
|---|---|---|---|
| put, variant A (3 statements) | 3 (3 on the first put, 15,000 over 5000 puts) | the quota and counter reads: counters 2 rows, plus `MAX(counter)` which scans the whole log without an index, 5005 rows at the 5000th put | 1/20 of a request per WebSocket message |
| put, variant B (unique index) | 4 (20,000 over 5000 puts) | 6 per put, flat | 1/20 |
| put, variant C (index plus devices row) | 5 (25,000 over 5000 puts) | 6 per put, flat | 1/20 |
| idle ping, auto-response | 0 (20 pings: 20 pongs, handler called 0 times) | 0 | 0 for the pong itself; page is silent on whether the auto-response counts, if it does the 20:1 ratio applies |
| hint accepted, one `push` row (interval and budget columns) | 1 | 0 | 1/20 |
| hint accepted, two counter rows | 2 | 0 | 1/20 |
| `GET /spaces/{c}/tombstone`, unknown couple, lazy schema | 0 | 1 (`sqlite_master`) | 1, plus 1 Worker request |
| same, eager schema in the constructor | 22 to 25 (every table, index and counter seed row) | 0 | 1, plus 1 Worker request |
| full replay of a 5000-op log in batches of 200 | 0 | 5001 (one row read per op) | 1 per batch message |
| schema creation on first use | 24 (25 with the unique index) | 0 | once per object |

Findings that change the design:

- Index rows count as rows written: the unique index moves a put from 3 to 4.
- Without an index or a `devices.last_counter` row, the counter check is a scan whose cost grows with the log. Over 5000 puts that sums to about 12.5 million rows read for one space (5000 x 5001 / 2, computed from the measured 5005 at the end, not summed in the test).
- An unknown couple costs nothing to store if the schema is lazy (0 rows written). An eager constructor schema would write about 22 to 25 rows for every random couple id an attacker probes.

## 4. Worst case

Attacker: four paired spaces (two keypairs each, free to make), each at `OPS_PER_DAY` = 5000, so 20,000 puts a day, plus 10 unauthenticated GETs per second to random couple ids for 86,400 s, so 864,000 GETs a day. One tenth of an allowance is the stop threshold.

| Allowance (free, per day) | One tenth | Worst case | Share of allowance | Reaches a tenth? |
|---|---|---|---|---|
| Worker requests, 100,000 | 10,000 | 864,000 GETs plus 20,000 puts worth of connects and messages | about 864% | Yes, far over the whole allowance |
| Durable Object requests, 100,000 | 10,000 | 864,000 (each GET reaches an object) plus 1,000 billed for 20,000 puts at 20:1 | about 865% | Yes, far over |
| Rows written, 100,000 | 10,000 | A: 60,000. B: 80,000. C: 100,000 | 60%, 80%, 100% | Yes. One space alone writes 15,000 to 25,000 |
| Rows read, 5,000,000 | 500,000 | GETs: 864,000 (1 each). Puts with an index: 20,000 x 6 = 120,000. Puts without one: about 50 million for four spaces. Total with an index: about 984,000 | about 20% (about 1000% without an index) | Yes |
| Rows read, one reconnect loop | 500,000 | A full replay of a 5000-op log reads 5001 rows; 100 replays reach 10%, 1000 replays reach 100%. The attacker chooses the rate | up to 100% | Yes, unbounded by the current limits |
| Stored data, 5 GB | 500 MB | 4 spaces at `SPACE_QUOTA` = 100 MiB (2%). More spaces at 10 creates per hour per IP (240 a day) are bounded in practice by rows written, about 25,000 maximum-size puts or about 500 MB a day | 2% to about 10% | Borderline, only after rows written is already exhausted |
| Duration, 13,000 GB-s | 1,300 GB-s | Not measurable locally. A cold object per GET at a guessed 5 ms of wall-clock at 128 MB is about 540 GB-s (4%); at 20 ms it is about 2,160 GB-s (17%) | 4% to 17%, a guess | Unknown, needs a real deployment to measure |
| Idle ping | n/a | 0 rows, 0 handler calls, no wall-clock | 0% | No |

Hints are not in the briefed attack. With one accepted hint costing 1 or 2 rows and `HINT_MIN_INTERVAL` of 5 s, a hint that writes on every accepted call could write 17,280 rows a day per space (69,120 for four spaces), over a tenth. If the budget check (`PUSH_BUDGET` 30 per 24 h) runs first and rejects with a read only, the writes stop at 30 per space per day (about 120 to 240 rows for four spaces), under a tenth. The check order matters and task 5 must keep it.

## 5. What this means

A tenth of the free daily request allowance is 10,000 requests, and 10 GETs per second reaches it in 1000 seconds. This is true of any Worker on the free plan and does not depend on the relay design: every unauthenticated request counts as a Worker request and, when it reaches an object, as a Durable Object request. Once the allowance is spent, Cloudflare fails further operations, including those of every real couple, until 00:00 UTC. The same holds for rows written: one attacker with free, self-made paired spaces can use the whole 100,000 rows a day in about 33,000 puts, and with four spaces at the current `OPS_PER_DAY` already reaches 60% to 100%. For scale, at 4 rows per put the free rows-written allowance serves about 250 real couples at 100 puts a day each, before any pairing, push or alarm writes.

## 6. Recommendation

Stop and escalate to the owner. Lowering `OPS_PER_DAY` or the per-IP limits cannot fix the request ceiling, because the requests that exhaust it never reach relay code that could limit them.

1. Move the relay to Workers Paid before it takes real traffic. Over a 30-day month the worst case is about 26 million Durable Object requests, 26 million Worker requests, 3 million rows written and 30 million rows read. Rows written and read sit far inside the included amounts (50 million and 25 billion). Requests exceed the included 1 million (Durable Objects) and 10 million (Workers) by about 25 million and 16 million, which at the pages' overage rates ($0.15 and $0.30 per million) is roughly $4 and $5 a month, plus the $5 subscription. So the same attacker costs a few dollars instead of causing an outage. A spend alert is still worth adding.
2. If the owner wants to stay on the free plan for stage 1a only, accept that one attacker can take the relay down for the rest of the UTC day, and keep it to local testing (as the plan already states) until the launch epic (W7) hardens it. A Cloudflare edge rate-limiting rule might help the unauthenticated GET flood, but the plan was not fetched in this probe, so it is not assumed.
3. Whichever plan is chosen, three relay-level changes come out of the measurements and are cheap now:
   - Keep the schema lazy: an unknown couple id must read only and write nothing (0 rows written measured).
   - Make the counter check O(1): either an index or a `devices.last_counter` row. Not `MAX(counter)` without an index.
   - Add a catch-up rate limit (replays read one row per op) and keep the hint budget check before the interval write.
4. Per-task effect: tasks 1 to 6 do not change interface; task 3 should use variant B or C and cap catch-up frequency; task 5 should check the push budget first.

Probe sources were thrown away after the run. They were a 150-line stub Durable Object and one spec file in the Workers pool, as described in section 2.
