export const day = 86400000;
export const subject = 'arbitrum';
export const token = {
  id: subject,
  symbol: 'ARB',
  name: 'Arbitrum',
  listedMethod: 'INTERNAL',
  hasStandardAllocation: true,
};
export function unlock(at, amount = 100, price = 10) {
  const unlockDate = new Date(at).toISOString();
  const part = (allocationName, standardAllocationName, weight) => ({
    allocationName,
    standardAllocationName,
    unlockDate,
    cliffAmount: amount * weight,
    referencePrice: price,
    cliffValue: price * amount * weight,
    unlockPrecision: 'day',
  });
  return {
    unlockDate,
    tokenName: 'Arbitrum',
    tokenSymbol: 'ARB',
    listedMethod: 'INTERNAL',
    dataSource: 'Whitepaper',
    latestUpdateDate: '2026-03-01T10:00:00Z',
    cliffUnlocks: {
      cliffAmount: amount,
      cliffValue: amount * price,
      valueToMarketCap: price / 5,
      allocationBreakdown: [
        part('Contributors', 'Founder / Team', 0.2),
        part('Seed', 'Private Investors', 0.3),
        part('Treasury', 'Reserve', 0.5),
      ],
    },
  };
}
export function response(data, page = 1, total = data.length, limit = 1000) {
  return {
    status: true,
    metadata: {
      page,
      pageSize: 50,
      total,
      totalPages: Math.ceil(total / 50),
      credit: { used: 1, limit },
    },
    data,
  };
}
