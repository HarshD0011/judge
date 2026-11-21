import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

suite('Extension activation', () => {
  test('activates and registers its public commands in VS Code', async () => {
    const extension = vscode.extensions.getExtension('harshdhiman.cp-judge');
    assert.ok(extension, 'Extension must be installed in the test host');
    await extension.activate();
    assert.strictEqual(extension.isActive, true);
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('judge.openPanel'));
    assert.ok(commands.includes('judge.runAllTests'));
  });
});
