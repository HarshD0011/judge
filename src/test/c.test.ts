import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectLanguage, detectLanguageFromId, LANGUAGES } from '../languages';
import { CodeRunner, TestResult } from '../runner';
import { nativeProcessHelper } from '../resourceUsage';
import { sortingCases, sortingSources } from './fixtures';

suite('C language detection', () => {
  test('recognises C files and editor mode independently of C++', () => {
    assert.strictEqual(detectLanguage('contest/my solution.c')?.id, 'c');
    assert.strictEqual(detectLanguage('MAIN.C')?.id, 'c');
    assert.strictEqual(detectLanguageFromId('c')?.id, 'c');
    assert.strictEqual(detectLanguage('main.cpp')?.id, 'cpp');
    assert.strictEqual(detectLanguageFromId('cpp')?.id, 'cpp');
  });
});

suite('C runner (requires gcc on PATH)', function () {
  this.timeout(20000);
  let root: string;
  let runner: CodeRunner;

  suiteSetup(function () {
    const probe = spawnSync('gcc', ['--version'], { timeout: 5000 });
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') { this.skip(); }
    assert.ifError(probe.error);
    assert.strictEqual(probe.status, 0, probe.stderr?.toString());
  });

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cpjudge-c-test-'));
    runner = new CodeRunner(3000, root);
    runner.setMemoryLimit(256 * 1024 * 1024);
  });

  teardown(async () => {
    await runner.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  test('compiles C17 features and links the math library for a single test', async () => {
    const code = `
      #include <math.h>
      #include <stdio.h>
      _Static_assert(__STDC_VERSION__ >= 201710L, "C17 required");
      int main(void) {
        double value;
        if (scanf("%lf", &value) != 1) return 1;
        printf("%d %.0f\\n", _Generic(value, double: 17, default: 0), sqrt(value));
        return 0;
      }
    `;
    const result = await runner.runTest(code, LANGUAGES.c,
      { id: 'c17', input: '81\n', expectedOutput: '17 9' }, 'round 1.c');
    assert.strictEqual(result.status, 'AC', result.compileError ?? result.stderr);
    assert.strictEqual(result.exitCode, 0);
    assert.deepStrictEqual(await fs.readdir(root), []);
  });

  test('judges fresh sorting submissions with runtime stats and deletes artifacts', async () => {
    const cases = sortingCases();
    cases.push({ id: 'integer-extremes', input: '4\n2147483647 -2147483648 0 -1\n',
      expectedOutput: '-2147483648 -1 0 2147483647' });
    const native = await nativeProcessHelper();
    for (let round = 0; round < 2; round++) {
      const progress = new Map<number, TestResult>();
      const results = await runner.runAll(sortingSources.c, LANGUAGES.c, cases, 'Sort.c',
        (index, result) => progress.set(index, result));
      assert.strictEqual(results.length, cases.length);
      assert.strictEqual(progress.size, cases.length);
      results.forEach((result, index) => {
        assert.strictEqual(result.status, 'AC', result.compileError ?? result.stderr);
        assert.strictEqual(progress.get(index), result);
        if (native) {
          assert.strictEqual(result.timingMode, 'cpu');
          assert.ok(Number.isFinite(result.executionTimeMs) && result.executionTimeMs >= 0);
          assert.strictEqual(result.memoryIsPeak, true);
          assert.ok(result.memoryKb !== null && result.memoryKb > 0);
        }
      });
      assert.deepStrictEqual(await fs.readdir(root), []);
    }
  });

  test('returns C compiler diagnostics without a runtime or retained files', async () => {
    const result = await runner.runTest('int main(void) { return missing_value; }', LANGUAGES.c,
      { id: 'invalid', input: '', expectedOutput: '' }, 'main.c');
    assert.strictEqual(result.status, 'CE');
    assert.match(result.compileError ?? '', /missing_value/);
    assert.strictEqual(result.executionTimeMs, 0);
    assert.strictEqual(result.stdout, '');
    assert.deepStrictEqual(await fs.readdir(root), []);
  });

  test('reports compilation failure for every test in Run All', async () => {
    const cases = [{ id: 'first', input: '1', expectedOutput: '1' },
      { id: 'second', input: '2', expectedOutput: '2' }];
    const progress: TestResult[] = [];
    const results = await runner.runAll('int main(void) { return missing_value; }', LANGUAGES.c,
      cases, 'main.c', (_index, result) => progress.push(result));
    assert.deepStrictEqual(results.map(result => result.status), ['CE', 'CE']);
    assert.deepStrictEqual(progress, results);
    assert.deepStrictEqual(await fs.readdir(root), []);
  });
});
