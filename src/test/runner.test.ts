import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { LanguageConfig, LANGUAGES } from '../languages';
import { CodeRunner, RunCancelledError, TestCase } from '../runner';
import { nativeProcessHelper } from '../resourceUsage';

suite('Disposable submissions and scheduling', function () {
  this.timeout(15000);

  let root: string;
  let compiler: string;
  let counter: string;
  let lang: LanguageConfig;
  let runner: CodeRunner;
  const echo = 'process.stdout.write(require("node:fs").readFileSync(0, "utf8"));';
  const testCase = (input: string, expectedOutput = input): TestCase => ({
    id: input || 'empty', input, expectedOutput,
  });

  async function compileCount(): Promise<number> {
    return (await fs.readFile(counter, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length;
  }

  async function waitForFile(file: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { await fs.access(file); return; } catch { /* still starting */ }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`Timed out waiting for ${file}`);
  }

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cpjudge-runner-test-'));
    compiler = path.join(root, 'compiler.cjs');
    counter = path.join(root, 'compilations.txt');
    // A real child compiler validates and copies JavaScript into an artifact.
    // This exercises disposable compilation without requiring a toolchain.
    await fs.writeFile(compiler, `
      const fs = require('node:fs');
      const cp = require('node:child_process');
      const [source, output, counter] = process.argv.slice(2);
      fs.appendFileSync(counter, 'compile\\n');
      const check = cp.spawnSync(process.execPath, ['--check', source], { encoding: 'utf8' });
      if (check.status !== 0) { process.stderr.write(check.stderr); process.exit(check.status || 1); }
      fs.copyFileSync(source, output);
    `);
    lang = {
      id: 'test-compiled', name: 'Test compiled language', extensions: ['.js'],
      sourceFileName: original => original,
      compileCommand: (source, output) => [process.execPath, compiler, source, output, counter],
      runCommand: (_source, output) => [process.execPath, output],
    };
    runner = new CodeRunner(3000, path.join(root, 'runs'));
  });

  teardown(async () => {
    await runner.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  test('compiles once per submission and recompiles for every later run', async () => {
    const results = await runner.runAll(echo, lang, [testCase('first'), testCase('second')], 'main.js');
    assert.deepStrictEqual(results.map(result => result.status), ['AC', 'AC']);
    assert.strictEqual((await runner.runTest(echo, lang, testCase('third'), 'main.js')).status, 'AC');
    assert.strictEqual((await runner.runAll(echo, lang, [testCase('fourth')], 'main.js'))[0].status, 'AC');
    assert.strictEqual(await compileCount(), 3);
    assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
  });

  test('executes the current source and compiler arguments for each submission', async () => {
    assert.strictEqual((await runner.runTest(echo, lang, testCase('a'), 'main.js')).status, 'AC');
    const changedCode = `${echo}\n// source edit`;
    assert.strictEqual((await runner.runTest(changedCode, lang, testCase('b'), 'main.js')).status, 'AC');
    assert.strictEqual((await runner.runTest(changedCode, lang, testCase('c'), 'other.js')).status, 'AC');
    const originalCompile = lang.compileCommand!;
    const changedLang = { ...lang, compileCommand: (source: string, output: string) => [...originalCompile(source, output), '--changed-option'] };
    assert.strictEqual((await runner.runTest(changedCode, changedLang, testCase('d'), 'other.js')).status, 'AC');
    assert.strictEqual(await compileCount(), 4);
  });

  test('returns compilation errors without executing an older binary', async () => {
    assert.strictEqual((await runner.runTest(echo, lang, testCase('good'), 'main.js')).status, 'AC');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await runner.runTest('const = broken syntax;', lang, testCase(''), 'main.js');
      assert.strictEqual(result.status, 'CE');
      assert.ok(result.compileError);
      assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
    }
    assert.strictEqual(await compileCount(), 3);
  });

  test('deletes working files and binaries before a later run', async () => {
    const code = `
      const fs = require('node:fs');
      const dirty = fs.existsSync('state.txt');
      fs.writeFileSync('state.txt', 'created by this run');
      console.log(dirty ? 'dirty' : 'clean');
    `;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await runner.runTest(code, lang, testCase('', 'clean'), 'main.js');
      assert.strictEqual(result.status, 'AC', result.stdout);
      assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
    }
    assert.strictEqual(await compileCount(), 2);
  });

  test('runs empty and whitespace-only input in separate working directories', async () => {
    const code = `
      const fs = require('node:fs');
      fs.writeFileSync('test-state', '', { flag: 'wx' });
      process.stdout.write(String(fs.readFileSync(0).length));
    `;
    const results = await runner.runAll(code, lang, [testCase('', '0'), testCase('  \n', '3')], 'main.js');
    assert.deepStrictEqual(results.map(result => result.status), ['AC', 'AC']);
    assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
  });

  test('preserves the module type of .mjs submissions', async () => {
    const code = 'import { basename } from "node:path"; console.log(basename("/a/b"));';
    const result = await runner.runTest(code, LANGUAGES.javascript, testCase('', 'b'), 'main.mjs');
    assert.strictEqual(result.status, 'AC', result.stderr);
  });

  test('compares the full output up to the byte cap and distinguishes overflow from a match', async () => {
    const large = 'z'.repeat(1_000_000);
    const exact = await runner.runTest('process.stdout.write("z".repeat(1000000));', lang, testCase('', large), 'main.js');
    assert.strictEqual(exact.status, 'AC');
    assert.strictEqual(exact.stdout.length, 64 * 1024);
    assert.strictEqual(exact.outputPreviewTruncated, true);
    const exceeded = await runner.runTest('process.stdout.write("z".repeat(1000001));', lang, testCase('', large), 'main.js');
    assert.strictEqual(exceeded.status, 'RE');
    assert.strictEqual(exceeded.outputLimitExceeded, true);
  });

  test('can run again after disposal with no retained executable', async () => {
    await runner.runTest(echo, lang, testCase('first'), 'main.js');
    await runner.dispose();
    assert.strictEqual((await runner.runTest(echo, lang, testCase('second'), 'main.js')).status, 'AC');
    assert.strictEqual(await compileCount(), 2);
  });

  test('excludes a deliberately slow compilation from the reported runtime', async () => {
    const slowCompiler = path.join(root, 'slow-compiler.cjs');
    await fs.writeFile(slowCompiler, `
      setTimeout(() => require('node:fs').copyFileSync(process.argv[2], process.argv[3]), 500);
    `);
    const slowLang = { ...lang, compileCommand: (source: string, output: string) => [process.execPath, slowCompiler, source, output] };
    const started = performance.now();
    const result = await runner.runTest(echo, slowLang, testCase('hello'), 'main.js');
    const elapsed = performance.now() - started;
    assert.strictEqual(result.status, 'AC');
    assert.ok(elapsed - result.executionTimeMs >= 450, `${elapsed} ms overall, ${result.executionTimeMs} ms runtime`);
    assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
  });

  test('keeps Go build caches and telemetry inside the disposable run', async () => {
    const report = path.join(root, 'environment.json');
    const envCompiler = path.join(root, 'go-env.cjs');
    await fs.writeFile(envCompiler, `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({
        cache: process.env.GOCACHE, modules: process.env.GOMODCACHE,
        telemetry: process.env.TEST_TELEMETRY_DIR, externalCache: process.env.GOCACHEPROG,
        mode: fs.readFileSync(require('node:path').join(process.env.TEST_TELEMETRY_DIR, 'mode'), 'utf8')
      }));
      fs.copyFileSync(process.argv[2], process.argv[3]);
    `);
    const go = { ...lang, id: 'go', compileCommand: (source: string, output: string) => [process.execPath, envCompiler, source, output] };
    assert.strictEqual((await runner.runTest(echo, go, testCase('ok'), 'main.js')).status, 'AC');
    const env = JSON.parse(await fs.readFile(report, 'utf8'));
    for (const value of [env.cache, env.modules, env.telemetry]) {
      assert.ok(value.startsWith(path.join(root, 'runs')));
      await assert.rejects(fs.access(value));
    }
    assert.strictEqual(env.mode.trim(), 'off');
    assert.strictEqual(env.externalCache, '');
  });

  test('disposal waits until an active submission and its temporary files are gone', async () => {
    const started = path.join(root, 'running.txt');
    const code = `require('node:fs').writeFileSync(${JSON.stringify(started)}, 'yes'); setTimeout(() => {}, 2000);`;
    const run = runner.runTest(code, lang, testCase(''), 'main.js');
    const rejected = assert.rejects(run, RunCancelledError);
    await waitForFile(started);
    await runner.dispose();
    await rejected;
    assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
  });

  test('starts queued tests before the slowest active test finishes', async () => {
    runner.setMaxParallelism(2);
    const code = `
      const delay = Number(require('node:fs').readFileSync(0, 'utf8'));
      setTimeout(() => console.log(delay), delay);
    `;
    const progress: number[] = [];
    const cases = [testCase('700'), testCase('0'), { ...testCase('0'), id: 'third' }];
    const results = await runner.runAll(code, lang, cases, 'main.js', index => progress.push(index));
    assert.deepStrictEqual(results.map(result => result.status), ['AC', 'AC', 'AC']);
    assert.ok(progress.indexOf(2) < progress.indexOf(0), `Completion order: ${progress}`);
    assert.deepStrictEqual(results.map(result => result.testCase.id), cases.map(item => item.id));
  });

  test('cancels an active submission and compiles the replacement independently', async () => {
    const started = path.join(root, 'started.txt');
    const code = `
      const input = require('node:fs').readFileSync(0, 'utf8');
      require('node:fs').writeFileSync(${JSON.stringify(started)}, 'started');
      setTimeout(() => process.stdout.write(input), input === 'slow' ? 2000 : 0);
    `;
    const previous = runner.runAll(code, lang, [testCase('slow')], 'main.js');
    await waitForFile(started);
    const next = await runner.runTest(code, lang, testCase('fast'), 'main.js');
    await previous;
    assert.strictEqual(next.status, 'AC', next.stderr);
    assert.strictEqual(await compileCount(), 2);
  });

  test('does not start another queued test after cancellation', async () => {
    runner.setMaxParallelism(1);
    const completed: number[] = [];
    await runner.runAll(echo, lang, [testCase('first'), testCase('second')], 'main.js', index => {
      completed.push(index);
      runner.cancel();
    });
    assert.deepStrictEqual(completed, [0]);
  });

  test('stops other workers and removes artifacts if reporting a result fails', async () => {
    runner.setMaxParallelism(2);
    const code = 'const n = Number(require("node:fs").readFileSync(0, "utf8")); setTimeout(() => console.log(n), n);';
    await assert.rejects(runner.runAll(code, lang, [testCase('0'), testCase('2000')], 'main.js', () => {
      throw new Error('Reporting failed');
    }), /Reporting failed/);
    assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
  });

  test('reports single-test cancellation without returning a stale verdict', async () => {
    const started = path.join(root, 'started.txt');
    const code = `
      require('node:fs').writeFileSync(${JSON.stringify(started)}, 'started');
      setTimeout(() => console.log('done'), 2000);
    `;
    const result = runner.runTest(code, lang, testCase('', 'done'), 'main.js');
    const cancelled = assert.rejects(result, RunCancelledError);
    await waitForFile(started);
    runner.cancel();
    await cancelled;
  });

  test('preserves runtime error, wrong answer, and timeout verdicts', async () => {
    assert.strictEqual((await runner.runTest('process.exit(7);', lang, testCase(''), 'main.js')).status, 'RE');
    assert.strictEqual((await runner.runTest(echo, lang, testCase('actual', 'expected'), 'main.js')).status, 'WA');
    runner.setTimeLimit(100);
    assert.strictEqual((await runner.runTest('while (true) {}', lang, testCase(''), 'main.js')).status, 'TLE');
  });

  test('continues enforcing the memory limit', async function () {
    if (!['darwin', 'linux', 'win32'].includes(process.platform)) { this.skip(); }
    if (process.platform === 'darwin' && !await nativeProcessHelper()) {
      const probe = spawnSync('ps', ['-o', 'rss=', '-p', String(process.pid)]);
      if (probe.error || probe.status !== 0) { this.skip(); }
    }
    runner.setMemoryLimit(16 * 1024 * 1024);
    const code = 'const memory = Buffer.alloc(64 * 1024 * 1024, 1); setTimeout(() => console.log(memory[0]), 2000);';
    const result = await runner.runTest(code, lang, testCase('', '1'), 'main.js');
    assert.strictEqual(result.status, 'MLE', result.stderr);
  });

  test('does not prepare an empty suite', async () => {
    assert.deepStrictEqual(await runner.runAll(echo, lang, [], 'main.js'), []);
    assert.strictEqual(await compileCount(), 0);
  });
});
