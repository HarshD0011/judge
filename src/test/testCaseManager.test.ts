import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { TestCaseManager } from '../testCaseManager';

suite('Session-only test cases', () => {
  let root: string;
  let source: string;

  setup(async () => {
    TestCaseManager.clear();
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cpjudge-session-test-'));
    source = path.join(root, 'solution.cpp');
  });

  teardown(async () => {
    TestCaseManager.clear();
    await fs.rm(root, { recursive: true, force: true });
  });

  test('edits test cases in memory without creating any files', async () => {
    const added = { id: 'session', input: 'private input', expectedOutput: 'expected' };
    await TestCaseManager.save(source, [added]);
    await TestCaseManager.update(source, added.id, { input: 'updated input' });
    assert.strictEqual((await TestCaseManager.load(source))[0].input, 'updated input');
    assert.deepStrictEqual(await fs.readdir(root), []);
    TestCaseManager.clear();
    assert.deepStrictEqual(await TestCaseManager.load(source), []);
  });

  test('treats existing test-case files as read-only', async () => {
    const file = TestCaseManager.testCasePath(source);
    const original = JSON.stringify({ version: 1, testCases: [{ id: 'original', input: '1', expectedOutput: '1' }] });
    await fs.writeFile(file, original);
    assert.strictEqual((await TestCaseManager.load(source))[0].id, 'original');
    await TestCaseManager.update(source, 'original', { input: 'changed' });
    await TestCaseManager.remove(source, 'original');
    assert.deepStrictEqual(await TestCaseManager.load(source), []);
    assert.strictEqual(await fs.readFile(file, 'utf8'), original);
    assert.deepStrictEqual(await fs.readdir(root), ['solution.testcases.json']);
    TestCaseManager.clear();
    assert.strictEqual((await TestCaseManager.load(source))[0].input, '1');
  });

  test('skips oversized fixtures before parsing them', async () => {
    const file = await fs.open(TestCaseManager.testCasePath(source), 'w');
    try {
      await file.write(JSON.stringify({ testCases: [{ id: 'oversized', input: '1' }] }));
      await file.truncate(8 * 1024 * 1024 + 1);
    } finally {
      await file.close();
    }
    assert.deepStrictEqual(await TestCaseManager.load(source), []);
  });

  test('returns copies of in-memory cases', async () => {
    await TestCaseManager.save(source, [{ id: 'session', input: 'input', expectedOutput: 'expected' }]);
    const cases = await TestCaseManager.load(source);
    cases[0].input = 'external mutation';
    assert.strictEqual((await TestCaseManager.load(source))[0].input, 'input');
  });

  test('does not repopulate session data after deactivation during a file read', async () => {
    await fs.writeFile(TestCaseManager.testCasePath(source), JSON.stringify({ version: 1,
      testCases: [{ id: 'old', input: 'old', expectedOutput: 'old' }] }));
    const load = TestCaseManager.load(source);
    TestCaseManager.clear();
    assert.deepStrictEqual(await load, []);
  });

  test('does not retain an edit that was pending when the session ended', async () => {
    await TestCaseManager.save(source, [{ id: 'session', input: 'private input', expectedOutput: 'expected' }]);
    const update = TestCaseManager.update(source, 'session', { input: 'pending edit' });
    TestCaseManager.clear();
    assert.deepStrictEqual(await update, []);
    assert.deepStrictEqual(await TestCaseManager.load(source), []);
  });
});
