import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { runInThisContext } from 'node:vm';
import { spawnSync } from 'node:child_process';
import { LanguageConfig } from '../languages';
import { CodeRunner, TestCase, TestResult } from '../runner';
import { TestCaseManager } from '../testCaseManager';
import { sortingSources } from './fixtures';

interface Document {
  uri: { scheme: string; fsPath: string };
  languageId: string;
  getText(): string;
  lineCount: number;
  lineAt(): { range: { end: number } };
  offsetAt(position: number): number;
}

interface Message {
  type: string;
  langId?: string;
  result?: TestResult;
  testCases?: TestCase[];
  message?: string;
  contextId?: number;
}

interface Provider {
  resolveWebviewView(...args: unknown[]): void;
  dispose(): Promise<void>;
  _runner: CodeRunner;
  _getEditorInfo(): { lang: LanguageConfig | null };
  _onEditorChanged(): Promise<void>;
  _handleMessage(message: { type: string; contextId?: number; id?: string; testCase?: TestCase }): Promise<void>;
}

suite('Editor language selection', function () {
  this.timeout(20000);
  let root: string;
  let document: Document;
  let provider: Provider;
  let opened: (document: Document) => void;
  let messages: Message[];
  let onMessage: (message: Message) => void;

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cpjudge-language-test-'));
    document = {
      uri: { scheme: 'file', fsPath: path.join(root, 'Sort.cpp') },
      languageId: 'cpp', getText: () => '', lineCount: 1,
      lineAt: () => ({ range: { end: document.getText().length } }),
      offsetAt: position => position,
    };
    messages = [];
    onMessage = () => {};
    const disposable = () => ({ dispose() {} });
    const vscode = {
      Uri: { joinPath: (uri: { fsPath: string }, ...parts: string[]) => ({ fsPath: path.join(uri.fsPath, ...parts) }) },
      window: { activeTextEditor: { document }, onDidChangeActiveTextEditor: disposable },
      workspace: {
        isTrusted: true,
        onDidGrantWorkspaceTrust: disposable,
        getConfiguration: () => ({ get: <T>(_key: string, fallback: T) => fallback }),
        onDidOpenTextDocument: (callback: (doc: Document) => void) => { opened = callback; return disposable(); },
      },
    };
    const filename = path.resolve(__dirname, '../webviewProvider.js');
    const localRequire = createRequire(filename);
    const module = { exports: {} as { JudgeViewProvider: new (...args: unknown[]) => Provider } };
    const load = runInThisContext(`(function(exports, require, module) {\n${readFileSync(filename, 'utf8')}\n})`, { filename });
    load(module.exports, (id: string) => id === 'vscode' ? vscode : localRequire(id), module);
    provider = new module.exports.JudgeViewProvider({ fsPath: '/extension' });
    await provider._runner.dispose();
    provider._runner = new CodeRunner(3000, path.join(root, 'runs'));
    provider.resolveWebviewView({
      webview: {
        cspSource: 'test', asWebviewUri: () => 'asset', onDidReceiveMessage: disposable,
        postMessage: (message: Message) => { messages.push(message); onMessage(message); },
      },
      onDidDispose: disposable,
      onDidChangeVisibility: disposable,
      visible: true,
    }, {}, {});
  });

  teardown(async () => {
    await provider.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  test('runs C code in a .cpp file as C when C mode is selected, for Run All and Run One', async function () {
    if ((spawnSync('gcc', ['--version']).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') { this.skip(); }
    document.languageId = 'c';
    document.getText = () => sortingSources.c;
    const testCase = { id: 'sort', input: '3\n3 1 2\n', expectedOutput: '1 2 3' };
    assert.strictEqual(provider._getEditorInfo().lang?.id, 'c');
    await provider._handleMessage({ type: 'ready' });
    const contextId = messages.at(-1)?.contextId;
    await provider._handleMessage({ type: 'addTestCase', testCase, contextId });
    await provider._handleMessage({ type: 'runAll', contextId });
    await provider._handleMessage({ type: 'runOne', id: testCase.id, contextId });
    const results = messages.filter(message => message.type === 'testResult');
    assert.strictEqual(results.length, 2, JSON.stringify(messages));
    results.forEach(message => assert.strictEqual(message.result?.status, 'AC', message.result?.compileError));
    assert.deepStrictEqual(await fs.readdir(path.join(root, 'runs')), []);
  });

  test('uses the filename only when the editor mode is unsupported', () => {
    document.uri.fsPath = path.join(root, 'Sort.c');
    document.languageId = 'cpp';
    assert.strictEqual(provider._getEditorInfo().lang?.id, 'cpp');
    document.languageId = 'plaintext';
    assert.strictEqual(provider._getEditorInfo().lang?.id, 'c');
  });

  test('updates the panel when the language mode changes on the same file, preserving session tests', async () => {
    const cases = [{ id: 'sort', input: '3\n3 1 2', expectedOutput: '1 2 3' }];
    await TestCaseManager.save(document.uri.fsPath, cases);
    await provider._onEditorChanged();
    assert.strictEqual(messages.at(-1)?.langId, 'cpp');
    document.languageId = 'c';
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('C mode change did not reach the panel')), 3000);
      onMessage = message => {
        if (message.type === 'fileChanged' && message.langId === 'c') {
          clearTimeout(timer);
          resolve();
        }
      };
      opened(document);
    });
    assert.deepStrictEqual(messages.at(-1)?.testCases, cases);
    assert.deepStrictEqual(await fs.readdir(root), []);
  });

  test('drops a pending completion and stale edits after switching files', async () => {
    const testCase = { id: 'empty', input: '', expectedOutput: '' };
    await TestCaseManager.save(document.uri.fsPath, [testCase]);
    await provider._handleMessage({ type: 'ready' });
    const contextId = messages.at(-1)?.contextId;
    const run = provider._handleMessage({ type: 'runOne', id: testCase.id, contextId });
    document.uri.fsPath = path.join(root, 'other.cpp');
    await provider._onEditorChanged();
    await run;
    await provider._handleMessage({ type: 'addTestCase', testCase, contextId });
    assert.ok(!messages.some(message => message.type === 'runDone' || message.type === 'testResult'));
    assert.deepStrictEqual(await TestCaseManager.load(document.uri.fsPath), []);
  });
});
