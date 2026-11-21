import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { runInThisContext } from 'node:vm';

suite('Judge view lifecycle', () => {
  test('view disposal cancels work and extension disposal waits for cleanup', async () => {
    // Load the real provider with the small VS Code surface used by view setup.
    // No editor or extension host is needed to exercise disposal ordering.
    const filename = path.resolve(__dirname, '../webviewProvider.js');
    const localRequire = createRequire(filename);
    const disposable = () => ({ dispose() {} });
    const vscode = {
      Uri: { joinPath: (uri: { fsPath: string }, ...parts: string[]) => ({ fsPath: path.join(uri.fsPath, ...parts) }) },
      window: { onDidChangeActiveTextEditor: disposable },
      workspace: { onDidOpenTextDocument: disposable, onDidGrantWorkspaceTrust: disposable },
    };
    const module = { exports: {} as Record<string, new (...args: unknown[]) => {
      resolveWebviewView(...args: unknown[]): void;
      dispose(): Promise<void>;
      _view: unknown;
      _runner: { cancel(): void; dispose(): void };
    }> };
    const load = runInThisContext(`(function(exports, require, module) {\n${readFileSync(filename, 'utf8')}\n})`, { filename });
    load(module.exports, (id: string) => id === 'vscode' ? vscode : localRequire(id), module);
    const provider = new module.exports.JudgeViewProvider({ fsPath: '/extension' });
    let cancellations = 0;
    let disposals = 0;
    provider._runner.cancel = () => { cancellations++; };
    provider._runner.dispose = () => { disposals++; };

    const view = () => {
      let close = () => {};
      return {
        webview: { cspSource: 'test', asWebviewUri: () => 'asset', onDidReceiveMessage: disposable },
        onDidChangeVisibility: disposable,
        onDidDispose: (callback: () => void) => { close = callback; return disposable(); },
        close: () => close(),
      };
    };
    const first = view();
    provider.resolveWebviewView(first, {}, {});
    first.close();
    assert.strictEqual(cancellations, 1);
    assert.strictEqual(disposals, 0);
    assert.strictEqual(provider._view, undefined);

    const second = view();
    provider.resolveWebviewView(second, {}, {});
    assert.strictEqual(provider._view, second);
    second.close();
    assert.strictEqual(disposals, 0);
    await provider.dispose();
    assert.strictEqual(disposals, 1);
  });
});
