import * as vscode from 'vscode';
import { JudgeViewProvider } from './webviewProvider';
import { rm } from 'node:fs/promises';
import * as path from 'node:path';

let provider: JudgeViewProvider | undefined;

export async function activate(context: vscode.ExtensionContext) {
  // Remove only compiled artifacts created by the previous extension version.
  // This version never writes source code or binaries to persistent storage.
  try {
    await rm(path.join(context.globalStorageUri.fsPath, 'build-cache'), {
      recursive: true, force: true, maxRetries: 3, retryDelay: 100,
    });
  } catch (error) {
    void vscode.window.showWarningMessage(
      `CP Code Judge could not remove its previous build cache. ${error instanceof Error ? error.message : String(error)}`
    );
  }
  provider = new JudgeViewProvider(context.extensionUri);

  const viewRegistration = vscode.window.registerWebviewViewProvider(
    JudgeViewProvider.viewId,
    provider
  );

  // Focus the sidebar panel
  const openPanelCmd = vscode.commands.registerCommand('judge.openPanel', () => {
    vscode.commands.executeCommand('workbench.view.extension.cpJudge');
  });

  // Run all tests keybinding — focus the panel, then trigger run.
  // requestRunAll queues the run if the webview isn't ready yet, so we don't
  // depend on a fragile fixed delay.
  const runAllCmd = vscode.commands.registerCommand('judge.runAllTests', async () => {
    provider?.requestRunAll();
    await vscode.commands.executeCommand('workbench.view.extension.cpJudge');
  });

  context.subscriptions.push(viewRegistration, openPanelCmd, runAllCmd);
}

export async function deactivate() {
  await provider?.dispose();
  provider = undefined;
}
