import type { Unlock, Values } from './protocol';
import type { Token } from './tokens';

export function object(x: unknown) {
  if (!x || typeof x !== 'object' || Array.isArray(x))
    throw Error('Invalid Tokenomist object');
  return x as Record<string, unknown>;
}
function text(x: unknown) {
  if (x == null) return null;
  if (typeof x !== 'string') throw Error('Invalid Tokenomist text');
  return x.trim() || null;
}
function timestamp(x: unknown) {
  if (
    typeof x !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(x)
  )
    throw Error('Expected UTC timestamp');
  const t = Date.parse(x);
  if (
    !Number.isSafeInteger(t) ||
    t < 0 ||
    new Date(t).toISOString().slice(0, 19) !== x.slice(0, 19)
  )
    throw Error('Invalid UTC timestamp');
  return t;
}
function amount(x: unknown) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0)
    throw Error('Invalid cliff amount');
  return x;
}
const groups = new Map([
  ['founderteam', 'team'],
  ['team', 'team'],
  ['privateinvestors', 'private'],
  ['publicinvestors', 'public'],
  ['community', 'community'],
  ['others', 'others'],
  ['reserve', 'reserve'],
]);

// Build a new record from the allowlist. Price, market cap and later claims
// must not affect either the feature values or the archive checksum.
export function parseUnlock(raw: unknown, token: Token): Unlock {
  const row = object(raw);
  if (
    row.tokenSymbol !== token.symbol ||
    (row.tokenId != null && row.tokenId !== token.id)
  )
    throw Error('Unexpected unlock token');
  const scheduledAt = timestamp(row.unlockDate);
  const cliff = object(row.cliffUnlocks);
  const cliffAmount = amount(cliff.cliffAmount);
  const parts = cliff.allocationBreakdown ?? [];
  if (!Array.isArray(parts)) throw Error('Invalid allocation breakdown');
  let sum = 0,
    insiders = 0;
  let known = parts.length > 0;
  const children: Values[] = parts.map((rawPart) => {
    const part = object(rawPart);
    if (part.unlockDate != null && timestamp(part.unlockDate) !== scheduledAt)
      throw Error('Allocation date mismatch');
    const standard = text(part.standardAllocationName);
    const group =
      groups.get(standard?.toLowerCase().replace(/[\s\/_&-]/g, '') ?? '') ??
      'unknown';
    const units = amount(part.cliffAmount);
    sum += units;
    if (group === 'unknown') known = false;
    if (group === 'private' || group === 'team') insiders += units;
    return {
      allocationName: text(part.allocationName),
      standardAllocationName: standard,
      category: group,
      cliffAmount: units,
      unlockPrecision: text(part.unlockPrecision),
    };
  });
  if (!Number.isFinite(sum)) throw Error('Allocation sum overflow');
  children.sort((a, b) => {
    const x = JSON.stringify(a),
      y = JSON.stringify(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  // Allow floating-point addition error, never round the token amounts to fiat precision.
  const tolerance =
    Number.EPSILON * Math.max(cliffAmount, sum) * Math.max(parts.length, 8);
  const balanced = Math.abs(sum - cliffAmount) <= tolerance;
  return {
    kind: 'event',
    subject: token.id,
    key: token.id + '@' + scheduledAt,
    scheduledAt,
    state: 'scheduled',
    publishedAt: null,
    provenance: 'observed',
    children,
    value: {
      tokenId: token.id,
      parserVersion: 1,
      cliffAmount,
      teamAndPrivateTokens:
        known && balanced ? Math.min(insiders, cliffAmount) : null,
      allocationStatus: !parts.length
        ? 'missing'
        : !balanced
          ? 'mismatch'
          : known
            ? 'complete'
            : 'unknown',
      listedMethod: text(row.listedMethod),
      dataSource: text(row.dataSource),
      latestUpdateDate:
        row.latestUpdateDate == null ? null : timestamp(row.latestUpdateDate),
    },
  };
}
