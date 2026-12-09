# 05: Relay free-plan cost probe

Date: 2026-12-09. Task 0 of the relay issue. Question: is the planned write pattern of the relay (one SQLite Durable Object per couple, on the Cloudflare free plan) safe against one attacker who owns a few paired spaces and can send unauthenticated requests? The stop rule from the relay design: if the worst case reaches one tenth of any free allowance, the issue stops and escalates.

Verdict: the worst case is over one tenth of three allowances, and over the whole allowance for two of them. Stop and escalate (section 6).

Sections 1 to 6 are the probe as run before any relay code existed, kept as the record that led to the four owner cost fixes. Section 7 re-measures the final code and replaces the numbers above where they differ.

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

## 7. Final check (end of the relay issue, 2026-12-09)

Method: the same Workers vitest pool and `cursor.rowsWritten` and `cursor.rowsRead` sums as section 2, run against the final `Space` through the real router, in a throwaway test deleted before commit. Alarm calls (`setAlarm`, `deleteAlarm`) are not in cursor counts; they were counted by wrapping the storage methods and are shown separately, each priced as one row written, which is an upper bound. Free-plan figures were rechecked on 2026-12-09 against the same two pages as section 1 and are unchanged: Durable Object requests 100,000 a day, rows written 100,000, rows read 5 million, stored data 5 GB, WebSocket messages billed 20:1, alarm invocations counted as requests, each `setAlarm()` one row written; Workers Free 100,000 requests a day, 10 ms CPU, Error 1027 past the limit. The Durable Object duration figure (13,000 GB-s) was not rechecked and stays as of the probe, unverified.

### 7.1 Measured per operation

| Operation | Rows written | Rows read | Notes |
|---|---|---|---|
| `put`, steady | 4 | 13, flat | Measured over 1,200 puts: exactly 4.0 written and 13.0 read per put. The four rows are the ops row, stored bytes, the day count and the device's last counter. No index. 5000 puts is 20,000 rows. |
| `put`, first of a UTC day | 6 | 8 to 13 | Day rollover writes `ops_day` and `last_activity`. The very first put of a space's life wrote 8 (new counter rows carry an index row). |
| `put` rejected (counter gap, identical resend, `OPS_PER_DAY` reached) | 0 | 2 to 9 | The checks read first and write last. |
| Hint, partner connected | 0 | 0 | Forwarded over the socket; the interval lives in the socket attachment. |
| Hint, over `PUSH_BUDGET` | 0 | 5 | Owner fix 4: the budget is read before any write. |
| Hint, accepted, first in a budget window | 8, plus 1 `setAlarm` | 3 | New counter and ticket rows each write an index row. |
| Hint, accepted, later in the window | 4, plus 1 `setAlarm` | 8 | |
| Receipt alarm for one push | 1, plus 1 alarm call | 14 | Deletes the ticket. |
| Hint held in quiet hours, then flushed | 3 plus 1 `setAlarm`, then 7 plus 1 alarm call | 4, then 14 | One pending flag per phone, so a second hint while held writes nothing. |
| `POST /v1/spaces` (create) | 26, plus 1 `setAlarm` | 12 | Schema, the `space` row, the `devices` row and the counters. |
| Pairing after create: invite, joins, decision, confirm, welcome delete, finalize | 1, 2, 1, 1, 1, 4 (10 in all), plus 2 `setAlarm` | 5, 9, 3, 4, 3, 6 | The join status read writes 0 (reads 3). Create plus pairing is 36 rows. |
| Unknown couple, any unauthenticated request (GET tombstone, ws upgrade, unsigned push PUT) | 0 | 1 (`sqlite_master`, at construction) | Owner fix 1 holds. No tables are created. |
| Unpaired space expiry alarm | 0 counted | not measured | `DROP TABLE` frees pages and writes no counted rows. |
| Socket opened and left without hello, then the 30 s deadline alarm | 0 | 11 | 2 `setAlarm` and up to 1 `deleteAlarm` per cycle, plus 1 Durable Object request for the alarm itself. |
| Connect with `since` at the head | 0 | 3 | |
| Connect and full replay of a 1,202-op log | 2 | 1,205 | One row read per op. |
| Second full replay within a minute | 0 | 4 | Owner fix 3: answered `rate_limited` with `retry_after_ms`. |
| Idle ping | 0 | 0 | Unchanged from section 3. |

### 7.2 What the four owner fixes changed

