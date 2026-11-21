import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { nativeMemoryAvailable, nativeProcessHelper, parsePeakMemory, parseProcessAccounting, resourceUsageArgs } from '../resourceUsage';
import { CodeRunner } from '../runner';
import { LANGUAGES } from '../languages';
import { sortingCases, sortingSources } from './fixtures';

suite('Peak memory accounting', function () {
  this.timeout(20000);

  test('converts the OS-specific peak RSS units', () => {
    assert.strictEqual(parsePeakMemory('  2097152  maximum resident set size\n', 'darwin'), 2097152);
    assert.strictEqual(parsePeakMemory('CPJUDGE_MAX_RSS_KB=2048\n', 'linux'), 2097152);
    assert.strictEqual(parsePeakMemory('0 maximum resident set size', 'darwin'), null);
    assert.strictEqual(parsePeakMemory('not a measurement', 'linux'), null);
    assert.strictEqual(parsePeakMemory('999999999999999999999 maximum resident set size', 'darwin'), null);
    assert.strictEqual(resourceUsageArgs('file', 'win32'), undefined);
  });

  test('reports peak memory after fast C++ programs exit across fresh submissions', async function () {
    if (!await nativeProcessHelper() && !await nativeMemoryAvailable()) { this.skip(); }
    const runner = new CodeRunner();
    runner.setMemoryLimit(256 * 1024 * 1024);
    try {
      const cases = sortingCases();
      for (let round = 0; round < 2; round++) {
        const results = await runner.runAll(sortingSources.cpp, LANGUAGES.cpp, cases, 'Sort.cpp');
        assert.strictEqual(results.length, 6);
        for (const result of results) {
          assert.strictEqual(result.status, 'AC', result.stderr);
          assert.strictEqual(result.memoryIsPeak, true);
          assert.ok(result.memoryKb !== null && result.memoryKb > 0);
          assert.strictEqual(result.stderr, '', 'Accounting output must not leak into program stderr');
        }
      }
    } finally { await runner.dispose(); }
  });

  test('detects a brief allocation that exceeds the limit even between polls', async function () {
    if (!await nativeProcessHelper() && !await nativeMemoryAvailable()) { this.skip(); }
    const runner = new CodeRunner();
    runner.setMemoryLimit(16 * 1024 * 1024);
    try {
      const result = await runner.runTest(
        'const memory = Buffer.alloc(64 * 1024 * 1024, 1); console.log(memory[0]);',
        { ...LANGUAGES.javascript, runCommand: source => [process.execPath, source] },
        { id: 'brief-allocation', input: '', expectedOutput: '1' }, 'main.js'
      );
      assert.strictEqual(result.status, 'MLE');
      assert.ok(result.memoryKb !== null && result.memoryKb > 16 * 1024);
    } finally { await runner.dispose(); }
  });

  test('keeps stdout, stderr, and exit codes separate from resource statistics', async function () {
    if (!await nativeProcessHelper() && !await nativeMemoryAvailable()) { this.skip(); }
    const runner = new CodeRunner();
    runner.setMemoryLimit(256 * 1024 * 1024);
    try {
      const result = await runner.runTest(
        'process.stdout.write("output"); process.stderr.write("diagnostic"); process.exit(7);',
        { ...LANGUAGES.javascript, runCommand: source => [process.execPath, source] },
        { id: 'error', input: '', expectedOutput: 'output' }, 'main.js'
      );
      assert.strictEqual(result.status, 'RE');
      assert.strictEqual(result.exitCode, 7);
      assert.strictEqual(result.stdout, 'output');
      assert.strictEqual(result.stderr, 'diagnostic');
      assert.strictEqual(result.memoryIsPeak, true);
    } finally { await runner.dispose(); }
  });

  test('a timeout terminates the timed child and its descendants', async function () {
    if (!await nativeProcessHelper() && !await nativeMemoryAvailable()) { this.skip(); }
    const runner = new CodeRunner();
    runner.setTimeLimit(300);
    runner.setMemoryLimit(256 * 1024 * 1024);
    try {
      const result = await runner.runTest(`
        require('node:child_process').spawn(process.execPath,
          ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
        setInterval(() => {}, 1000);
      `, { ...LANGUAGES.javascript, runCommand: source => [process.execPath, source] },
      { id: 'timeout', input: '', expectedOutput: '' }, 'main.js');
      assert.strictEqual(result.status, 'TLE');
    } finally { await runner.dispose(); }
  });
  test('validates process accounting without accepting malformed CPU times', () => {
    const valid = { event: 'exit', cpuTimeMs: 1.234, wallTimeMs: 53.21,
      peakMemoryBytes: 1048576, exitCode: 0, cpuExceeded: false };
    assert.deepStrictEqual(parseProcessAccounting(JSON.stringify(valid)), valid);
    assert.strictEqual(parseProcessAccounting(JSON.stringify({ ...valid, cpuTimeMs: -1 })), undefined);
    assert.strictEqual(parseProcessAccounting(JSON.stringify({ ...valid, cpuTimeMs: '1' })), undefined);
    assert.strictEqual(parseProcessAccounting('not JSON'), undefined);
  });

  test('reports child CPU separately from time spent sleeping', async function () {
    if (!await nativeProcessHelper()) { this.skip(); }
    const runner = new CodeRunner(1000);
    try {
      const result = await runner.runTest('setTimeout(() => console.log("done"), 400);',
        { ...LANGUAGES.javascript, runCommand: source => [process.execPath, source] },
        { id: 'sleep', input: '', expectedOutput: 'done' }, 'main.js');
      assert.strictEqual(result.status, 'AC', result.stderr);
      assert.strictEqual(result.timingMode, 'cpu');
      assert.ok(result.wallTimeMs !== undefined && result.wallTimeMs >= 350);
      assert.ok(result.wallTimeMs - result.executionTimeMs >= 300,
        `${result.executionTimeMs} ms CPU versus ${result.wallTimeMs} ms elapsed`);
    } finally { await runner.dispose(); }
  });

  test('enforces CPU budgets and reports measured CPU rather than the configured limit', async function () {
    if (!await nativeProcessHelper()) { this.skip(); }
    const runner = new CodeRunner(100);
    try {
      const result = await runner.runTest('while (true) {}',
        { ...LANGUAGES.javascript, runCommand: source => [process.execPath, source] },
        { id: 'busy', input: '', expectedOutput: '' }, 'main.js');
      assert.strictEqual(result.status, 'TLE');
      assert.strictEqual(result.timingMode, 'cpu');
      assert.strictEqual(result.timeLimitKind, 'cpu');
      assert.ok(result.executionTimeMs >= 100);
      assert.ok(result.executionTimeMs < 500,
        `100 ms CPU budget overshot to ${result.executionTimeMs} ms`);
      assert.ok(result.wallTimeMs !== undefined && result.wallTimeMs > 0);
    } finally { await runner.dispose(); }
  });

  test('keeps compiler CPU out of the submitted-process measurement', async function () {
    if (!await nativeProcessHelper()) { this.skip(); }
    const os = await import('node:os');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cpjudge-compiler-cpu-'));
    const compiler = path.join(dir, 'compiler.cjs');
    const report = path.join(dir, 'compiler-cpu.txt');
    const runner = new CodeRunner(3000, path.join(dir, 'runs'));
    try {
      await fs.writeFile(compiler, `
        const fs = require('node:fs');
        const started = process.cpuUsage();
        for (;;) {
          const used = process.cpuUsage(started);
          if (used.user + used.system >= 500000) break;
        }
        fs.copyFileSync(process.argv[2], process.argv[3]);
        const used = process.cpuUsage();
        fs.writeFileSync(${JSON.stringify(report)}, String((used.user + used.system) / 1000));
      `);
      const lang = { ...LANGUAGES.javascript,
        compileCommand: (source: string, output: string) => [process.execPath, compiler, source, output],
        runCommand: (_source: string, output: string) => [process.execPath, output] };
      const result = await runner.runTest('console.log("ok");', lang,
        { id: 'compiler-cpu', input: '', expectedOutput: 'ok' }, 'main.js');
      assert.strictEqual(result.status, 'AC', result.stderr);
      assert.strictEqual(result.timingMode, 'cpu');
      const compilerCpu = Number(await fs.readFile(report, 'utf8'));
      assert.ok(compilerCpu >= 500);
      assert.ok(result.executionTimeMs < compilerCpu,
        `${result.executionTimeMs} ms submitted CPU; ${compilerCpu} ms compiler CPU`);
      assert.deepStrictEqual(await fs.readdir(path.join(dir, 'runs')), []);
    } finally {
      await runner.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

});
