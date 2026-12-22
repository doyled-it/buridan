// A measurement, not a test: what one solo write costs as the record grows, on the old write path
// and on the current one. It is skipped unless `SOLO_BENCH=1`, and it asserts nothing about time,
// so a slow machine cannot fail CI. Run it with
//   SOLO_BENCH=1 pnpm --filter @buridan/core exec vitest run test/sync/solo-write-bench.test.ts
// Times are `node:sqlite` in memory: a phone pays one native bridge call per statement on top, so
// the statement counts are the number to carry over (about 1.1 ms each on a Pixel 9 Pro).

import { describe, it } from 'vitest';
import { OP } from '../../src/payloads';
import type { PersistedSolo, Store } from '../../src/sync/ports';
import { emptySolo, inSoloLane } from '../../src/sync/solo-record';
import { applySoloOp, modelFromSolo } from '../../src/sync/solo-model';
import { createSoloWriter } from '../../src/sync/solo-writer';
import { createSqlStore } from '../../src/sync/sql-store';
import type { OpDraft } from '../../src/writer';
import { NodeSqlDb } from './sql-db-node';

const DEVICE = new Uint8Array(16).fill(0xd1);
const SIZES = [100, 1000, 5000];
const TIMED_WRITES = 5;

const draft = (n: number): OpDraft => ({
  type: OP.IDEA_CREATE,
  payload: { kind: 'eat', fields: { name: `idea ${n}` } },
  hlc: (1_800_000_000_000n + BigInt(n)) << 16n,
});

function recordOf(n: number): PersistedSolo {
  const ops = Array.from({ length: n }, (_, i) => ({
    counter: BigInt(i + 1),
    hlc: draft(i + 1).hlc,
    opType: OP.IDEA_CREATE,
    payload: JSON.stringify(draft(i + 1).payload),
  }));
  return { deviceId: DEVICE.slice(), localCounter: BigInt(n), hlc: draft(n).hlc, ops };
}

/** The write path before this change: load all, replace all, then load all and replay all. */
async function oldWrite(store: Store, d: OpDraft): Promise<void> {
  await inSoloLane(store, async () => {
    const rec = (await store.loadSolo(DEVICE)) ?? emptySolo(DEVICE);
    const counter = rec.localCounter + 1n;
    await store.commit({
      solo: {
        deviceId: DEVICE.slice(),
        localCounter: counter,
        hlc: d.hlc > rec.hlc ? d.hlc : rec.hlc,
        ops: [
          ...rec.ops,
          { counter, hlc: d.hlc, opType: d.type, payload: JSON.stringify(d.payload) },
        ],
      },
    });
  });
  modelFromSolo(await store.loadSolo(DEVICE), DEVICE);
}

async function measure(
  n: number,
  write: (store: Store, model: ReturnType<typeof modelFromSolo>, d: OpDraft) => Promise<void>,
): Promise<{ ms: number; statements: number }> {
  const db = new NodeSqlDb(':memory:');
  const { store } = await createSqlStore(db);
  await store.commit({ solo: recordOf(n) });
  const model = modelFromSolo(await store.loadSolo(DEVICE), DEVICE);
  // One untimed write first, so the writer has read the record once (the first write after boot).
  await write(store, model, draft(n + 1));
  const statementsBefore = db.totalStatements;
  const start = performance.now();
  for (let i = 0; i < TIMED_WRITES; i++) await write(store, model, draft(n + 2 + i));
  const ms = (performance.now() - start) / TIMED_WRITES;
  const statements = (db.totalStatements - statementsBefore) / TIMED_WRITES;
  db.close();
  return { ms, statements };
}

describe.skipIf(process.env.SOLO_BENCH !== '1')('solo write cost by record size', () => {
  it('prints per-write milliseconds and statements, old path and current path', async () => {
    const rows: string[] = ['ideas | old ms | old statements | new ms | new statements'];
    for (const n of SIZES) {
      const old = await measure(n, (store, _model, d) => oldWrite(store, d));
      let writer: ReturnType<typeof createSoloWriter> | null = null;
      const current = await measure(n, async (store, model, d) => {
        writer ??= createSoloWriter({ store }, { deviceId: DEVICE });
        const r = await writer.write(d);
        if (r.ok) {
          applySoloOp(model.model, DEVICE, {
            counter: r.counter,
            hlc: d.hlc,
            opType: d.type,
            payload: JSON.stringify(d.payload),
          });
        }
      });
      rows.push(
        `${n} | ${old.ms.toFixed(2)} | ${old.statements} | ${current.ms.toFixed(2)} | ${current.statements}`,
      );
    }
    // Vitest hides console output here, so write to the stream directly.
    const out = (process as unknown as { stdout: { write(text: string): void } }).stdout;
    out.write(`${rows.join('\n')}\n`);
  }, 120_000);
});
