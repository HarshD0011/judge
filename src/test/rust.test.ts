import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { detectLanguage, detectLanguageFromId, LANGUAGES } from '../languages';
import { CodeRunner, TestResult } from '../runner';

suite('Rust language detection', () => {
  test('recognises Rust source files regardless of extension case', () => {
    assert.strictEqual(detectLanguage('contest/my solution.rs')?.id, 'rust');
    assert.strictEqual(detectLanguage('MAIN.RS')?.id, 'rust');
  });

  test('recognises the Rust editor language mode', () => {
    assert.strictEqual(detectLanguageFromId('rust')?.id, 'rust');
  });
});

suite('Rust runner (requires rustc on PATH)', function () {
  this.timeout(20000);

  let runner: CodeRunner;
  const code = `
use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let numbers: Vec<i64> = input.split_whitespace()
        .map(|value| value.parse().unwrap()).collect();
    // TryInto is in the prelude starting with the Rust 2021 edition.
    let [a, b]: [i64; 2] = numbers.try_into().expect("two numbers");
    println!("{}", a + b);
}
`;
  const invalidCode = 'fn main() { let value: i32 = "not a number"; }';

  suiteSetup(function () {
    const probe = spawnSync('rustc', ['--version'], { timeout: 5000 });
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      this.skip();
    }
    assert.ifError(probe.error);
    assert.strictEqual(probe.status, 0, probe.stderr?.toString());
  });

  setup(() => {
    runner = new CodeRunner();
  });

  teardown(async () => {
    await runner.dispose();
  });

  test('compiles and runs a single solution with stdin', async () => {
    const result = await runner.runTest(code, LANGUAGES.rust, {
      id: 'single', input: '20 22\n', expectedOutput: '42',
    }, 'contest-round 1.rs');

    assert.strictEqual(result.status, 'AC', result.compileError ?? result.stderr);
    assert.strictEqual(result.stdout.trim(), '42');
    assert.strictEqual(result.exitCode, 0);
  });

  test('judges multiple inputs and reports progress for each result', async () => {
    const testCases = [
      { id: 'first', input: '1 2\n', expectedOutput: '3' },
      { id: 'second', input: '-2 5\n', expectedOutput: '3' },
      { id: 'wrong', input: '7 8\n', expectedOutput: '16' },
    ];
    const progress = new Map<number, TestResult>();
    const results = await runner.runAll(code, LANGUAGES.rust, testCases, 'main.rs',
      (index, result) => progress.set(index, result));

    assert.deepStrictEqual(results.map((result) => result.status), ['AC', 'AC', 'WA']);
    assert.deepStrictEqual(results.map((result) => result.testCase), testCases);
    assert.strictEqual(progress.size, testCases.length);
    results.forEach((result, index) => assert.strictEqual(progress.get(index), result));
  });

  test('returns compiler diagnostics for a single invalid solution', async () => {
    const result = await runner.runTest(invalidCode, LANGUAGES.rust, {
      id: 'invalid', input: '', expectedOutput: '',
    }, 'main.rs');

    assert.strictEqual(result.status, 'CE');
    assert.match(result.compileError ?? '', /E0308/);
    assert.strictEqual(result.stderr, result.compileError);
  });

  test('reports compilation failure for every test in a batch', async () => {
    const testCases = [
      { id: 'first', input: '1 2', expectedOutput: '3' },
      { id: 'second', input: '3 4', expectedOutput: '7' },
    ];
    const progress: TestResult[] = [];
    const results = await runner.runAll(invalidCode, LANGUAGES.rust, testCases, 'main.rs',
      (_index, result) => progress.push(result));

    assert.strictEqual(results.length, testCases.length);
    results.forEach((result) => {
      assert.strictEqual(result.status, 'CE');
      assert.match(result.compileError ?? '', /E0308/);
      assert.strictEqual(result.stdout, '');
    });
    assert.deepStrictEqual(progress, results);
  });
});
