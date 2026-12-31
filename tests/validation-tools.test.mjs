import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { init } from 'renovate/dist/logger/index.js';
import { LocalFs } from 'renovate/dist/modules/platform/local/scm.js';
import { getCustomEnv, setCustomEnv } from 'renovate/dist/util/env.js';

await init();
const fromRenovate = createRequire(import.meta.resolve('renovate/package.json'));

test('the validation tools resolve the versions tracked in devDependencies', () => {
  const { devDependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const fromCache = createRequire(fromRenovate.resolve('cacache'));
  const fromEditorConfig = createRequire(fromRenovate.resolve('editorconfig'));
  for (const load of [fromRenovate, fromCache]) {
    assert.equal(load('glob/package.json').version, devDependencies.glob);
  }
  for (const load of [fromRenovate, fromEditorConfig]) {
    assert.equal(load('minimatch/package.json').version, devDependencies.minimatch);
  }
});

test('Renovate can discover files with glob when Git is unavailable', async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), 'renovate-files-'));
  mkdirSync(join(fixture.path, '.github'));
  writeFileSync(join(fixture.path, '.github', 'renovate.json'), '{}');
  const cwd = process.cwd();
  const env = getCustomEnv();
  try {
    process.chdir(fixture.path);
    setCustomEnv({ PATH: fixture.path });
    assert.deepEqual(await new LocalFs().getFileList(), ['.github/renovate.json']);
  } finally {
    process.chdir(cwd);
    setCustomEnv(env);
  }
});

test('cacache can find, verify and clear cached content with glob', async () => {
  const cacache = fromRenovate('cacache');
  using cache = mkdtempDisposableSync(join(tmpdir(), 'renovate-cache-'));
  const integrity = await cacache.put(cache.path, 'fixture', 'content');
  const stats = await cacache.verify(cache.path, { concurrency: 1 });
  assert.equal(stats.verifiedContent, 1);
  await cacache.rm.all(cache.path);
  assert.equal(await cacache.get.info(cache.path, 'fixture'), null);
  assert.equal(await cacache.get.hasContent(cache.path, integrity), false);
});

test('editorconfig applies minimatch patterns to nested files', () => {
  const editorconfig = fromRenovate('editorconfig');
  using fixture = mkdtempDisposableSync(join(tmpdir(), 'renovate-editorconfig-'));
  writeFileSync(join(fixture.path, '.editorconfig'), 'root = true\n[*.{yml,yaml}]\nindent_size = 2\n');
  const config = editorconfig.parseSync(join(fixture.path, 'charts', 'values.yaml'), { root: fixture.path });
  assert.equal(config.indent_size, 2);
});
