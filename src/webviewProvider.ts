import * as vscode from 'vscode';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { CodeRunner, RunCancelledError, TestResult } from './runner';
import {
  TestCaseManager,
  StoredTestCase,
  sanitizeId,
  sanitizeTestCases,
  MAX_FIELD_LENGTH,
  MAX_TEST_CASES,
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

interface RunMessage {
  type: 'runAll' | 'runOne';
  id?: string;
  timeLimit?: number;
  memoryLimit?: number;
}

type WebviewMessage =
  | { type: 'ready' }
  | ({ contextId: number } & (
      RunMessage
      | { type: 'addTestCase'; testCase: StoredTestCase }
      | { type: 'deleteTestCase'; id: string }
      | { type: 'updateTestCase'; id: string; field: string; value: string }
    ));

/* ------------------------------------------------------------------ */
/*  JudgeViewProvider — Sidebar WebviewView                            */
/* ------------------------------------------------------------------ */

export class JudgeViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'cpJudge.panel';

  private _view?: vscode.WebviewView;
  private readonly _extensionUri: vscode.Uri;
  private readonly _runner: CodeRunner;
  private readonly _disposables: vscode.Disposable[] = [];
  /** Track file and language so a mode change refreshes the same file. */
  private _lastFilePath: string | null = null;
  private _lastLangId: string | null = null;
  /** Debounce timer for editor change events */
  private _editorChangeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Pending in-memory test-case updates, applied in order. */
  private readonly _sessionQueue: Array<() => Promise<unknown>> = [];
  /** True while session updates are being applied. */
  private _sessionRunning = false;
  private _sessionDrain: Promise<void> | undefined;
  /** Set when a "Run All" was requested before the webview finished loading */
  private _runWhenReady = false;
  private _ready = false;
  private _contextId = 0;
  private _running = false;
  /** True after view disposal. */
  private _disposed = false;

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
    this._ready = false;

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

    // VS Code emits this event when a document's language mode changes, even
    // when the active editor and filename remain the same. Debounce until
    // activeTextEditor has been updated to the new document.
    vscode.workspace.onDidOpenTextDocument(
      (document) => {
        if (document.uri.scheme === 'file' &&
          document.uri.fsPath === vscode.window.activeTextEditor?.document.uri.fsPath) {
          this._onEditorChangedDebounced();
        }
      },
      null,
      this._disposables
    );

    // Clean up on dispose (pushed into _disposables so it's unregistered when
    // the extension deactivates before the webview is destroyed)
    this._disposables.push(webviewView.onDidDispose(() => this._disposeView()));
    this._disposables.push(webviewView.onDidChangeVisibility(() => {
      if (!webviewView.visible) {
        this._ready = false;
        this._contextId++;
        this._running = false;
        this._runner.cancel();
      }
    }));
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      this._view?.webview.postMessage({ type: 'workspaceTrusted' });
    }, null, this._disposables);
  }

  public async dispose(): Promise<void> {
    this._disposeView();
    await Promise.all([this._runner.dispose(), this._sessionDrain]);
    TestCaseManager.clear();
  }

  private _disposeView(): void {
    if (this._disposed) { return; }
    this._disposed = true;
    this._ready = false;
    this._contextId++;
    this._running = false;
    this._runWhenReady = false;
    this._view = undefined;
    this._runner.cancel();
    if (this._editorChangeTimer) {
      clearTimeout(this._editorChangeTimer);
      this._editorChangeTimer = undefined;
    }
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
    this._runWhenReady = true;
    this._triggerQueuedRun();
  }

  private _triggerQueuedRun(): void {
    if (!this._runWhenReady || !this._ready || !this._view?.visible) { return; }
    this._runWhenReady = false;
    this._view.webview.postMessage({ type: 'triggerRunAll' });
  }

  /* ---- Active editor info ---- */

  private _getEditorInfo(): {
    filePath: string | null;
    fileName: string | null;
    langId: string | null;
    langName: string | null;
    lang: LanguageConfig | null;
    document: vscode.TextDocument | null;
  } {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.scheme !== 'file') {
      return { filePath: null, fileName: null, langId: null, langName: null, lang: null, document: null };
    }

    const filePath = editor.document.uri.fsPath;
    const fileName = path.basename(filePath);
    // Honour the language selected in the editor. A filename is a fallback
    // for unrecognised modes, rather than an override of an explicit choice.
    const lang = detectLanguageFromId(editor.document.languageId) || detectLanguage(filePath);

    return {
      filePath,
      fileName,
      langId: lang?.id ?? null,
      langName: lang?.name ?? null,
      lang: lang ?? null,
      document: editor.document,
    };
  }

  /* ---- Send init payload ---- */

  private async _refresh(type: 'init' | 'fileChanged') {
    const view = this._view;
    if (!view) { return; }

    const info = this._getEditorInfo();
    this._lastFilePath = info.filePath;
    this._lastLangId = info.langId;
    const contextId = ++this._contextId;
    this._ready = false;
    this._running = false;
    this._runner.cancel();

    await this._sessionDrain;
    const testCases = info.filePath
      ? await TestCaseManager.load(info.filePath)
      : [];

    // The view may have gone away while awaiting disk I/O.
    if (contextId !== this._contextId || this._view !== view) { return; }

    const configuration = vscode.workspace.getConfiguration('cpJudge', info.document?.uri);
    void view.webview.postMessage({
      type,
      contextId,
      filePath: info.filePath,
      fileName: info.fileName,
      langId: info.langId,
      langName: info.langName,
      testCases,
      trusted: vscode.workspace.isTrusted,
      maxTestCases: MAX_TEST_CASES,
      maxFieldLength: MAX_FIELD_LENGTH,
      ...(type === 'init' ? {
        timeLimit: clampTimeLimit(configuration.get('defaultTimeLimitMs', DEFAULT_TIME_LIMIT_MS)),
        memoryLimit: clampMemoryLimitMb(configuration.get('defaultMemoryLimitMb', DEFAULT_MEMORY_LIMIT_MB)),
      } : {}),
    });
    this._ready = true;
    this._triggerQueuedRun();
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
    if (!this._view?.visible) { return; }

    const info = this._getEditorInfo();

    if (info.filePath === this._lastFilePath && info.langId === this._lastLangId) { return; }
    await this._refresh('fileChanged');
  }

  /* ---- Message handler ---- */

  private async _handleMessage(msg: WebviewMessage) {
    if (!msg || typeof msg !== 'object') { return; }
    if (msg.type === 'ready') {
      await this._refresh('init');
      return;
    }
    const filePath = this._lastFilePath;
    if (!this._ready || msg.contextId !== this._contextId || !filePath) { return; }
    switch (msg.type) {
      case 'runAll':
      case 'runOne':
        await this._runTests(msg, filePath);
        break;

      case 'addTestCase':
        this._addTestCase(filePath, msg.testCase);
        break;

      case 'deleteTestCase':
        this._enqueueUpdate(() => TestCaseManager.remove(filePath, sanitizeId(msg.id)));
        break;

      case 'updateTestCase':
        this._updateTestCase(filePath, msg.id, msg.field, msg.value);
        break;
    }
  }

  /** Apply session-only edits serially, in arrival order. */
  private _enqueueUpdate(task: () => Promise<unknown>): void {
    this._sessionQueue.push(task);
    if (!this._sessionRunning) {
      this._sessionDrain = this._drainUpdates();
    }
  }

  private async _drainUpdates(): Promise<void> {
    this._sessionRunning = true;
    while (this._sessionQueue.length > 0) {
      const task = this._sessionQueue.shift()!;
      try { await task(); } catch { /* swallow — next task still runs */ }
    }
    this._sessionRunning = false;
  }

  private async _runTests(msg: RunMessage, filePath: string) {
    const view = this._view;
    if (!view || this._running) { return; }
    const contextId = this._contextId;
    const current = () => this._contextId === contextId && this._view === view;
    const post = (message: Record<string, unknown>) => {
      if (current()) { void view.webview.postMessage({ ...message, contextId }); }
    };
    const report = ({ testCase, ...result }: TestResult) => {
      post({ type: 'testResult', testCaseId: testCase.id, result });
    };

    this._running = true;
    try {
      if (!vscode.workspace.isTrusted) {
        throw new Error('Running code is disabled in Restricted Mode. Trust this workspace to judge solutions.');
      }
      await this._sessionDrain;
      const cases = await TestCaseManager.load(filePath);
      if (!current()) { return; }
      const { document, lang, langId, filePath: activeFilePath } = this._getEditorInfo();
      if (filePath !== activeFilePath || langId !== this._lastLangId) {
        await this._refresh('fileChanged');
        return;
      }
      if (!document || !lang) { throw new Error('Open a supported source file to run cases.'); }
      if (document.offsetAt(document.lineAt(document.lineCount - 1).range.end) > 8 * 1024 * 1024) {
        throw new Error('The source file exceeds the limit of 8,388,608 characters.');
      }
      const code = document.getText();
      const configuration = vscode.workspace.getConfiguration('cpJudge', document.uri);
      this._runner.setMaxParallelism(configuration.get('maxParallelism', 4));
      this._runner.setResourceLimits(configuration.get('resourceLimits', false));
      this._runner.setTimeLimit(clampTimeLimit(msg.timeLimit));
      this._runner.setMemoryLimit(clampMemoryLimitMb(msg.memoryLimit) * 1024 * 1024);

      if (msg.type === 'runOne') {
        const testCase = cases.find(item => item.id === msg.id);
        if (!testCase) { throw new Error('The selected test case is unavailable.'); }
        report(await this._runner.runTest(code, lang, testCase, filePath));
      } else {
        if (!cases.length) { throw new Error('Add a test case to get started.'); }
        await this._runner.runAll(code, lang, cases, filePath, (_index, result) => report(result));
      }
    } catch (err: unknown) {
      if (!(err instanceof RunCancelledError)) {
        post({ type: 'error', message: err instanceof Error ? err.message : 'Unknown error during execution.' });
      }
    } finally {
      if (current()) {
        this._running = false;
        post({ type: 'runDone', id: msg.id });
      }
    }
  }

  /* ---- Session-only test cases ---- */

  private _addTestCase(filePath: string, tc: StoredTestCase) {
    // Sanitise the single inbound case before it ever touches session state.
    const [safe] = sanitizeTestCases([tc]);
    if (!safe) { return; }
    this._enqueueUpdate(async () => {
      const cases = await TestCaseManager.load(filePath);
      if (cases.length >= MAX_TEST_CASES || cases.some(item => item.id === safe.id)) { return; }
      cases.push(safe);
      await TestCaseManager.save(filePath, cases);
    });
  }

  private _updateTestCase(filePath: string, id: string, field: string, value: unknown) {
    if (field !== 'input' && field !== 'expectedOutput') { return; }
    if (typeof value !== 'string') { return; }
    const clamped = value.length > MAX_FIELD_LENGTH ? value.slice(0, MAX_FIELD_LENGTH) : value;
    this._enqueueUpdate(() => TestCaseManager.update(filePath, sanitizeId(id), { [field]: clamped }));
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

  <main class="judge">
    <header class="header">
      <div class="eyebrow">CP JUDGE</div>
      <h1 class="header__file" id="file-name">No file open</h1>
      <p class="header__subtitle" id="file-description">Open a solution to get started</p>
      <div class="header__limits">
        <label class="limit-pill" title="Time limit per case in milliseconds">
          <span class="sr-only">Time limit in milliseconds</span>
          <input type="number" id="time-limit-input" value="3000" min="500" max="30000" step="500" aria-label="Time limit in milliseconds"><span>ms</span>
        </label>
        <label class="limit-pill" title="Memory limit per case in megabytes">
          <span class="sr-only">Memory limit in megabytes</span>
          <input type="number" id="memory-limit-input" value="256" min="16" max="4096" step="16" aria-label="Memory limit in megabytes"><span>MB</span>
        </label>
        <span class="language-pill hidden" id="lang-badge"></span>
      </div>
      <button type="button" class="btn btn--run" id="run-all-btn" disabled>
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>
        <span id="run-all-label">Run all cases</span>
      </button>
    </header>

    <section class="progress-summary" aria-label="Test progress">
      <div class="progress-ring" id="progress-ring" role="progressbar" aria-label="Cases passed" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
        <svg viewBox="0 0 88 88" aria-hidden="true">
          <circle class="progress-ring__track" cx="44" cy="44" r="38"/>
          <circle class="progress-ring__value" id="progress-value" cx="44" cy="44" r="38" pathLength="100"/>
        </svg>
        <span class="progress-ring__count" id="progress-count">0/0</span>
      </div>
      <div class="progress-summary__copy" role="status" aria-live="polite">
        <h2 id="summary-title">Ready when you are</h2>
        <p id="summary-text">Add your first test case</p>
      </div>
    </section>

    <section class="cases-section" aria-labelledby="cases-heading">
      <div class="section-heading">
        <h2 class="eyebrow" id="cases-heading">TEST CASES</h2>
        <button type="button" class="btn btn--text" id="add-test-btn" aria-label="Add test case">+ Add</button>
      </div>
      <ul class="test-cases" id="test-list"></ul>
      <div class="empty-state" id="empty-state">
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5" y="4" width="22" height="24" rx="4"/><path d="M11 12h10M11 17h10M11 22h6"/></svg>
        <h3>No test cases yet</h3>
        <p>Add an input and expected output to start testing your solution.</p>
      </div>
    </section>

    <section class="case-detail hidden" id="case-detail" aria-label="Selected test case"></section>
    <div class="run-error hidden" id="run-error" role="alert"></div>
    <footer class="run-footer">
      <div class="metrics hidden" id="summary-bar" aria-label="Run statistics"></div>
      <p class="last-run" id="last-run">No runs yet</p>
    </footer>
  </main>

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
