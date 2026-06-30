import * as vscode from 'vscode';
import { JudgeViewProvider } from './webviewProvider';

let provider: JudgeViewProvider | undefined;

export function activate(context: vscode.ExtensionContext) {
  // Register the sidebar webview view provider. globalStorageUri is a
  // per-user, non-shared directory inside the user's profile — the safe place
  // for the compile cache (never the world-writable system temp dir).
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
  const runAllCmd = vscode.commands.registerCommand('judge.runAllTests', () => {
    vscode.commands.executeCommand('workbench.view.extension.cpJudge');
    provider?.requestRunAll();
  });

  context.subscriptions.push(viewRegistration, openPanelCmd, runAllCmd);
}

export function deactivate() {
  provider?.dispose();
  provider = undefined;
}
