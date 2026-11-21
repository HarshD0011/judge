import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { detectLanguage, detectLanguageFromId, LANGUAGES } from '../languages';
import { CodeRunner } from '../runner';
import { sortingCases, sortingSources } from './fixtures';

suite('Go language detection', () => {
  test('recognises Go source files and the editor language mode', () => {
    assert.strictEqual(detectLanguage('contest/main.go')?.id, 'go');
    assert.strictEqual(detectLanguage('MAIN.GO')?.id, 'go');
    assert.strictEqual(detectLanguageFromId('go')?.id, 'go');
  });
});

suite('Go runner (requires go on PATH)', function () {
  this.timeout(120000);
  let runner: CodeRunner;

  suiteSetup(function () {
    const probe = spawnSync('go', ['version'], { timeout: 5000 });
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') { this.skip(); }
    assert.ifError(probe.error);
    assert.strictEqual(probe.status, 0, probe.stderr?.toString());
    runner = new CodeRunner(3000);
  });

  suiteTeardown(async () => { await runner?.dispose(); });

  test('compiles and executes a single Go sorting solution', async () => {
    const result = await runner.runTest(sortingSources.go, LANGUAGES.go, {
      id: 'single', input: '5\n5 1 4 2 3\n', expectedOutput: '1 2 3 4 5',
    }, 'Sort.go');
    assert.strictEqual(result.status, 'AC', result.compileError ?? result.stderr);
  });

  test('compiles a fresh Go submission and judges its shared sorting suite', async () => {
    const results = await runner.runAll(sortingSources.go, LANGUAGES.go, sortingCases(), 'Sort.go');
    assert.deepStrictEqual(results.map(result => result.status), ['AC', 'AC', 'AC', 'AC', 'AC', 'AC']);
  });

  test('returns Go compiler diagnostics for invalid source', async () => {
    const result = await runner.runTest('package main\nfunc main() { missing() }', LANGUAGES.go, {
      id: 'invalid', input: '', expectedOutput: '',
    }, 'main.go');
    assert.strictEqual(result.status, 'CE');
    assert.match(result.compileError ?? '', /undefined: missing/);
  });
});
