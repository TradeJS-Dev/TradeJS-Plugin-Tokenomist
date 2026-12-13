import type { Range, Values } from './protocol';

export const day = 86400000;
export const week = 7 * day;
export const tokens = [
  { id: 'arbitrum', symbol: 'ARB', contract: 'ARBUSDT' },
  { id: 'optimism', symbol: 'OP', contract: 'OPUSDT' },
] as const;
export type Token = (typeof tokens)[number];
export const mappings = tokens.map(({ id, contract }) => ({
  symbol: contract,
  subject: id,
  from: 0,
  to: Number.MAX_SAFE_INTEGER,
  availableAt: Date.parse('2026-12-14T00:00:00+03:00'),
  mappingVersion: 1,
}));

export function parseParams(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw Error('Expected Tokenomist parameters');
  const p = raw as Values;
  for (const [name, v] of Object.entries(p)) {
    if (
      !['accessVersion', 'historyDays', 'futureDays'].includes(name) ||
      typeof v !== 'number' ||
      !Number.isSafeInteger(v) ||
      v < (name === 'accessVersion' ? 1 : 0) ||
      (name !== 'accessVersion' && v > 100000)
    )
      throw Error('Invalid Tokenomist parameters');
  }
  return {
    accessVersion: Number(p.accessVersion ?? 1),
    ...(typeof p.historyDays === 'number'
      ? { historyDays: p.historyDays }
      : {}),
    ...(typeof p.futureDays === 'number' ? { futureDays: p.futureDays } : {}),
  };
}

// The operator owns the polling budget and records only successful checks.
// Include the next six hours so a rolling seven-day decision remains covered.
export function planRefresh(
  asOf: number,
  window: Range,
  last: { full?: number; near?: number } = {},
) {
  const { from, to } = window;
  if (
    ![from, to, asOf, last.full ?? 0, last.near ?? 0].every(
      (t) => Number.isSafeInteger(t) && t >= 0,
    ) ||
    from > asOf ||
    to <= asOf ||
    (last.full ?? 0) > asOf ||
    (last.near ?? 0) > asOf
  )
    throw Error('Invalid Tokenomist refresh window');
  if (last.full === undefined || asOf - last.full >= day)
    return { kind: 'full' as const, from, to };
  const interval = day / 4;
  if (asOf - Math.max(last.full, last.near ?? 0) < interval) return null;
  return {
    kind: 'near' as const,
    from: asOf,
    to: Math.min(to, asOf + week + interval + 1),
  };
}

export function planCollection(symbols: readonly string[], asOf: number) {
  if (!Number.isSafeInteger(asOf) || asOf < 0)
    throw Error('Invalid collection time');
  const unmapped: string[] = [];
  const ids = new Set<string>();
  for (const symbol of new Set(symbols)) {
    const matches = mappings.filter(
      (m) =>
        m.symbol === symbol &&
        m.availableAt <= asOf &&
        m.from <= asOf &&
        asOf < m.to,
    );
    if (matches.length === 1) ids.add(matches[0]!.subject);
    else unmapped.push(symbol);
  }
  return {
    jobs: [...ids].sort().map((subject) => ({
      dataset: 'tokenomist.cliffUnlocks',
      subjects: [subject],
    })),
    unmapped,
  };
}
