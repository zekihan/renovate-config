import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { getConfig } from 'renovate/dist/config/defaults.js';
import { getManagerConfig } from 'renovate/dist/config/index.js';
import { resolveConfigPresets } from 'renovate/dist/config/presets/index.js';
import { mergeChildConfig } from 'renovate/dist/config/utils.js';
import { init } from 'renovate/dist/logger/index.js';
import { extractPackageFile } from 'renovate/dist/modules/manager/gomod/extract.js';
import { applyPackageRules } from 'renovate/dist/util/package-rules/index.js';
import { resolveRangeStrategy } from 'renovate/dist/workers/repository/process/lookup/range-strategy.js';

await init();

test('the Go preset enables and bumps both go.mod version directives', async () => {
  const preset = JSON.parse(readFileSync(new URL('../go.json', import.meta.url), 'utf8'));
  const inherited = mergeChildConfig(getConfig(), {
    packageRules: [{ matchManagers: ['gomod'], enabled: false }],
  });
  const config = getManagerConfig(mergeChildConfig(inherited, preset), 'gomod');
  const { deps } = extractPackageFile(`module example.org/project

go 1.24.0
toolchain go1.24.1

require example.org/library v1.2.3
`);

  const effectiveRules = {};
  for (const dep of deps) {
    const resolved = await applyPackageRules({ ...config, ...dep, packageFile: 'go.mod' }, 'pre-lookup');
    effectiveRules[dep.depType] = { enabled: resolved.enabled, rangeStrategy: resolveRangeStrategy(resolved) };
  }
  assert.deepEqual(effectiveRules, {
    golang: { enabled: true, rangeStrategy: 'bump' },
    toolchain: { enabled: true, rangeStrategy: 'bump' },
    require: { enabled: false, rangeStrategy: 'replace' },
  });
});

test('the Go preset groups controller-runtime with the Kubernetes monorepo', async () => {
  const preset = JSON.parse(readFileSync(new URL('../go.json', import.meta.url), 'utf8'));
  const { config: resolved } = await resolveConfigPresets({ extends: ['config:recommended'], ...preset });
  const config = getManagerConfig(mergeChildConfig(getConfig(), resolved), 'gomod');
  const deps = [
    { depName: 'k8s.io/client-go', sourceUrl: 'https://github.com/kubernetes/client-go' },
    { depName: 'sigs.k8s.io/controller-runtime', sourceUrl: 'https://github.com/kubernetes-sigs/controller-runtime' },
    { depName: 'sigs.k8s.io/yaml', sourceUrl: 'https://github.com/kubernetes-sigs/yaml' },
  ];

  const groups = {};
  for (const dep of deps) {
    const result = await applyPackageRules({
      ...config,
      ...dep,
      packageName: dep.depName,
      datasource: 'go',
      depType: 'require',
      updateType: 'minor',
      packageFile: 'go.mod',
    });
    groups[dep.depName] = result.groupName ?? null;
  }
  assert.deepEqual(groups, {
    'k8s.io/client-go': 'kubernetes monorepo',
    'sigs.k8s.io/controller-runtime': 'kubernetes monorepo',
    'sigs.k8s.io/yaml': null,
  });
});
