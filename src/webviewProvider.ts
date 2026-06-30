import * as vscode from 'vscode';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { CodeRunner, TestResult } from './runner';
import {
  TestCaseManager,
  StoredTestCase,
  sanitizeId,
  sanitizeTestCases,
  MAX_FIELD_LENGTH,
} from './testCaseManager';
import { detectLanguage, detectLanguageFromId, LanguageConfig } from './languages';

/* ---- Time-limit bounds (kept in sync with the panel UI input) ---- */
const MIN_TIME_LIMIT_MS = 500;
const MAX_TIME_LIMIT_MS = 30000;
const DEFAULT_TIME_LIMIT_MS = 3000;

/* ---- Memory-limit bounds (MB, kept in sync with the panel UI input) ---- */
const MIN_MEMORY_LIMIT_MB = 16;
const MAX_MEMORY_LIMIT_MB = 4096;
const DEFAULT_MEMORY_LIMIT_MB = 256;

/* ------------------------------------------------------------------ */
/*  Messages from the webview → extension host                         */
/* ------------------------------------------------------------------ */

interface RunAllMessage {
  type: 'runAll';
  testCases: StoredTestCase[];
  timeLimit?: number;
  memoryLimit?: number;
}

interface RunOneMessage {
  type: 'runOne';
  testCase: StoredTestCase;
  timeLimit?: number;
  memoryLimit?: number;
}

type WebviewMessage =
  | { type: 'ready' }
  | RunAllMessage
  | RunOneMessage
  | { type: 'addTestCase'; testCase: StoredTestCase }
  | { type: 'deleteTestCase'; id: string }
  | { type: 'updateTestCase'; id: string; field: string; value: string };

/* ------------------------------------------------------------------ */
/*  JudgeViewProvider — Sidebar WebviewView                            */
/* ------------------------------------------------------------------ */

