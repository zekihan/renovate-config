import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('the default preset enables osv.dev vulnerability alerts and keeps the fast-path settings', () => {
  const preset = JSON.parse(readFileSync(new URL('../default.json', import.meta.url), 'utf8'));

  assert.equal(preset.osvVulnerabilityAlerts, true);
  assert.deepEqual(preset.vulnerabilityAlerts, {
    enabled: true,
    schedule: [],
    updateNotScheduled: true,
    minimumReleaseAge: null,
    automerge: false,
    automergeType: 'pr',
    ignoreTests: false,
  });
});
