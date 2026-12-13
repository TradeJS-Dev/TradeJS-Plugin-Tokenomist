import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dataProviderEntries,
  observeInputs,
  createObserveInputs,
  planCollection,
  planRefresh,
} from '@tradejs/plugin-tokenomist';
import { day, subject, token, unlock, response } from './fixtures.mjs';

const ds = dataProviderEntries[0].datasets[0];
const t = Date.UTC(2026, 11, 14);
const friday = t + 4 * day;
const horizon = t + 7 * day;
const base = {
  subjects: [subject],
  operation: 'sync',
  signal: new AbortController().signal,
  maxRequests: 8,
  from: t,
  to: horizon + 1,
  params: {},
  cursor: null,
};
test.beforeEach((ctx) => ctx.mock.timers.enable({ apis: ['Date'], now: t }));
async function load(data, options = {}, calls = [], list = response([token])) {
  const io = {
    async *read(request) {
      calls.push(request);
      const answer =
        request.resource === 'tokenList'
          ? list
          : typeof data === 'function'
            ? data(Number(request.query.page))
            : response(data);
      if (answer instanceof Error) throw answer;
      const body = Buffer.from(JSON.stringify(answer));
      yield body.subarray(0, 51);
      yield body.subarray(51);
    },
  };
  const pages = await Array.fromAsync(ds.collect({ ...base, ...options }, io));
  assert.equal(pages.length, 1);
  return pages[0];
}
function project(page, time = t) {
  return ds.project(
    {
      asOf: time,
      subject,
      rows: page.rows.map((r) => ({ availableAt: t, ...r })),
    },
    {},
  );
}
test('plans a daily sweep or a bounded six-hour refresh without starting requests', () => {
  const full = { from: t - day, to: t + 30 * day };
  assert.deepEqual(planRefresh(t, full), { kind: 'full', ...full });
  assert.equal(planRefresh(t, full, { full: t - 1000 }), null);
  assert.deepEqual(planRefresh(t, full, { full: t - day / 4 }), {
    kind: 'near',
    from: t,
    to: t + 7 * day + day / 4 + 1,
  });
  assert.equal(planRefresh(t, full, { full: t - day / 2, near: t - 1 }), null);
  assert.deepEqual(planRefresh(t, full, { full: t - day, near: t - 1 }), {
    kind: 'full',
    ...full,
  });
});
test('uses explicit Bybit mappings, verifies Token List and requests all allocations', async () => {
  assert.deepEqual(
    planCollection(['ARBUSDT', 'ARBUSDT', 'OPUSDT', 'ARB', '1000ARBUSDT'], t),
    {
      jobs: [
        { dataset: ds.id, subjects: ['arbitrum'] },
        { dataset: ds.id, subjects: ['optimism'] },
      ],
      unmapped: ['ARB', '1000ARBUSDT'],
    },
  );
  assert.deepEqual(planCollection(['ARBUSDT'], t - day).unmapped, ['ARBUSDT']);
  assert.equal(
    ds.resources.tokenList.url,
    'https://api.tokenomist.ai/v5/token/list',
  );
  assert.equal(
    ds.resources.arbitrum.url,
    'https://api.tokenomist.ai/v5/unlock/events/arbitrum',
  );
  assert.deepEqual(ds.resources.arbitrum.auth, {
    header: 'x-api-key',
    env: 'TRADEJS_DATA_TOKENOMIST_API_KEY',
  });
  assert.equal(ds.observeOnly, true);
  assert.equal(observeInputs[0].mode, 'observe');
  assert.ok(Object.values(ds.fields).every((f) => f.scope === 'target'));
  assert.throws(() => createObserveInputs({ standardAllocation: 'community' }));
  assert.throws(() => createObserveInputs({ accessVersion: 0 }));
  const calls = [];
  await load([unlock(friday)], {}, calls);
  assert.deepEqual(calls, [
    { resource: 'tokenList', query: { tokenId: 'arbitrum' } },
    {
      resource: 'arbitrum',
      query: {
        start: '2026-12-14',
        end: '2026-12-21',
        page: '1',
        pageSize: '50',
      },
    },
  ]);
  for (const invalid of [
    [],
    [token, token],
    [{ ...token, symbol: 'ARB2' }],
    [{ ...token, id: 'other' }],
  ]) {
    const requests = [];
    await assert.rejects(load([], {}, requests, response(invalid)), /mapping/);
    assert.equal(requests.length, 1);
  }
});
test('retains the audited allocation rows without price, valuation, or circulating supply', async () => {
  const page = await load([unlock(friday)]);
  assert.deepEqual(page, await load([unlock(friday, 100, 99999)]));
  const [event] = page.rows;
  assert.equal(event.publishedAt, null);
  assert.equal(event.availableAt, undefined);
  assert.equal(
    event.value.latestUpdateDate,
    Date.parse('2026-03-01T10:00:00Z'),
  );
  assert.equal(event.value.dataSource, 'Whitepaper');
  assert.equal(event.children.length, 3);
  assert.deepEqual(
    event.children.map((a) => a.category),
    ['team', 'private', 'reserve'],
  );
  assert.ok(
    !JSON.stringify(page).match(
      /referencePrice|cliffValue|valueToMarketCap|committedClaim/,
    ),
  );
  assert.deepEqual(project(page).values, {
    hoursToNextUnlock: 96,
    unlock7dTokens: 100,
    teamAndPrivateSharePct: 50,
  });
  assert.ok(!('unlock7dSupplyPct' in ds.fields));
});
test('handles midnight once, excludes the current moment and includes the seven-day endpoint', async () => {
  const earlier = await load([unlock(t), unlock(friday)], { to: friday });
  const later = await load([unlock(friday), unlock(horizon)], { from: friday });
  assert.deepEqual(
    [...earlier.rows, ...later.rows].map((r) => r.scheduledAt),
    [t, friday, horizon],
  );
  const p = await load([unlock(t), unlock(horizon), unlock(horizon + 1)], {
    to: horizon + 5,
  });
  assert.deepEqual(project(p).values, {
    hoursToNextUnlock: 168,
    unlock7dTokens: 100,
    teamAndPrivateSharePct: 50,
  });
  assert.equal(project(p, t - 1).values.unlock7dTokens, 0);
  const empty = project(await load([]));
  assert.deepEqual(empty, {
    values: {
      hoursToNextUnlock: null,
      unlock7dTokens: 0,
      teamAndPrivateSharePct: null,
    },
  });
});
test('preserves the amount but marks unknown and unbalanced allocations partial', async () => {
  for (const status of ['missing', 'unknown', 'mismatch']) {
    const e = unlock(friday);
    if (status === 'missing') delete e.cliffUnlocks.allocationBreakdown;
    if (status === 'unknown')
      e.cliffUnlocks.allocationBreakdown[0].standardAllocationName =
        'Unclassified';
    if (status === 'mismatch')
      e.cliffUnlocks.allocationBreakdown[0].cliffAmount = 21;
    const result = project(await load([e]));
    assert.equal(result.values.unlock7dTokens, 100);
    assert.equal(result.values.teamAndPrivateSharePct, null);
    assert.equal(result.missing.teamAndPrivateSharePct, status);
  }
  assert.equal(
    project(await load([unlock(friday, 0)])).values.teamAndPrivateSharePct,
    null,
  );
});
test('checks both passes of a multi-page window and restarts on movement within the budget', async () => {
  const events = Array.from({ length: 51 }, (_, i) =>
    unlock(t + day + i * 1000),
  );
  const seen = [];
  const page = await load((n) => {
    seen.push(n);
    assert.ok(n <= 2);
    if (seen.length === 2) return response([events[49]], 2, 51);
    return response(events.slice((n - 1) * 50, n * 50), n, 51);
  });
  assert.deepEqual(seen, [1, 2, 1, 2, 1, 2]);
  assert.equal(page.rows.length, 51);
  const attempt = [];
  await assert.rejects(
    load(
      (n) => {
        attempt.push(n);
        return response(events.slice((n - 1) * 50, n * 50), n, 51);
      },
      { maxRequests: 2 },
    ),
    /budget/,
  );
  assert.deepEqual(attempt, [1]);
  await assert.rejects(
    load((n) =>
      n === 2 ? Error('HTTP 422') : response(events.slice(0, 50), 1, 51),
    ),
    /422/,
  );
  let count = 0;
  await assert.rejects(
    load(
      (n) => {
        count++;
        return response(
          n === 1 ? events.slice(0, 50) : [unlock(t + day + 50000, count)],
          n,
          51,
        );
      },
      { maxRequests: 9 },
    ),
    /Unstable/,
  );
});
test('rejects malformed, truncated or out-of-range responses without yielding any rows', async () => {
  for (const answer of [
    { ...response([]), status: false },
    response([unlock(friday)], 2),
    response([], 1, 51),
    response([unlock(t - day)]),
    response([unlock(friday, -5)]),
    response([{ ...unlock(friday), tokenSymbol: 'OTHER' }]),
    response([{ ...unlock(friday), unlockDate: '2026-02-31T00:00:00Z' }]),
    response([unlock(friday)], 1, 1, 500),
    response([
      {
        ...unlock(friday),
        cliffUnlocks: {
          cliffAmount: 1,
          allocationBreakdown: [{ cliffAmount: -1 }],
        },
      },
    ]),
  ])
    await assert.rejects(load(() => answer));
  const calls = [];
  await assert.rejects(load([], { signal: AbortSignal.abort() }, calls));
  await assert.rejects(load([], { maxRequests: 1 }, calls));
  await assert.rejects(load([], { subjects: ['unknown'] }, calls));
  assert.equal(calls.length, 0);
});
test('clips past and future entitlements separately and marks backfill as reconstructed', async () => {
  const calls = [];
  const page = await load(
    [unlock(t)],
    {
      from: t - 10 * day,
      to: t + 10 * day,
      params: { historyDays: 1, futureDays: 2, accessVersion: 3 },
      operation: 'backfill',
    },
    calls,
  );
  const [coverage] = page.coverage;
  assert.equal(coverage.from, t - day);
  assert.equal(coverage.to, t + 2 * day + 1);
  assert.equal(calls[1].query.start, '2026-12-13');
  assert.equal(calls[1].query.end, '2026-12-16');
  assert.equal(coverage.provenance, 'reconstructed');
  assert.equal(page.rows[0].provenance, 'reconstructed');
  assert.equal(page.rows[0].availableAt, t - day);
  await assert.rejects(
    load([], { from: friday, params: { futureDays: 1 } }),
    /plan window/,
  );
});
