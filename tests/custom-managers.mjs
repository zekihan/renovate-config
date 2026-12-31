import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const binary = process.env.PATH.split(delimiter).map(p => join(p, 'renovate')).find(existsSync);
assert.ok(binary, 'Run through the pinned Renovate npm package');
const packageRoot = dirname(dirname(realpathSync(binary)));
const require = createRequire(join(packageRoot, 'package.json'));
const JSON5 = require('json5');
const YAML = require('yaml');
const { init } = await import(pathToFileURL(join(packageRoot, 'dist/logger/index.js')).href);
await init();
const { regexEngineStatus } = await import(pathToFileURL(join(packageRoot, 'dist/util/regex.js')).href);
assert.equal(regexEngineStatus.type, 'available', 'These regressions require Renovate\'s native RE2 engine');
const { extractPackageFile } = await import(pathToFileURL(join(packageRoot, 'dist/modules/manager/custom/regex/index.js')).href);
const [annotations, urls, goTools] = JSON5.parse(readFileSync('custom-managers.json5', 'utf8')).customManagers;
const failures = [];

// Exercise Renovate's regex engine and templates, without any datasource lookup.
for (const placement of ['inline', 'newline']) {
  for (const quote of ['', '"', "'"]) {
    for (const eol of ['\n', '\r\n']) {
      for (const ending of ['', eol, `  ${eol}`, '\t']) {
        const value = `${quote}v1.2.3${quote}`;
        const annotation = '# renovate: depName=example/tool datasource=github-tags versioning=semver extractVersion=^v(?<version>.*)$';
        const content = (placement === 'inline'
          ? `  version: ${value} ${annotation}`
          : `  ${annotation}${eol}  version: ${value}`) + ending;
        const label = JSON.stringify({ placement, quote, eol, ending });
        try {
          assert.equal(YAML.parse(content).version, 'v1.2.3', label);
          const deps = extractPackageFile(content, 'fixture.yaml', annotations)?.deps;
          assert.equal(deps?.length, 1, label);
          assert.equal(deps[0].currentValue, 'v1.2.3', label);
          assert.equal(deps[0].depName, 'example/tool', label);
          assert.equal(deps[0].datasource, 'github-tags', label);
          assert.equal(deps[0].versioning, 'semver', label);
          assert.equal(deps[0].extractVersion, '^v(?<version>.*)$', label);
        } catch (error) {
          failures.push(`${label}: ${error.message}`);
        }
      }
    }
  }
}

// Spacing between annotation fields must preserve the explicit datasource and templates.
{
  const depName = 'registry.example:5000/team/tool';
  const versioning = String.raw`regex:^(?<major>\d+)\.(?<minor>\d+)-alpine$`;
  const extractVersion = '^v(?<version>.*)$';
  const fields = [`depName=${depName}`, 'datasource=docker', `versioning=${versioning}`, `extractVersion=${extractVersion}`];
  for (const separator of ['  ', '\t']) {
    const annotation = `# renovate: ${fields.join(separator)}`;
    for (const content of [
      `tag: "v1.2-alpine" ${annotation}\n`,
      `${annotation}${separator}\r\ntag: "v1.2-alpine"\r\n`,
    ]) {
      const label = JSON.stringify(content);
      try {
        assert.equal(YAML.parse(content).tag, 'v1.2-alpine', label);
        const deps = extractPackageFile(content, 'fixture.yaml', annotations)?.deps;
        assert.deepEqual(deps?.map(d => [d.depName, d.currentValue, d.datasource, d.versioning, d.extractVersion]), [
          [depName, 'v1.2-alpine', 'docker', versioning, extractVersion],
        ], label);
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
      }
    }
  }
}

// YAML allows horizontal whitespace after a mapping colon and before a comment.
// Aligned values and comments must not silently drop annotated dependencies.
for (const placement of ['inline', 'newline']) {
  for (const afterColon of [' ', '    ', '\t']) {
    for (const beforeComment of (placement === 'inline' ? [' ', '   ', '\t'] : [''])) {
      for (const quote of ['', '"', "'"]) {
        const annotation = '# renovate: depName=example/aligned';
        const mapping = `version:${afterColon}${quote}v1.2.3${quote}`;
        const content = placement === 'inline'
          ? `${mapping}${beforeComment}${annotation}\n`
          : `${annotation}\n${mapping}\n`;
        const label = JSON.stringify({ placement, afterColon, beforeComment, quote });
        try {
          assert.equal(YAML.parse(content).version, 'v1.2.3', label);
          const deps = extractPackageFile(content, 'fixture.yaml', annotations)?.deps;
          assert.deepEqual(deps?.map(d => [d.depName, d.currentValue]), [
            ['example/aligned', 'v1.2.3'],
          ], label);
        } catch (error) {
          failures.push(`${label}: ${error.message}`);
        }
      }
    }
  }
}

