import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { day, subject, token, unlock, response } from './fixtures.mjs';
import { setTimeout as wait } from 'node:timers/promises';

test('publishes complete schedules, preserves reschedules and replays a pinned snapshot offline', async (t) => {
  // The host and plugin use only public package entry points. Run as a separate process.
  const plugin = resolve(import.meta.dirname, '..');
  const framework =
    process.env.TRADEJS_FRAMEWORK_REPOSITORY_ROOT ||
    resolve(plugin, '../investing');
  const host = createRequire(join(framework, 'package.json'));
  const root = mkdtempSync(join(tmpdir(), 'tradejs-tokenomist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.PROJECT_CWD = root;
  process.env.PG_POOL_MAX = '1';
  process.env.PGOPTIONS = '-c search_path=pg_temp';
  const { closeTimescalePool } = host('@tradejs/infra/timescale/client');
  t.after(() => closeTimescalePool());
  const {
    collectProvider,
    prepareDataSnapshot,
    providerCoverage,
    createDataPlan,
    resolveDataFrame,
  } = host('@tradejs/node/dataProviders');
  const { readProviderArchive } = host('@tradejs/infra/dataProviders');
  const scope = join(root, 'node_modules', '@tradejs');
  mkdirSync(scope, { recursive: true });
  symlinkSync(plugin, join(scope, 'plugin-tokenomist'), 'dir');
  symlinkSync(
    join(framework, 'node_modules', '@tradejs', 'types'),
    join(scope, 'types'),
    'dir',
  );
  const contract = join(root, 'host-contract.mts');
  copyFileSync(join(import.meta.dirname, 'host-contract.mts'), contract);
  execFileSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('typescript/bin/tsc'),
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      '--noEmit',
      contract,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  writeFileSync(
    join(root, 'tradejs.config.cjs'),
    "module.exports={dataProviders:['@tradejs/plugin-tokenomist']}",
  );
  const { planCollection, observeInputs, createObserveInputs } = createRequire(
    join(root, 'package.json'),
  )('@tradejs/plugin-tokenomist');

  process.env.TRADEJS_DATA_TOKENOMIST_API_KEY = 'fixture-only';
  const now = Date.now();
  const firstDate = now + 4 * day;
  const secondDate = now + 6 * day;
  const {
    jobs: [job],
  } = planCollection(['ARBUSDT'], now);
  const query = {
    projectRoot: root,
    ...job,
    from: now - 3600000,
    to: now + 10 * day,
  };
  const run = (opts = {}) =>
    collectProvider({ ...query, operation: 'sync', maxRequests: 5, ...opts });
  const archive = (snapshot) =>
    readProviderArchive({
      ...query,
      scope: snapshot.scope,
      schemaVersion: 1,
      subject,
      snapshot,
    });
  const read = async (snapshot, at, options = {}) => {
    const plan = await createDataPlan(root, 'ARBUSDT', undefined, {
      inputs: observeInputs,
      snapshot,
      ...options,
    });
    const frame = await resolveDataFrame(plan, at);
    assert.deepEqual(frame.providers, {});
    assert.deepEqual(frame.signalDecision.inputs, {});
    assert.equal(frame.blocked, undefined);
    return frame.decision;
  };
  const slice = async (...args) => (await read(...args)).inputs[job.dataset];
  let data = [unlock(firstDate)],
    failure = false,
    limit = 1000;
  const http = t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    assert.equal(headers.get('x-api-key'), 'fixture-only');
    assert.equal(url.host, 'api.tokenomist.ai');
    if (url.pathname === '/v5/token/list')
      return Response.json(response([token], 1, 1, limit));
    assert.equal(url.pathname, '/v5/unlock/events/arbitrum');
    assert.equal(url.searchParams.has('standardAllocation'), false);
    if (failure) {
      if (url.searchParams.get('page') === '2')
        return new Response('range', { status: 422 });
      return Response.json(
        response(
          Array.from({ length: 50 }, (_, i) => unlock(firstDate + i * 1000)),
          1,
          51,
        ),
      );
    }
    return Response.json(response(data, 1, data.length, limit));
  });
  const historical = await run({ operation: 'backfill' });
  assert.equal((await slice(historical.snapshot, now)).status, 'unavailable');
  assert.equal(
    (await slice(historical.snapshot, now, { diagnostic: true })).values
      .unlock7dTokens,
    100,
  );
  const a = await run();
  assert.equal(a.updates, 1);
  const records = await archive(a.snapshot);
  const observed = records.rows.at(-1);
  assert.equal(
    records.coverage.find((c) => c.provenance === 'observed').availableAt,
    observed.availableAt,
  );
  assert.equal(observed.children.length, 3);
  assert.equal(
    (await slice(a.snapshot, observed.availableAt - 1)).status,
    'unavailable',
  );
  const first = await read(a.snapshot, observed.availableAt);
  const before = first.inputs[job.dataset];
  assert.equal(before.status, 'available');
  assert.equal(before.values.teamAndPrivateSharePct, 50);
  assert.equal(
    before.values.hoursToNextUnlock,
    (firstDate - observed.availableAt) / 3600000,
  );
  assert.equal(
    (await slice(a.snapshot, observed.availableAt + day)).status,
    'available',
  );
  assert.equal(
    (await slice(a.snapshot, observed.availableAt + day + 1)).status,
    'stale',
  );
  failure = true;
  await assert.rejects(run(), /422/);
  assert.deepEqual(await prepareDataSnapshot(root), a.snapshot);
  failure = false;
  await wait(15);
  data = [unlock(secondDate)];
  const b = await run();
  assert.equal(b.updates, 2);
  const revised = await archive(b.snapshot);
  const transferred = revised.rows.find((r) => r.state === 'cancelled');
  assert.equal(transferred.scheduledAt, firstDate);
  assert.equal(transferred.value.reason, 'absentFromSchedule');
  const at = transferred.availableAt;
  assert.equal(
    revised.rows.find((r) => r.scheduledAt === secondDate).availableAt,
    at,
  );
  const hours = async (snapshot, time) =>
    (await slice(snapshot, time)).values.hoursToNextUnlock;
  assert.equal(await hours(b.snapshot, at - 1), (firstDate - at + 1) / 3600000);
  assert.equal(await hours(a.snapshot, at), (firstDate - at) / 3600000);
  assert.equal(await hours(b.snapshot, at), (secondDate - at) / 3600000);
  data = [unlock(secondDate, 100, 99999)];
  assert.equal((await run()).updates, 0);
  data = [unlock(secondDate, 120)];
  const correction = await run();
  assert.equal(correction.updates, 1);
  const time = (await archive(correction.snapshot)).rows.at(-1).availableAt;
  assert.equal(
    (await slice(correction.snapshot, time)).values.unlock7dTokens,
    120,
  );
  data = [];
  const clipped = await run({ to: secondDate });
  assert.equal(clipped.updates, 0);
  const restricted = await run({ params: { futureDays: 2 } });
  assert.equal(restricted.updates, 0);
  const check = (await archive(restricted.snapshot)).coverage.reduce(
    (t, c) => Math.max(c.availableAt, t),
    0,
  );
  assert.equal(
    (
      await slice(restricted.snapshot, check, {
        inputs: createObserveInputs({ futureDays: 2 }),
      })
    ).status,
    'partial',
  );
  assert.ok((await providerCoverage(query)).subjects[0].gaps.length > 0);
  limit = 500;
  const empty = await run();
  assert.equal(empty.updates, 0);
  const end = (await archive(empty.snapshot)).coverage.reduce(
    (t, c) => Math.max(c.availableAt, t),
    0,
  );
  assert.deepEqual((await slice(empty.snapshot, end)).values, {
    hoursToNextUnlock: null,
    teamAndPrivateSharePct: null,
    unlock7dTokens: 0,
  });
  assert.equal((await slice(empty.snapshot, end)).status, 'available');
  data = [unlock(secondDate)];
  data[0].cliffUnlocks.allocationBreakdown[0].cliffAmount = 21;
  const mismatch = await run();
  const latest = (await archive(mismatch.snapshot)).rows.at(-1).availableAt;
  assert.equal((await slice(mismatch.snapshot, latest)).status, 'partial');
  delete process.env.TRADEJS_DATA_TOKENOMIST_API_KEY;
  const calls = http.mock.callCount();
  http.mock.mockImplementation(() => {
    throw Error('Offline replay');
  });
  assert.deepEqual(
    await read(null, observed.availableAt, {
      expected: new Map([
        [observed.availableAt, JSON.parse(JSON.stringify(first))],
      ]),
    }),
    first,
  );
  assert.equal(http.mock.callCount(), calls);
});
