import type {
  CollectorIO,
  Coverage,
  DataRequest,
  Page,
  Unlock,
} from './protocol';
import { day, tokens, parseParams, type Token } from './tokens';
import { object, parseUnlock } from './unlock';

const api = 'https://api.tokenomist.ai/v5/';
const auth = { header: 'x-api-key', env: 'TRADEJS_DATA_TOKENOMIST_API_KEY' };
export const resources = {
  tokenList: { url: api + 'token/list', auth },
  ...Object.fromEntries(
    tokens.map(({ id }) => [id, { url: api + 'unlock/events/' + id, auth }]),
  ),
};
const pageSize = 50;
class PageShift extends Error {}
function date(t: number) {
  return new Date(t).toISOString().slice(0, 10);
}

function transport(io: CollectorIO, request: DataRequest) {
  let count = 0;
  return async (resource: string, query: Record<string, string>) => {
    request.signal.throwIfAborted();
    if (++count > request.maxRequests)
      throw Error('Tokenomist request budget exhausted');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let json = '';
    for await (const chunk of io.read({ resource, query })) {
      request.signal.throwIfAborted();
      json += decoder.decode(chunk, { stream: true });
    }
    const body = object(JSON.parse(json + decoder.decode()));
    if (body.status !== true || !Array.isArray(body.data))
      throw Error('Tokenomist request failed');
    const meta = object(body.metadata);
    const limit = object(meta.credit).limit;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0)
      throw Error('Unknown Tokenomist entitlement');
    return { meta, limit, rows: body.data as unknown[] };
  };
}
type Read = ReturnType<typeof transport>;

function bounds(request: DataRequest, params: ReturnType<typeof parseParams>) {
  const today = Math.floor(Date.now() / day) * day;
  const from = Math.max(
    request.from,
    params.historyDays === undefined ? 0 : today - params.historyDays * day,
  );
  const to = Math.min(
    request.to,
    params.futureDays === undefined
      ? request.to
      : today + params.futureDays * day + 1,
  );
  if (from >= to) throw Error('Empty Tokenomist plan window');
  // The API includes exactly 00:00 UTC on the end date.
  return {
    from,
    to,
    start: Math.floor(from / day) * day,
    end: Math.ceil((to - 1) / day) * day,
  };
}
async function scan(
  read: Read,
  token: Token,
  limit: number,
  range: ReturnType<typeof bounds>,
) {
  const all: Unlock[] = [];
  const seen = new Set<number>();
  let pages = 1,
    total = 0,
    direction = 0;
  for (let page = 1; page <= pages; page++) {
    const result = await read(token.id, {
      start: date(range.start),
      end: date(range.end),
      page: String(page),
      pageSize: String(pageSize),
    });
    if (result.limit !== limit)
      throw Error('Tokenomist plan changed during import');
    const { meta, rows } = result;
    if (page === 1) {
      if (
        typeof meta.total !== 'number' ||
        !Number.isSafeInteger(meta.total) ||
        meta.total < 0
      )
        throw Error('Missing Tokenomist row count');
      total = meta.total;
      pages = Math.ceil(total / pageSize);
    }
    if (
      meta.page !== page ||
      meta.pageSize !== pageSize ||
      meta.total !== total ||
      (meta.totalPages !== pages && !(total === 0 && meta.totalPages === 1)) ||
      rows.length !== Math.min(pageSize, total - (page - 1) * pageSize)
    )
      throw new PageShift('Inconsistent Tokenomist pagination');
    for (const raw of rows) {
      const row = parseUnlock(raw, token);
      const at = row.scheduledAt;
      if (at < range.start || at > range.end)
        throw Error('Event outside Tokenomist response range');
      if (seen.has(at)) throw new PageShift('Repeated Tokenomist event');
      const previous = all.at(-1);
      if (previous) {
        const step = Math.sign(at - previous.scheduledAt);
        if (direction && step !== direction)
          throw new PageShift('Tokenomist event order changed');
        direction = step;
      }
      seen.add(at);
      all.push(row);
    }
  }
  return { all, pages };
}

async function stableWindow(
  read: Read,
  token: Token,
  limit: number,
  range: ReturnType<typeof bounds>,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const first = await scan(read, token, limit, range);
      // No server snapshot token. Verify multi-page content with a second
      // bounded pass, then restart once if page boundaries or values moved.
      if (first.pages > 1) {
        const second = await scan(read, token, limit, range);
        if (JSON.stringify(first.all) !== JSON.stringify(second.all))
          throw new PageShift('Unstable Tokenomist snapshot');
      }
      return first.all.filter(
        (e) => e.scheduledAt >= range.from && e.scheduledAt < range.to,
      );
    } catch (error) {
      if (!(error instanceof PageShift) || attempt > 0) throw error;
    }
  }
}

export async function* collect(
  request: DataRequest,
  io: CollectorIO,
): AsyncIterable<Page> {
  const params = parseParams(request.params);
  const range = bounds(request, params);
  const { from, to } = range;
  const subjects = [...new Set(request.subjects)].map((id) => {
    const token = tokens.find((t) => t.id === id);
    if (!token) throw Error('Unsupported Tokenomist tokenId');
    return token;
  });
  if (!subjects.length || request.maxRequests < subjects.length + 1)
    throw Error('Insufficient Tokenomist request budget');
  const read = transport(io, request);
  const list = await read('tokenList', {
    tokenId: subjects.map((t) => t.id).join(','),
  });
  const rows: Unlock[] = [],
    coverage: Coverage[] = [];
  const historical = request.operation === 'backfill';
  const origin = historical
    ? { provenance: 'reconstructed' as const, availableAt: from }
    : { provenance: 'observed' as const };
  for (const token of subjects) {
    const matches = list.rows
      .map(object)
      .filter((entry) => entry.id === token.id);
    const item = matches[0];
    if (matches.length !== 1 || !item || item.symbol !== token.symbol)
      throw Error('Unconfirmed Tokenomist mapping');
    const access = JSON.stringify([
      'unlock-v5',
      params.accessVersion,
      'all',
      list.limit,
      item.listedMethod ?? null,
      item.hasStandardAllocation ?? null,
    ]);
    const events = await stableWindow(read, token, list.limit, range);
    for (const event of events) rows.push({ ...event, ...origin });
    coverage.push({
      subject: token.id,
      from,
      to,
      ...origin,
      schedule: { access },
    });
  }
  request.signal.throwIfAborted();
  yield { rows, coverage, cursor: null, complete: true };
}