// A preceding annotation also applies to mappings that start a YAML sequence
// item, as commonly used for lists of tools or manifests.
for (const eol of ['\n', '\r\n']) {
  for (const quote of ['', '"', "'"]) {
    for (const markerSpace of [' ', '   ']) {
      const content = `tools:${eol}  # renovate: depName=example/tool${eol}  -${markerSpace}version: ${quote}v1.2.3${quote}${eol}`;
      const label = JSON.stringify({ eol, quote, markerSpace });
      try {
        assert.equal(YAML.parse(content).tools[0].version, 'v1.2.3', label);
        const deps = extractPackageFile(content, 'fixture.yaml', annotations)?.deps;
        assert.deepEqual(deps?.map(d => [d.depName, d.currentValue]), [
          ['example/tool', 'v1.2.3'],
        ], label);
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
      }
    }
  }
}

// Exercise Renovate's actual replacement and re-extraction in a disposable
// directory. Updating the first item must preserve the neighboring dependency.
const { GlobalConfig } = await import(pathToFileURL(join(packageRoot, 'dist/config/global.js')).href);
const { doAutoReplace } = await import(pathToFileURL(join(packageRoot, 'dist/workers/repository/update/branch/auto-replace.js')).href);
const localDir = await mkdtemp(join(tmpdir(), 'renovate-list-'));
GlobalConfig.set({ localDir });
try {
  const content = 'tools:\n  # renovate: depName=example/one\n  - version: "v1.2.3"\n  # renovate: depName=example/two\n  - version: "v1.2.3"\n';
  const deps = extractPackageFile(content, 'fixture.yaml', annotations)?.deps;
  assert.equal(deps?.length, 2);
  const updated = await doAutoReplace({
    ...annotations,
    ...deps[0],
    manager: 'regex',
    packageFile: 'fixture.yaml',
    depIndex: 0,
    newValue: 'v1.2.4',
    autoReplaceGlobalMatch: true,
  }, content, false);
  assert.equal(updated, content.replace('- version: "v1.2.3"', '- version: "v1.2.4"'));
  assert.deepEqual(YAML.parse(updated).tools, [{ version: 'v1.2.4' }, { version: 'v1.2.3' }]);

  const commented = [
    '# renovate: depName=example/commented',
    'version: v1.2.3 # v1.2.3 is deployed elsewhere',
    '---',
    '# renovate: depName=example/preceding',
    'version: "v1.2.3" # renovate: depName=example/inline',
    '---',
    '# renovate: depName=example/quoted',
    "version: 'v1.2.3'\t# pinned",
  ].join('\r\n');
  assert.deepEqual(YAML.parseAllDocuments(commented).map(doc => doc.toJSON()), [
    { version: 'v1.2.3' },
    { version: 'v1.2.3' },
    { version: 'v1.2.3' },
  ]);
  const commentedDeps = extractPackageFile(commented, 'fixture.yaml', annotations)?.deps;
  assert.deepEqual(commentedDeps?.map(d => [d.depName, d.currentValue]), [
    ['example/inline', 'v1.2.3'],
    ['example/commented', 'v1.2.3'],
    ['example/quoted', 'v1.2.3'],
  ]);
  const updatedCommented = await doAutoReplace({
    ...annotations,
    ...commentedDeps[1],
    manager: 'regex',
    packageFile: 'fixture.yaml',
    depIndex: 1,
    newValue: 'v1.2.4',
    autoReplaceGlobalMatch: true,
  }, commented, false);
  assert.equal(updatedCommented, commented.replace('version: v1.2.3 #', 'version: v1.2.4 #'));

  const asset = 'https://github.com/example/one/releases/download/v1.2.3/linux,amd64-v1.2.3.tar.gz';
  const neighbor = 'https://github.com/example/two/releases/download/v1.2.3/two.tar.gz';
  const list = `urls: ["${asset}","${neighbor}"]\n`;
  const [release] = extractPackageFile(list, 'fixture.yaml', urls).deps;
  const updatedList = await doAutoReplace({
    ...urls,
    ...release,
    manager: 'regex',
    packageFile: 'fixture.yaml',
    depIndex: 0,
    newValue: 'v1.2.4',
    autoReplaceGlobalMatch: true,
  }, list, false);
  assert.deepEqual(YAML.parse(updatedList).urls, [asset.replaceAll('v1.2.3', 'v1.2.4'), neighbor]);
} finally {
  GlobalConfig.reset();
  await rm(localDir, { recursive: true, force: true });
}

// Whitespace tolerance must not let a match take a value or annotation
// from a different line.
for (const content of [
  '# renovate: depName=example/tool\nversion:\n  v1.2.3\n',
  '# renovate: depName=example/tool\n- version:\n    v1.2.3\n',
  '# renovate: depName=example/tool\n-\n  version: v1.2.3\n',
  'version: v1.2.3\n# renovate: depName=example/tool\n',
]) {
  assert.equal(extractPackageFile(content, 'fixture.yaml', annotations), null);
}

