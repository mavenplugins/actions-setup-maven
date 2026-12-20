const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const yaml = require('js-yaml');

// Compile the TypeScript in memory so these tests exercise the source without
// changing the checked-in action bundle or making network requests.
function loadSource(filename, dependencies) {
  const sourcePath = path.join(__dirname, '..', 'src', filename);
  const source = fs.readFileSync(sourcePath, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true
    },
    fileName: sourcePath
  });
  const loadedModule = { exports: {} };
  const localRequire = name =>
    Object.hasOwn(dependencies, name) ? dependencies[name] : require(name);
  const evaluate = new Function('require', 'module', 'exports', outputText);
  evaluate(localRequire, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}

function calls(fn) {
  return fn.mock.calls.map(call => call.arguments);
}

function makeInstaller(cacheHit = '') {
  const core = { addPath: test.mock.fn() };
  const toolCache = {
    find: test.mock.fn(() => cacheHit),
    downloadTool: test.mock.fn(async () => '/downloads/maven.tar.gz'),
    extractTar: test.mock.fn(async () => '/extracted'),
    cacheDir: test.mock.fn(async () => '/tools/maven')
  };
  const installer = loadSource('installer.ts', {
    '@actions/core': core,
    '@actions/tool-cache': toolCache
  });
  return { installer, core, toolCache };
}

async function runSetup(inputs, getMaven = test.mock.fn(async () => {})) {
  const core = {
    getInput: test.mock.fn(name => inputs[name] || ''),
    setFailed: test.mock.fn()
  };
  loadSource('setup-maven.ts', {
    '@actions/core': core,
    './installer': { getMaven }
  });
  // The entry point starts an async operation without exporting its promise.
  await new Promise(resolve => setImmediate(resolve));
  return { core, getMaven };
}

test('action metadata supplies Maven Central as the default repository', () => {
  const manifest = yaml.safeLoad(fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8'));
  assert.equal(manifest.inputs['maven-repo-url'].default, 'https://repo.maven.apache.org/maven2');
});

test('setup forwards the version and configured repository to the installer', async () => {
  const { core, getMaven } = await runSetup({
    'maven-version': '3.9.9',
    'maven-repo-url': 'https://mirror.example.org/artifacts'
  });
  assert.deepEqual(calls(core.getInput), [['maven-version'], ['maven-repo-url']]);
  assert.deepEqual(calls(getMaven), [['3.9.9', 'https://mirror.example.org/artifacts']]);
  assert.equal(core.setFailed.mock.callCount(), 0);
});

test('the action defaults result in a Maven Central download', async () => {
  const manifest = yaml.safeLoad(fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8'));
  const { installer, core, toolCache } = makeInstaller();
  const setup = await runSetup({
    'maven-version': manifest.inputs['maven-version'].default,
    'maven-repo-url': manifest.inputs['maven-repo-url'].default
  }, installer.getMaven);

  assert.deepEqual(calls(toolCache.downloadTool), [[
    'https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.8.2/apache-maven-3.8.2-bin.tar.gz'
  ]]);
  assert.deepEqual(calls(core.addPath), [[path.join('/tools/maven', 'bin')]]);
  assert.equal(setup.core.setFailed.mock.callCount(), 0);
});

for (const inputs of [
  { 'maven-version': '', 'maven-repo-url': 'https://mirror.example.org' },
  { 'maven-version': '3.9.9', 'maven-repo-url': '' },
  { 'maven-version': '', 'maven-repo-url': '' }
]) {
  test(`setup skips installation when an input is missing: ${JSON.stringify(inputs)}`, async () => {
    const { core, getMaven } = await runSetup(inputs);
    assert.equal(getMaven.mock.callCount(), 0);
    assert.equal(core.setFailed.mock.callCount(), 0);
  });
}

test('setup reports installer failures', async () => {
  const getMaven = test.mock.fn(async () => {
    throw new Error('repository unavailable');
  });
  const { core } = await runSetup(
    { 'maven-version': '3.9.9', 'maven-repo-url': 'https://mirror.example.org' },
    getMaven
  );
  assert.deepEqual(calls(core.setFailed), [['repository unavailable']]);
});

for (const [version, repository] of [
  ['3.8.2', 'https://repo.maven.apache.org/maven2'],
  ['3.9.9', 'https://mirror.example.org/nested/repository']
]) {
  test(`downloads Maven ${version} from ${repository} on a cache miss`, async () => {
    const { installer, core, toolCache } = makeInstaller();
    await installer.getMaven(version, repository);

    assert.deepEqual(calls(toolCache.find), [['maven', version]]);
    assert.deepEqual(calls(toolCache.downloadTool), [[
      `${repository}/org/apache/maven/apache-maven/${version}/apache-maven-${version}-bin.tar.gz`
    ]]);
    assert.deepEqual(calls(toolCache.extractTar), [['/downloads/maven.tar.gz']]);
    assert.deepEqual(calls(toolCache.cacheDir), [[path.join('/extracted', `apache-maven-${version}`), 'maven', version]]);
    assert.deepEqual(calls(core.addPath), [[path.join('/tools/maven', 'bin')]]);
  });
}

test('a cached Maven version is used without downloading from the configured repository', async () => {
  const { installer, core, toolCache } = makeInstaller('/cached/maven');
  await installer.getMaven('3.9.9', 'https://mirror.example.org/repository');

  assert.deepEqual(calls(toolCache.find), [['maven', '3.9.9']]);
  assert.equal(toolCache.downloadTool.mock.callCount(), 0);
  assert.equal(toolCache.extractTar.mock.callCount(), 0);
  assert.equal(toolCache.cacheDir.mock.callCount(), 0);
  assert.deepEqual(calls(core.addPath), [[path.join('/cached/maven', 'bin')]]);
});

test('a download failure is propagated without extracting or changing PATH', async () => {
  const { installer, core, toolCache } = makeInstaller();
  const error = new Error('download failed');
  toolCache.downloadTool.mock.mockImplementation(async () => { throw error; });

  await assert.rejects(installer.getMaven('3.9.9', 'https://mirror.example.org'), error);
  assert.equal(toolCache.extractTar.mock.callCount(), 0);
  assert.equal(toolCache.cacheDir.mock.callCount(), 0);
  assert.equal(core.addPath.mock.callCount(), 0);
});
