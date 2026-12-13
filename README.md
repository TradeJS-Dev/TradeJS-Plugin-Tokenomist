# @tradejs/plugin-tokenomist

[По-русски](README.ru.md)

Track scheduled cliff unlocks with [TradeJS](https://tradejs.dev) using [Tokenomist Token List v5](https://docs.tokenomist.ai/api-documents/token-list/v5) and [Unlock Events v5](https://docs.tokenomist.ai/api-documents/unlock-events/v5). The plugin preserves what the collector knew at decision time, including reschedules. Unlocks describe token availability. They do not establish that recipients sold tokens.

The first version maps `ARBUSDT` to `arbitrum` and `OPUSDT` to `optimism` from 2026-12-13 21:00 UTC. Collection checks each ID and symbol against Token List. Other instruments stay `unmapped`. All fields are observation-only. Read `decision.inputs['tokenomist.cliffUnlocks'].values` for analysis.

| Field                    | Meaning                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `hoursToNextUnlock`      | Hours until the first known cliff unlock over the next seven days, or `null` if none is scheduled                      |
| `unlock7dTokens`         | Total scheduled amount in the token's original units. A covered empty window yields 0                                  |
| `teamAndPrivateSharePct` | Percentage allocated to founders, team and private investors. A zero denominator or an unknown breakdown yields `null` |

The interval excludes the decision time and includes the instant seven days later. The host checks coverage and rejects data older than 24 hours. An unknown or unbalanced breakdown gives `partial` while preserving the reported total. The plugin excludes valuations and supply percentages. A circulating supply denominator would need a separate time-stamped source.

## Build and configure

Use Node.js 24 and Yarn 4. Public npm dependencies suffice for building and testing. Collection and replay need a [TradeJS framework build](https://github.com/TradeJS-Dev/TradeJS) with data provider API v1 and the schedule support described in ADR 0011. TradeJS 3.1.30 predates this support.

```sh
corepack enable
yarn install --immutable
yarn checks
yarn pack -o tradejs-plugin-tokenomist-0.1.0.tgz
```

Install the archive in a test Project with `yarn add file:../tradejs-plugin-tokenomist/tradejs-plugin-tokenomist-0.1.0.tgz`. Add `'@tradejs/plugin-tokenomist'` to `dataProviders` in `tradejs.config.ts` and use the exported `observeInputs` as `dataInputs` on a candle strategy. Importing the module and replaying archived decisions work offline.

## Collect from a Project

Use a PostgreSQL archive. Supply `TRADEJS_DATA_TOKENOMIST_API_KEY` only to the collector. Set the request budget and confirm date entitlements and storage rights before starting. The commands below consume API credits. The example requests eight days to cover a rolling seven-day horizon.

```sh
from=$(node -p 'Date.now()')
to=$((from + 8 * 86400000 + 1))
yarn exec tradejs data:sync --dataset tokenomist.cliffUnlocks --subjects arbitrum --from "$from" --to "$to" --maxRequests 5
yarn exec tradejs data:coverage --dataset tokenomist.cliffUnlocks --subjects arbitrum --from "$from" --to "$to"
```

- A single-page job needs two requests including the token lookup. A multi-page job reads every page twice and restarts once on drift within the same budget. Failed imports preserve the previous snapshot.
- `planCollection(symbols, asOf)` returns jobs and unmapped symbols. `planRefresh(asOf, {from, to}, {full, near})` uses the last successful check times in UTC milliseconds. It recommends a daily full sweep, a six-hour refresh or no work. Neither helper schedules a job.
- Set `historyDays` and `futureDays` separately when the plan restricts dates. Bounds are measured from UTC midnight. Increase `accessVersion` when changing access rights, even if credit limits stay the same. Pass the same options through `--params` and `createObserveInputs(options)`. Example options are `{"accessVersion":2,"historyDays":0,"futureDays":30}`.
- Pin `snapshot` from the coverage report to reproduce a decision. A withdrawal records disappearance from a checked window with the same rights and filters. It does not assert an issuer cancellation. `data:backfill` uses `reconstructed` records that require `diagnostic: true`.

## Integration test

Run from a Project with a test PostgreSQL connection in `.env`. The test mocks HTTP, uses temporary tables and checks the public types against the built host.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
node --env-file=.env --test ../tradejs-plugin-tokenomist/test/archive.integration.mjs
```

## License

[MIT](LICENSE).
