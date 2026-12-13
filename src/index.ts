import { collect, resources } from './collect';
import { day, week, mappings, parseParams } from './tokens';
import type { Reader, Values } from './protocol';
export { planCollection, planRefresh } from './tokens';

function project({ rows, asOf, subject }: Reader) {
  let total = 0,
    insiders = 0,
    next = Infinity;
  let reason: string | undefined;
  for (const row of rows) {
    if (
      row.kind !== 'event' ||
      row.state !== 'scheduled' ||
      row.subject !== subject ||
      row.availableAt > asOf ||
      row.scheduledAt === null ||
      row.scheduledAt <= asOf ||
      row.scheduledAt > asOf + week
    )
      continue;
    const { cliffAmount, teamAndPrivateTokens, allocationStatus } = row.value;
    if (
      typeof cliffAmount !== 'number' ||
      cliffAmount < 0 ||
      !Number.isFinite(cliffAmount)
    )
      throw Error('Invalid archived token amount');
    total += cliffAmount;
    next = Math.min(next, row.scheduledAt);
    if (
      typeof teamAndPrivateTokens !== 'number' ||
      allocationStatus !== 'complete'
    ) {
      if (cliffAmount > 0 || allocationStatus === 'mismatch')
        reason = String(allocationStatus ?? 'unknown');
    } else insiders += teamAndPrivateTokens;
  }
  if (!Number.isFinite(total)) throw Error('Token sum overflow');
  const values: Values = {
    hoursToNextUnlock: Number.isFinite(next) ? (next - asOf) / 3600000 : null,
    unlock7dTokens: total,
    teamAndPrivateSharePct:
      total > 0 && !reason ? 100 * (insiders / total) : null,
  };
  return reason
    ? { values, missing: { teamAndPrivateSharePct: reason } }
    : { values };
}

const dataset = {
  id: 'tokenomist.cliffUnlocks',
  kind: 'features' as const,
  schemaVersion: 1,
  projectionVersion: 1,
  subject: { kind: 'mapped' as const, mappings },
  schedule: true as const,
  observeOnly: true,
  lookbackMs: 0,
  lookaheadMs: week,
  maxAgeMs: day,
  fields: {
    hoursToNextUnlock: {
      scope: 'target' as const,
      unit: 'hours',
      nullable: true,
      description: 'Hours to the next known cliff unlock within seven days',
    },
    unlock7dTokens: {
      scope: 'target' as const,
      unit: 'tokens',
      description: 'Tokens scheduled for cliff unlocks within seven days',
    },
    teamAndPrivateSharePct: {
      scope: 'target' as const,
      unit: 'percent',
      nullable: true,
      description: 'Share allocated to founders, team and private investors',
    },
  },
  resources,
  parseParams,
  collect,
  project,
};
export const dataProviderEntries = [
  { id: 'tokenomist', apiVersion: 1 as const, datasets: [dataset] },
];
export function createObserveInputs(params: Values = {}) {
  return [
    {
      dataset: dataset.id,
      schemaVersion: 1,
      projectionVersion: 1,
      mode: 'observe' as const,
      params: parseParams(params),
    },
  ];
}
export const observeInputs = createObserveInputs();