| Fix | Section 3 or 4 figure | Final |
|---|---|---|
| 1 Lazy schema | An eager schema wrote 22 to 25 rows per random couple id | 0 written, 1 read |
| 2 Counter check in `devices.last_counter` | Without it 5005 rows read at the 5000th put, about 12.5 million for one space | 13 read per put at any log length |
| 3 Catch-up limit | A full replay of 5000 ops reads 5001 rows, repeatable without bound | One per device per minute (see 7.4: replays of 200 ops or fewer are not limited) |
| 4 Budget before interval write | A hint that writes on every accepted call: 17,280 rows a day per space | About 214 rows a day per space at most (30 pushes at about 7 rows including alarms), under 1,000 for four spaces |

The put itself costs 4 rows, one more than the 3 of variant A and the same as variant B, but with flat reads and no secondary index.

### 7.3 Worst case per day, final code

Attacker as in section 4: four paired spaces (two devices each, so 8 devices) at `OPS_PER_DAY`, plus 10 unauthenticated GETs a second to random couple ids.

| Allowance (free, per day) | One tenth | Worst case now | Share | Reaches a tenth? |
|---|---|---|---|---|
| Worker requests, 100,000 | 10,000 | 864,000 GETs plus connects | about 865% | Yes, far over the whole allowance |
| Durable Object requests, 100,000 | 10,000 | 864,000 GETs, 1,000 for 20,000 puts at 20:1, one per alarm | about 865% | Yes, far over |
| Rows written, 100,000 | 10,000 | 20,000 puts x 4 = 80,000, plus about 16 on the first day | 80% | Yes. One space alone writes 20,000 (20%) |
| Rows read, 5,000,000 | 500,000 | 864,000 GETs x 1, 20,000 puts x 13 = 260,000, and replays: 8 devices x 1,440 limited replays x at least 201 ops each is about 2.3 million, and about 57.6 million at a 5,000-op log | about 69% at the very least, over 1,000% at a 5,000-op log | Yes |
| Stored data, 5 GB | 500 MB | 4 spaces at `SPACE_QUOTA` 25 MiB = 100 MiB | 2% | No |
| Space creation from one IP at the limit | 10,000 rows | 240 creates x 27 = 6,480 rows | 6.5% | No for one IP; two IPs (or two IPv6 /64 ranges) reach 13% |
| Hints | 10,000 rows | 4 spaces x about 214 = under 1,000 | under 1% | No |
| Hello-deadline alarm cycling on own spaces | 10,000 rows | 2 `setAlarm` per 30 s per space = 5,760 a day per space, 23,040 for four, plus the alarm requests | about 23% (up to 35% if `deleteAlarm` also counts) | Yes, but it costs 3 requests per 2 to 3 rows and is capped by the request allowance already exceeded above |
| Duration, 13,000 GB-s | 1,300 GB-s | Not measurable locally. The probe's guess of 540 to 2,160 GB-s for the GET flood stands | 4% to 17%, a guess, unverified | Unknown |
| Idle ping | n/a | 0 rows, 0 handler calls | 0% | No |

### 7.4 Conclusion

The worst case still reaches one tenth of four free allowances after the four fixes: Worker requests (about 865%), Durable Object requests (about 865%), rows written (80%) and rows read (at least about 69%, over 1,000% once a log holds 5,000 ops). Nothing in the relay brings that under a tenth. The request ceiling is outside relay code, as section 5 said. The rows-written ceiling is the put itself: 4 rows each at 5000 a day for four spaces. The fixes removed the unbounded and silent costs (a random id writing 22 rows, a log scan per put, a hint that writes on every call, an unlimited replay loop), not the bounded ones.

Two findings are new to the final code and are not fixed in this issue:

- The catch-up limit counts only replays of more than `CATCHUP_BATCH_OPS` (200) ops. A device that reconnects with `since` 200 ops behind the head reads 200 rows each time and is never limited. Each reconnect costs the attacker one Worker request and one Durable Object request, so the allowance for those caps it, at about 20 million rows read (400%) if all 100,000 requests go to it.
- An unauthenticated socket on an existing couple costs 2 `setAlarm` calls and one alarm invocation per 30 s cycle. The attacker needs only the couple id of a space he created.

The decision on the plan stays where the plan put it: the owner chooses between Workers Paid and the free plan at relay hardening. On the paid plan the final worst case sits inside the included rows (about 2.4 million rows written a month against 50 million; about 22 billion rows read a month at full 25 MiB logs against 25 billion, which is close, and was not priced for overage here). Requests behave as in section 6. Until then the relay is for local testing only, as the plan states. A cheap relay-side change that would help at hardening is to count every reconnect that replays anything against a per-device read budget, not only the replays above one batch.
