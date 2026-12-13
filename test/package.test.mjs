import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as esm from '@tradejs/plugin-tokenomist';

const manifest = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

test('provides the same public provider in ESM and CommonJS', () => {
  const cjs = createRequire(import.meta.url)(manifest.name);
  for (const api of [esm, cjs]) {
    assert.equal(api.dataProviderEntries.length, 1);
    const [entry] = api.dataProviderEntries;
    assert.equal(entry.apiVersion, 1);
    assert.equal(manifest.name, '@tradejs/plugin-' + entry.id);
    assert.deepEqual(
      entry.datasets.map((d) => d.id),
      api.observeInputs.map((i) => i.dataset),
    );
    assert.equal(typeof api.planCollection, 'function');
  }
  assert.deepEqual(cjs.observeInputs, esm.observeInputs);
});

test('keeps TradeJS packages on the host with matching development versions', () => {
  const tradejs = (deps) =>
    Object.keys(deps ?? {})
      .filter((k) => k.startsWith('@tradejs/'))
      .sort();
  assert.deepEqual(tradejs(manifest.dependencies), []);
  const peers = tradejs(manifest.peerDependencies);
  assert.ok(peers.includes('@tradejs/types'));
  assert.deepEqual(tradejs(manifest.devDependencies), peers);
  for (const name of peers) {
    const version = manifest.peerDependencies[name];
    assert.match(version, /^\^\d+\.\d+\.\d+/);
    assert.equal(manifest.devDependencies[name], version);
  }
  assert.equal(manifest.publishConfig.access, 'public');
  assert.equal(manifest.publishConfig.provenance, true);
});