// Defaults and adjacent dependencies must remain independent.
const adjacent = '# renovate: depName=example/one\nversion: v1.2.3\n# renovate: depName=example/two\nversion: "v2.3.4"\n';
const deps = extractPackageFile(adjacent, 'fixture.yaml', annotations).deps;
assert.deepEqual(deps.map(d => [d.depName, d.currentValue, d.datasource, d.versioning]), [
  ['example/one', 'v1.2.3', 'github-releases', 'semver'],
  ['example/two', 'v2.3.4', 'github-releases', 'semver'],
]);
for (const url of [
  'https://github.com/example/tool/releases/download/v1.2.3/tool.tar.gz',
  'https://raw.githubusercontent.com/example/tool/v1.2.3/config.yaml',
]) {
  const [dep] = extractPackageFile(`url: "${url}"\n`, 'fixture.yaml', urls).deps;
  assert.equal(dep.depName, 'example/tool');
  assert.equal(dep.currentValue, 'v1.2.3');
}
// Compact YAML flow sequences must extract every URL independently. Otherwise a
// match swallows the next quoted URL and Renovate never tracks that dependency.
for (const host of ['release', 'raw']) {
  const makeUrl = (name, version) => host === 'release'
    ? `https://github.com/example/${name}/releases/download/${version}/${name}-${version}.tar.gz`
    : `https://raw.githubusercontent.com/example/${name}/${version}/config.yaml`;
  const first = makeUrl('one', 'v1.2.3');
  const second = makeUrl('two', 'v1.2.3');
  for (const quote of ['', '"', "'"]) {
    for (const separator of [',', ', ']) {
      const content = `urls: [${quote}${first}${quote}${separator}${quote}${second}${quote}]\n`;
      const label = JSON.stringify({ host, quote, separator });
      try {
        assert.deepEqual(YAML.parse(content).urls, [first, second], label);
        const deps = extractPackageFile(content, 'fixture.yaml', urls)?.deps;
        assert.deepEqual(deps?.map(d => [d.depName, d.currentValue]), [
          ['example/one', 'v1.2.3'],
          ['example/two', 'v1.2.3'],
        ], label);
        // Keep versioned asset filenames in the replacement without list delimiters.
        assert.deepEqual(deps.map(d => d.replaceString), [first, second], label);
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
      }
    }
  }
  const unversioned = host === 'release'
    ? 'https://github.com/example/one'
    : 'https://raw.githubusercontent.com/example/one/main/config.yaml';
  const mixed = `urls: ["${unversioned}","${second}"]\n`;
  assert.deepEqual(YAML.parse(mixed).urls, [unversioned, second]);
  const deps = extractPackageFile(mixed, 'fixture.yaml', urls)?.deps;
  assert.deepEqual(deps?.map(d => [d.depName, d.currentValue, d.replaceString]), [
    ['example/two', 'v1.2.3', second],
  ]);
}
assert.equal(extractPackageFile(
  'url: https://raw.githubusercontent.com/example/tool/main/v1.2.3/config.yaml\n', 'fixture.yaml', urls,
), null);
// Go commands in workflows and Makefiles must expose separately pinned tools.
for (const content of [
  'run: go run golang.org/x/vuln/cmd/govulncheck@v1.9.0 ./...\n',
  'run: "go run golang.org/x/vuln/cmd/govulncheck@v1.9.0 ./..."\n',
  "run: 'go install honnef.co/go/tools/cmd/staticcheck@v0.6.1'\n",
  '\tgo install honnef.co/go/tools/cmd/staticcheck@v0.6.1\n',
  '\t@go install honnef.co/go/tools/cmd/staticcheck@v0.6.1\n',
  'go run example.com/tool@v1.2.3-rc.1 && go install example.org/other@v2.0.0+incompatible\n',
]) {
  const packageFile = content.startsWith('\t') ? 'Makefile' : 'fixture.yaml';
  const deps = extractPackageFile(content, packageFile, goTools)?.deps;
  const expected = content.includes('govulncheck')
    ? [['golang.org/x/vuln/cmd/govulncheck', 'v1.9.0', 'go']]
    : content.includes('staticcheck')
      ? [['honnef.co/go/tools/cmd/staticcheck', 'v0.6.1', 'go']]
      : [['example.com/tool', 'v1.2.3-rc.1', 'go'], ['example.org/other', 'v2.0.0+incompatible', 'go']];
  assert.deepEqual(deps?.map(d => [d.depName, d.currentValue, d.datasource]), expected, content);
}
assert.equal(extractPackageFile('go run example.com/tool@latest\n', 'Makefile', goTools), null);
assert.equal(extractPackageFile('run: cargo run example.com/tool@v1.2.3\n', 'fixture.yaml', goTools), null);
assert.deepEqual(failures, []);
console.log('Custom manager extraction tests passed');