export class JudgeViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'cpJudge.panel';

  private _view?: vscode.WebviewView;
  private readonly _extensionUri: vscode.Uri;
  private readonly _runner: CodeRunner;
  private readonly _disposables: vscode.Disposable[] = [];
  /** Track the last file path to skip redundant fileChanged messages */
  private _lastFilePath: string | null = null;
  /** Debounce timer for editor change events */
  private _editorChangeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Pending disk-write tasks, drained serially by _drainIoQueue */
  private readonly _ioQueue: Array<() => Promise<unknown>> = [];
  /** True while _drainIoQueue is actively running */
  private _ioRunning = false;
  /** Set when a "Run All" was requested before the webview finished loading */
  private _runWhenReady = false;
  /** True after dispose(); prevents queued IO tasks from running after teardown */
  private _disposed = false;
  /** Per-test-case debounce state: timer handle + flush function to enqueue the
   *  write immediately (used when switching files so edits are not silently lost) */
  private readonly _updateTimers: Map<string, { timer: ReturnType<typeof setTimeout>; flush: () => void }> = new Map();

  constructor(extensionUri: vscode.Uri) {
    this._extensionUri = extensionUri;
    this._runner = new CodeRunner(3000);
  }

  /* ---- Called by VS Code when the view becomes visible ---- */

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._disposed = false;
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, 'media')],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    // Listen for messages from the webview
    webviewView.webview.onDidReceiveMessage(
      (msg) => this._handleMessage(msg),
      null,
      this._disposables
    );

    // Track active editor changes (debounced)
    vscode.window.onDidChangeActiveTextEditor(
      () => this._onEditorChangedDebounced(),
      null,
      this._disposables
    );

    // Clean up on dispose (pushed into _disposables so it's unregistered when
    // the extension deactivates before the webview is destroyed)
    this._disposables.push(webviewView.onDidDispose(() => this.dispose()));
  }

  /** Expose the webview for external commands (e.g. runAllTests keybinding) */
  public get view(): vscode.WebviewView | undefined {
    return this._view;
  }

  public dispose(): void {
    if (this._disposed) { return; }
    this._disposed = true;
    this._runWhenReady = false;
    this._ioQueue.length = 0;
    this._view = undefined;
    this._runner.dispose();
    if (this._editorChangeTimer) {
      clearTimeout(this._editorChangeTimer);
      this._editorChangeTimer = undefined;
    }
    for (const { timer } of this._updateTimers.values()) { clearTimeout(timer); }
    this._updateTimers.clear();
    while (this._disposables.length) {
      const d = this._disposables.pop();
      d?.dispose();
    }
  }

  /**
   * Trigger a "Run All" from a command/keybinding. If the webview hasn't
   * loaded yet, the request is queued and fired as soon as it signals ready —
   * avoiding the fragile fixed-delay timer this previously relied on.
   */
  public requestRunAll(): void {
    if (this._view) {
      this._view.webview.postMessage({ type: 'triggerRunAll' });
    } else {
      this._runWhenReady = true;
    }
  }

  /* ---- Active editor info ---- */

  private _getEditorInfo(): {
    filePath: string | null;
    fileName: string | null;
    langId: string | null;
    langName: string | null;
    lang: LanguageConfig | null;
    code: string | null;
  } {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.scheme !== 'file') {
      return { filePath: null, fileName: null, langId: null, langName: null, lang: null, code: null };
    }

    const filePath = editor.document.uri.fsPath;
    const fileName = path.basename(filePath);
    const lang = detectLanguage(filePath) || detectLanguageFromId(editor.document.languageId);

    return {
      filePath,
      fileName,
      langId: lang?.id ?? null,
      langName: lang?.name ?? null,
      lang: lang ?? null,
      code: editor.document.getText(),
    };
  }

  /* ---- Send init payload ---- */

  private async _sendInit() {
    if (!this._view) { return; }

    const info = this._getEditorInfo();
    this._lastFilePath = info.filePath;

    const testCases = info.filePath
      ? await TestCaseManager.load(info.filePath)
      : [];

    // The view may have gone away while awaiting disk I/O.
    if (!this._view) { return; }

    this._view.webview.postMessage({
      type: 'init',
      filePath: info.filePath,
      fileName: info.fileName,
      langId: info.langId,
      langName: info.langName,
      testCases,
      timeLimit: clampTimeLimit(
        vscode.workspace.getConfiguration('cpJudge').get<number>('defaultTimeLimitMs', DEFAULT_TIME_LIMIT_MS)
      ),
      memoryLimit: clampMemoryLimitMb(
        vscode.workspace.getConfiguration('cpJudge').get<number>('defaultMemoryLimitMb', DEFAULT_MEMORY_LIMIT_MB)
      ),
    });

    if (this._runWhenReady) {
      this._runWhenReady = false;
      this._view.webview.postMessage({ type: 'triggerRunAll' });
    }
  }

  /* ---- Editor changed (debounced) ---- */

  private _onEditorChangedDebounced() {
    if (this._editorChangeTimer) {
      clearTimeout(this._editorChangeTimer);
    }
    this._editorChangeTimer = setTimeout(() => {
      this._editorChangeTimer = undefined;
      this._onEditorChanged();
    }, 100);
  }

  private async _onEditorChanged() {
    if (!this._view) { return; }

    const info = this._getEditorInfo();

    // Skip if same file — no need to reload test cases or reset state
    if (info.filePath === this._lastFilePath) { return; }
    this._lastFilePath = info.filePath;

    // Flush pending debounced writes for the previous file before switching so
    // edits to the last focused test case are not silently lost.
    for (const { timer, flush } of this._updateTimers.values()) {
      clearTimeout(timer);
      flush();
    }
    this._updateTimers.clear();

    // Cancel any in-progress run since we switched files
    this._runner.cancel();

    const testCases = info.filePath
      ? await TestCaseManager.load(info.filePath)
      : [];

    if (!this._view) { return; }

    this._view.webview.postMessage({
      type: 'fileChanged',
      filePath: info.filePath,
      fileName: info.fileName,
      langId: info.langId,
      langName: info.langName,
      testCases,
    });
  }

  /* ---- Message handler ---- */

  private async _handleMessage(msg: WebviewMessage) {
    switch (msg.type) {
      case 'ready':
        await this._sendInit();
        break;

      case 'runAll':
        await this._runAllTests(msg);
        break;

      case 'runOne':
        await this._runOneTest(msg);
        break;

      case 'addTestCase':
        this._persistTestCase(msg.testCase);
        break;

      case 'deleteTestCase':
        this._deleteTestCase(msg.id);
        break;

      case 'updateTestCase':
        this._updateTestCase(msg.id, msg.field, msg.value);
        break;
    }
  }

  /** Queue a disk mutation; tasks run serially, in arrival order. */
  private _enqueueIo(task: () => Promise<unknown>): void {
    this._ioQueue.push(task);
    if (!this._ioRunning) {
      void this._drainIoQueue();
    }
  }

  private async _drainIoQueue(): Promise<void> {
    this._ioRunning = true;
    while (this._ioQueue.length > 0 && !this._disposed) {
      const task = this._ioQueue.shift()!;
      try { await task(); } catch { /* swallow — next task still runs */ }
    }
    this._ioRunning = false;
  }

  /** Push current user settings into the runner before a run. */
  private _applyConfig(): void {
    const cfg = vscode.workspace.getConfiguration('cpJudge');
    this._runner.setMaxParallelism(cfg.get<number>('maxParallelism', 4));
    this._runner.setResourceLimits(cfg.get<boolean>('resourceLimits', false));
  }

  /* ---- Run tests ---- */

  private async _runAllTests(msg: RunAllMessage) {
    if (!this._view) { return; }

    // Never execute code in an untrusted workspace.
    if (!vscode.workspace.isTrusted) {
      this._view.webview.postMessage({
        type: 'error',
        message: 'Running code is disabled in untrusted workspaces. Trust this workspace to judge solutions.',
      });
      this._view.webview.postMessage({ type: 'allDone' });
      return;
    }

    const info = this._getEditorInfo();
    if (!info.code || !info.lang) {
      this._view.webview.postMessage({
        type: 'error',
        message: 'No supported file is open in the editor.',
      });
      this._view.webview.postMessage({ type: 'allDone' });
      return;
    }

    // Validate & sanitise the inbound payload on the host — never trust the
    // webview. testCases are clamped/normalised; timeLimit is clamped.
    const testCases = sanitizeTestCases(msg.testCases);
    if (testCases.length === 0) {
      this._view.webview.postMessage({
        type: 'error',
        message: 'No test cases to run.',
      });
      this._view.webview.postMessage({ type: 'allDone' });
      return;
    }

    // Apply user configuration, then set clamped limits for this run.
    this._applyConfig();
    this._runner.setTimeLimit(clampTimeLimit(msg.timeLimit));
    this._runner.setMemoryLimit(clampMemoryLimitMb(msg.memoryLimit) * 1024 * 1024);

    try {
      await this._runner.runAll(
        info.code,
        info.lang,
        testCases,
        info.filePath || 'solution',
        (_index: number, result: TestResult) => {
          this._view?.webview.postMessage({
            type: 'testResult',
            testCaseId: result.testCase.id,
            result: {
              status: result.status,
              executionTimeMs: result.executionTimeMs,
              memoryKb: result.memoryKb,
              stdout: result.stdout,
              stderr: result.stderr,
              exitCode: result.exitCode,
              compileError: result.compileError,
            },
          });
        }
      );
    } catch (err: unknown) {
      // Use optional chaining — the view may have been disposed while runAll
      // was awaiting (dispose() cancels the run, setting this._view to undefined).
      this._view?.webview.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unknown error during execution.',
      });
    }

    this._view?.webview.postMessage({ type: 'allDone' });
  }

  private async _runOneTest(msg: RunOneMessage) {
    const id = msg.testCase?.id ?? '';
    const done = () => this._view?.webview.postMessage({ type: 'runOneDone', id });

    if (!this._view) { return; }

    this._runner.cancel();

    if (!vscode.workspace.isTrusted) {
      this._view.webview.postMessage({
        type: 'error',
        message: 'Running code is disabled in untrusted workspaces. Trust this workspace to judge solutions.',
      });
      done();
      return;
    }

    const info = this._getEditorInfo();
    if (!info.code || !info.lang) {
      this._view.webview.postMessage({ type: 'error', message: 'No supported file is open in the editor.' });
      done();
      return;
    }

    const [safe] = sanitizeTestCases([msg.testCase]);
    if (!safe) { done(); return; }

    this._applyConfig();
    this._runner.setTimeLimit(clampTimeLimit(msg.timeLimit));
    this._runner.setMemoryLimit(clampMemoryLimitMb(msg.memoryLimit) * 1024 * 1024);

    try {
      const result = await this._runner.runTest(info.code, info.lang, safe, info.filePath || 'solution');
      this._view?.webview.postMessage({
        type: 'testResult',
        testCaseId: safe.id,
        result: {
          status: result.status,
          executionTimeMs: result.executionTimeMs,
          memoryKb: result.memoryKb,
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          compileError: result.compileError,
        },
      });
    } catch (err: unknown) {
      this._view?.webview.postMessage({ type: 'error', message: err instanceof Error ? err.message : 'Unknown error during execution.' });
    }

    done();
  }

  /* ---- Test case persistence ---- */

  private _persistTestCase(tc: StoredTestCase) {
    const filePath = this._getEditorInfo().filePath;
    if (!filePath) { return; }
    // Sanitise the single inbound case before it ever touches state/disk.
    const [safe] = sanitizeTestCases([tc]);
    if (!safe) { return; }
    this._enqueueIo(async () => {
      const cases = await TestCaseManager.load(filePath);
      cases.push(safe);
      await TestCaseManager.save(filePath, cases);
    });
  }

  private _deleteTestCase(id: string) {
    const filePath = this._getEditorInfo().filePath;
    if (!filePath) { return; }
    this._enqueueIo(() => TestCaseManager.remove(filePath, sanitizeId(id)));
  }

  private _updateTestCase(id: string, field: string, value: unknown) {
    const filePath = this._getEditorInfo().filePath;
    if (!filePath) { return; }
    if (field !== 'input' && field !== 'expectedOutput') { return; }
    if (typeof value !== 'string') { return; }
    const clamped = value.length > MAX_FIELD_LENGTH ? value.slice(0, MAX_FIELD_LENGTH) : value;
    const flush = () => {
      this._updateTimers.delete(id);
      this._enqueueIo(() => TestCaseManager.update(filePath, sanitizeId(id), { [field]: clamped }));
    };
    const existing = this._updateTimers.get(id);
    if (existing) { clearTimeout(existing.timer); }
    this._updateTimers.set(id, { timer: setTimeout(flush, 300), flush });
  }

  /* ---- HTML generation ---- */

  private _getHtmlForWebview(webview: vscode.Webview): string {
    const webviewDir = vscode.Uri.joinPath(this._extensionUri, 'media');

    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(webviewDir, 'style.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(webviewDir, 'main.js'));

    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             style-src ${webview.cspSource};
             script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${styleUri}">
  <title>CP Judge</title>
</head>
<body>

  <!-- Header: two fixed rows so the layout never wraps on narrow sidebars -->
  <div class="header">
    <div class="header__info">
      <div class="header__logo">
        <svg viewBox="0 0 20 20" fill="currentColor"><path d="M10 2L3 9l2 2 5-5 5 5 2-2-7-7zM5 13l-3 3v2h16v-2l-3-3H5z"/></svg>
        CP Judge
      </div>
      <div class="header__file" id="file-name">No file open</div>
      <span class="header__lang-badge hidden" id="lang-badge"></span>
    </div>
    <div class="header__limits">
      <label class="header__limit" for="time-limit-input" title="Time limit per test case (milliseconds)">
        <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6"/><polyline points="8 4 8 8 11 10"/></svg>
        TL:
        <input type="number" id="time-limit-input" value="3000" min="500" max="30000" step="500"> ms
      </label>
      <div class="header__limits-spacer"></div>
      <label class="header__limit" for="memory-limit-input" title="Memory limit per test case (MB)">
        <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="5" width="12" height="6" rx="1"/><line x1="5" y1="5" x2="5" y2="3"/><line x1="8" y1="5" x2="8" y2="3"/><line x1="11" y1="5" x2="11" y2="3"/></svg>
        ML:
        <input type="number" id="memory-limit-input" value="256" min="16" max="4096" step="16"> MB
      </label>
    </div>
  </div>

  <!-- Toolbar -->
  <div class="toolbar" id="toolbar">
    <div class="toolbar__summary" id="summary-text"><strong>0</strong> test cases</div>
    <button type="button" class="btn btn--icon" id="collapse-all-btn" title="Collapse / expand all" aria-label="Collapse or expand all test cases">
      <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 3 12 6"/><polyline points="4 10 8 13 12 10"/></svg>
    </button>
    <button type="button" class="btn btn--primary" id="add-test-btn">
      <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg>
      Add Test
    </button>
    <button type="button" class="btn btn--run" id="run-all-btn">
      <svg class="icon-sm" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>
      Run All
    </button>
  </div>

  <!-- Test Cases -->
  <div class="test-cases" id="test-list"></div>

  <!-- Empty State -->
  <div class="empty-state" id="empty-state">
    <svg class="empty-state__icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5">
      <rect x="6" y="10" width="36" height="28" rx="3"/>
      <line x1="6" y1="18" x2="42" y2="18"/>
      <circle cx="12" cy="14" r="1.5" fill="currentColor"/>
      <circle cx="18" cy="14" r="1.5" fill="currentColor"/>
      <circle cx="24" cy="14" r="1.5" fill="currentColor"/>
      <line x1="14" y1="26" x2="34" y2="26"/>
      <line x1="14" y1="32" x2="28" y2="32"/>
    </svg>
    <div class="empty-state__title">No test cases yet</div>
    <div class="empty-state__desc">Click <strong>"Add Test"</strong> to create your first test case, then hit <strong>"Run All"</strong> to judge your solution.</div>
  </div>

  <!-- Summary Bar -->
  <div class="summary-bar hidden" id="summary-bar"></div>

  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

/* ---- Nonce generator (cryptographically secure) ---- */
function getNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

/** Clamp an untrusted time-limit value into the supported range. */
function clampTimeLimit(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TIME_LIMIT_MS;
  return Math.max(MIN_TIME_LIMIT_MS, Math.min(MAX_TIME_LIMIT_MS, Math.floor(n)));
}

/** Clamp an untrusted memory-limit value (MB) into the supported range. */
function clampMemoryLimitMb(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_MEMORY_LIMIT_MB;
  return Math.max(MIN_MEMORY_LIMIT_MB, Math.min(MAX_MEMORY_LIMIT_MB, Math.floor(n)));
}
