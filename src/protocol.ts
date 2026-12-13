import type { AiFeaturePrimitive } from '@tradejs/types';

// Structural subset until provider API v1 ships in @tradejs/types.
// The integration test checks the emitted declarations against a built host.
export type Values = Readonly<Record<string, AiFeaturePrimitive>>;
export type Range = { from: number; to: number };
export type DataRequest = Range & {
  operation: 'sync' | 'backfill';
  params: Values;
  subjects: readonly string[];
  cursor: string | null;
  maxRequests: number;
  signal: AbortSignal;
};
export interface CollectorIO {
  read(request: {
    resource: string;
    query: Readonly<Record<string, string>>;
  }): AsyncIterable<Uint8Array>;
}
type Origin = {
  subject: string;
  provenance: 'observed' | 'reconstructed';
  availableAt?: number;
};
export type Unlock = Origin & {
  kind: 'event';
  key: string;
  scheduledAt: number;
  state: 'scheduled';
  publishedAt: null;
  value: Values;
  children: readonly Values[];
};
export type Coverage = Range & Origin & { schedule: { access: string } };
export type Page = {
  rows: Unlock[];
  coverage: Coverage[];
  complete: true;
  cursor: null;
};
type Observation = (
  | { kind: 'event'; state: string; scheduledAt: number | null }
  | { kind: 'period' | 'tick' }
) & {
  subject: string;
  value: Values;
  availableAt: number;
};
export type Reader = {
  asOf: number;
  subject: string;
  rows: readonly Observation[];
};
