/* ============================================================
   CP Code Judge — Webview Main Script
   Handles all UI logic, messaging, test case management,
   diff rendering, and interaction with the extension host.
   ============================================================ */

// @ts-nocheck — this file runs inside the webview, not the extension host.

(function () {
  const vscode = acquireVsCodeApi();

  /* ---- Constants ---- */
  const VALID_VERDICTS = new Set(['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE']);

  /* ---- State ---- */
  let state = {
    testCases: [],
    results: {},        // { [id]: { status, executionTimeMs, memoryKb, stdout, stderr, exitCode, compileError } }
    filePath: null,
    fileName: null,
    langId: null,
    langName: null,
    isRunning: false,
    runningIds: new Set(), // ids of individually-running tests
    timeLimit: 3000,
    memoryLimit: 256, // MB
  };

  /* ---- DOM refs ---- */
  const $fileName = document.getElementById('file-name');
  const $langBadge = document.getElementById('lang-badge');
  const $runAllBtn = document.getElementById('run-all-btn');
  const $addTestBtn = document.getElementById('add-test-btn');
  const $testList = document.getElementById('test-list');
  const $emptyState = document.getElementById('empty-state');
  const $summaryBar = document.getElementById('summary-bar');
  const $timeLimitInput = document.getElementById('time-limit-input');
  const $memoryLimitInput = document.getElementById('memory-limit-input');
  const $summaryText = document.getElementById('summary-text');
  const $collapseAllBtn = document.getElementById('collapse-all-btn');

  /* ==========================
     ICONS (inline SVG)
     ========================== */

  const ICONS = {
    chevron: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="6 4 10 8 6 12"/></svg>`,
    play: `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>`,
    plus: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg>`,
    trash: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polyline points="3 4 4 14 12 14 13 4"/><line x1="2" y1="4" x2="14" y2="4"/><path d="M6 4V2h4v2"/></svg>`,
    clock: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><polyline points="8 4 8 8 11 10"/></svg>`,
    memory: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="2" y="5" width="12" height="6" rx="1"/><line x1="5" y1="5" x2="5" y2="3"/><line x1="8" y1="5" x2="8" y2="3"/><line x1="11" y1="5" x2="11" y2="3"/></svg>`,
    code: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><polyline points="5 3 1 8 5 13"/><polyline points="11 3 15 8 11 13"/></svg>`,
    file: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M9 1H4a1 1 0 00-1 1v12a1 1 0 001 1h8a1 1 0 001-1V5L9 1z"/><polyline points="9 1 9 5 13 5"/></svg>`,
    gavel: `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M10 2L3 9l2 2 5-5 5 5 2-2-7-7zM5 13l-3 3v2h16v-2l-3-3H5z"/></svg>`,
    collapseAll: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 6 8 3 12 6"/><polyline points="4 10 8 13 12 10"/></svg>`,
  };

  /* ==========================
     RENDERING
     ========================== */

  function render() {
    renderHeader();
    renderToolbar();
    renderTestCases();
    renderSummaryBar();
  }

  function renderHeader() {
    if (state.fileName) {
      $fileName.textContent = state.fileName;
      $fileName.title = state.filePath || '';
      $fileName.classList.remove('hidden');
    } else {
      $fileName.textContent = 'No file open';
      $fileName.title = '';
      $fileName.classList.remove('hidden');
    }

    if (state.langName) {
      $langBadge.textContent = state.langName;
      $langBadge.className = `header__lang-badge header__lang-badge--${state.langId || ''}`;
      $langBadge.classList.remove('hidden');
    } else {
      $langBadge.classList.add('hidden');
    }

    $runAllBtn.disabled = state.isRunning || state.runningIds.size > 0 || state.testCases.length === 0;
    if (state.testCases.length === 0) {
      $runAllBtn.title = 'Add at least one test case to run';
    } else if (state.isRunning || state.runningIds.size > 0) {
      $runAllBtn.title = 'Tests are currently running…';
    } else {
      $runAllBtn.title = '';
    }
    $timeLimitInput.value = state.timeLimit;
    $memoryLimitInput.value = state.memoryLimit;
  }

  function renderToolbar() {
    const total = state.testCases.length;
    const validResults = Object.values(state.results).filter(r => !r._needsInput);
    const ac = validResults.filter(r => r.status === 'AC').length;
    if (validResults.length > 0) {
      $summaryText.innerHTML = `<strong>${ac}/${total}</strong> passed`;
    } else {
      $summaryText.innerHTML = `<strong>${total}</strong> test case${total === 1 ? '' : 's'}`;
    }
  }



  function renderTestCases() {
    if (state.testCases.length === 0) {
      $testList.replaceChildren();
      $emptyState.classList.remove('hidden');
      return;
    }

    $emptyState.classList.add('hidden');
    $testList.innerHTML = state.testCases.map((tc, i) => renderTestCard(tc, i)).join('');
    applyStagger();
  }

  /** Safely look up a card by id, escaping the value for the CSS selector. */
  function selectCardById(id) {
    const safe = globalThis.CSS?.escape ? globalThis.CSS.escape(id) : String(id).replace(/["\\\]]/g, String.raw`\$&`);
    return $testList.querySelector(`[data-id="${safe}"]`);
  }

  /** Set the staggered-entrance index via CSSOM (CSP-safe, no inline style attr). */
  function applyStagger() {
    const cards = $testList.children;
    for (let i = 0; i < cards.length; i++) {
      cards[i].style.setProperty('--i', i);
    }
  }

  /**
   * Update a single test card in place instead of re-rendering the whole list.
   * Keeps O(1) DOM work per incoming result and preserves focus/scroll of
   * other cards (important while a run streams results in).
   */
  function updateTestCard(id) {
    const index = state.testCases.findIndex((t) => t.id === id);
    if (index === -1) { return; }
    const card = selectCardById(id);
    if (!card) { renderTestCases(); return; }

    const tmp = document.createElement('div');
    tmp.innerHTML = renderTestCard(state.testCases[index], index);
    const next = tmp.firstElementChild;
    next.style.setProperty('--i', index);
    // Suppress the slide-in animation when updating an existing card so incoming
    // results don't cause visible re-entrance glitches.
    next.classList.add('test-card--updated');
    card.replaceWith(next);
  }

  function buildResultDisplay(result, statusRaw, isThisRunning) {
    if (result) {
      const timeMs = typeof result.executionTimeMs === 'number' ? result.executionTimeMs : 0;
      const memHtml = result.memoryKb == null
        ? ''
        : `<span class="test-card__metric test-card__metric--mem">${ICONS.memory} ${formatMemory(result.memoryKb)}</span>`;
      return {
        metricsHtml: `
        <div class="test-card__stats">
          <span class="test-card__metric test-card__time">${ICONS.clock} ${timeMs} ms</span>
          ${memHtml}
        </div>
      `,
        verdictHtml: `<span class="verdict-badge verdict-badge--${statusRaw.toLowerCase()}">${escapeHtml(statusRaw)}</span>`,
      };
    }
    return {
      metricsHtml: '',
      verdictHtml: state.isRunning || isThisRunning ? `<div class="spinner"></div>` : '',
    };
  }

  function buildBodyExtra(result, tc) {
    if (!result) { return ''; }
    if (result.status === 'WA') {
      return renderDiff(tc.expectedOutput, result.stdout);
    }
    if (result.status === 'CE' && result.compileError) {
      return `<div class="compile-error">${escapeHtml(result.compileError)}</div>`;
    }
    if (result.status === 'RE' && result.stderr) {
      return `<div class="compile-error">${escapeHtml(result.stderr)}</div>`;
    }
    return '';
  }

  function renderTestCard(tc, index) {
    const result = state.results[tc.id];
    const isThisRunning = state.runningIds.has(tc.id);
    // Validate status against known verdicts before using in class/text so a
    // crafted message can't inject CSS or HTML content via this field.
    const statusRaw = result?.status && VALID_VERDICTS.has(result.status) ? result.status : '';
    const statusClass = statusRaw ? `test-card--${statusRaw.toLowerCase()}` : '';
    const runningClass = (state.isRunning || isThisRunning) && !result ? 'test-card--running' : '';
    // Auto-collapse passing tests; keep failing ones open so the diff/error shows.
    const collapsedClass = statusRaw === 'AC' ? 'test-card--collapsed' : '';
    const label = `Test #${index + 1}`;
    const id = escapeHtml(tc.id);

    const needsInput = result?._needsInput === true;
    const runBtnDisabled = state.isRunning || isThisRunning ? 'disabled' : '';
    let metricsHtml, verdictHtml;
    if (needsInput) {
      metricsHtml = '';
      verdictHtml = `<span class="needs-input-badge" title="Fill in the input field before running">⚠&thinsp;Add input</span>`;
    } else {
      ({ metricsHtml, verdictHtml } = buildResultDisplay(result, statusRaw, isThisRunning));
    }
    const bodyExtra = buildBodyExtra(result, tc);
    const actualOutputHtml = result?.stdout !== undefined && result.status !== 'CE' && result.status !== 'WA'
      ? `
        <div>
          <div class="test-card__field-label">Actual Output</div>
          <textarea class="test-card__textarea test-card__textarea--readonly" readonly>${escapeHtml(result.stdout)}</textarea>
        </div>
      `
      : '';

    return `
      <div class="test-card ${statusClass} ${runningClass} ${collapsedClass}" data-id="${id}">
        <div class="test-card__header" data-action="toggle" data-id="${id}">
          <span class="test-card__chevron">${ICONS.chevron}</span>
          <span class="test-card__label">${escapeHtml(label)}</span>
          <div class="test-card__right">
            <div class="test-card__actions">
              <button type="button" class="btn btn--icon btn--run-one test-card__run" data-action="run-one" data-id="${id}" title="Run this test" aria-label="Run this test" ${runBtnDisabled}>
                ${ICONS.play}
              </button>
              <button type="button" class="btn btn--icon btn--danger test-card__delete" data-action="delete" data-id="${id}" title="Delete test case" aria-label="Delete test case">
                ${ICONS.trash}
              </button>
            </div>
            ${metricsHtml}
            ${verdictHtml}
          </div>
        </div>
        <div class="test-card__body">
          <div>
            <div class="test-card__field-label">Input</div>
            <textarea class="test-card__textarea" data-field="input" data-id="${id}" placeholder="(empty)">${escapeHtml(tc.input)}</textarea>
          </div>
          <div>
            <div class="test-card__field-label">Expected Output</div>
            <textarea class="test-card__textarea" data-field="expectedOutput" data-id="${id}" placeholder="Expected output...">${escapeHtml(tc.expectedOutput)}</textarea>
          </div>
          ${actualOutputHtml}
          ${bodyExtra}
        </div>
      </div>
    `;
  }

  function renderDiff(expected, actual) {
    const expLines = (expected || '').replaceAll('\r\n', '\n').split('\n');
    const actLines = (actual || '').replaceAll('\r\n', '\n').split('\n');
    const maxLen = Math.max(expLines.length, actLines.length);

    let expHtml = '';
    let actHtml = '';

    for (let i = 0; i < maxLen; i++) {
      const e = expLines[i] ?? '';
      const a = actLines[i] ?? '';
      const match = e.trimEnd() === a.trimEnd();
      const cls = match ? 'diff-line--match' : 'diff-line--added';
      const clsA = match ? 'diff-line--match' : 'diff-line--removed';

      expHtml += `<div class="${cls}">${escapeHtml(e) || ' '}</div>`;
      actHtml += `<div class="${clsA}">${escapeHtml(a) || ' '}</div>`;
    }

    return `
      <div class="diff-view">
        <div class="diff-view__panel">
          <div class="diff-view__header diff-view__header--expected">Expected</div>
          <div class="diff-view__content">${expHtml}</div>
        </div>
        <div class="diff-view__panel">
          <div class="diff-view__header diff-view__header--actual">Actual</div>
          <div class="diff-view__content">${actHtml}</div>
        </div>
      </div>
    `;
  }

  function renderSummaryBar() {
    const results = Object.values(state.results).filter(r => !r._needsInput);
    if (results.length === 0) {
      $summaryBar.classList.add('hidden');
      return;
    }
    $summaryBar.classList.remove('hidden');

    const counts = { AC: 0, WA: 0, TLE: 0, MLE: 0, RE: 0, CE: 0 };
    let totalTime = 0;
    let peakMem = 0;
    results.forEach(r => {
      // Only tally known verdicts — avoids polluting the counts object with
      // arbitrary keys from a crafted message.
      if (VALID_VERDICTS.has(r.status)) { counts[r.status]++; }
      totalTime += typeof r.executionTimeMs === 'number' ? r.executionTimeMs : 0;
      if (typeof r.memoryKb === 'number' && r.memoryKb > peakMem) { peakMem = r.memoryKb; }
    });

    $summaryBar.innerHTML = `
      ${Object.entries(counts).filter(([, v]) => v > 0).map(([k, v]) => `
        <div class="summary-bar__stat">
          <span class="summary-bar__dot summary-bar__dot--${k.toLowerCase()}"></span>
          ${v} ${k}
        </div>
      `).join('')}
      <div class="summary-bar__spacer"></div>
      ${peakMem > 0 ? `<div class="summary-bar__total-time">${ICONS.memory} Peak: ${formatMemory(peakMem)}</div>` : ''}
      <div class="summary-bar__total-time">${ICONS.clock} Total: ${totalTime} ms</div>
    `;
  }

  /* ==========================
     EVENT LISTENERS
     ========================== */

  /**
   * Delegated listeners — bound ONCE to the list container instead of to every
   * card on every render. This keeps re-renders cheap and avoids leaking
   * listeners as cards are added/removed.
   */
  function setupDelegatedListeners() {
    $testList.addEventListener('click', (e) => {
      const runOneEl = e.target.closest('[data-action="run-one"]');
      if (runOneEl) {
        const id = runOneEl.dataset.id;
        if (state.isRunning || state.runningIds.has(id)) { return; }
        const tc = state.testCases.find(t => t.id === id);
        if (!tc) { return; }
        if (!tc.input.trim()) {
          state.results[id] = { _needsInput: true };
          updateTestCard(id);
          return;
        }
        delete state.results[id];
        state.runningIds.add(id);
        updateTestCard(id);
        renderToolbar();
        renderHeader();
        vscode.postMessage({
          type: 'runOne',
          testCase: tc,
          timeLimit: state.timeLimit,
          memoryLimit: state.memoryLimit,
        });
        return;
      }

      const deleteEl = e.target.closest('[data-action="delete"]');
      if (deleteEl) {
        const id = deleteEl.dataset.id;
        state.testCases = state.testCases.filter(tc => tc.id !== id);
        delete state.results[id];
        vscode.postMessage({ type: 'deleteTestCase', id });
        render();
        return;
      }

      const toggleEl = e.target.closest('[data-action="toggle"]');
      if (toggleEl) {
        toggleEl.closest('.test-card')?.classList.toggle('test-card--collapsed');
      }
    });

    $testList.addEventListener('change', (e) => {
      const el = e.target.closest('[data-field][data-id]');
      if (!el) { return; }
      const { id, field } = el.dataset;
      const tc = state.testCases.find(t => t.id === id);
      if (tc) {
        tc[field] = el.value;
        // Clear the "Add input" warning once the user has provided input.
        if (field === 'input' && el.value.trim() && state.results[id]?._needsInput) {
          delete state.results[id];
          updateTestCard(id);
        }
        vscode.postMessage({ type: 'updateTestCase', id, field, value: el.value });
      }
    });
  }

  // Run All
  $runAllBtn.addEventListener('click', () => {
    if (state.isRunning || state.runningIds.size > 0) { return; }
    const toRun = state.testCases.filter(tc => tc.input.trim() !== '');
    const noInput = state.testCases.filter(tc => tc.input.trim() === '');

    state.results = {};
    for (const tc of noInput) { state.results[tc.id] = { _needsInput: true }; }

    if (toRun.length === 0) {
      render();
      return;
    }

    state.isRunning = true;
    const tlParsed = Number.parseInt($timeLimitInput.value, 10);
    const mlParsed = Number.parseInt($memoryLimitInput.value, 10);
    state.timeLimit = Number.isFinite(tlParsed) && tlParsed > 0 ? tlParsed : 3000;
    state.memoryLimit = Number.isFinite(mlParsed) && mlParsed > 0 ? mlParsed : 256;
    $runAllBtn.classList.add('is-running');
    render();

    vscode.postMessage({
      type: 'runAll',
      testCases: toRun,
      timeLimit: state.timeLimit,
      memoryLimit: state.memoryLimit,
    });
  });

  // Add test case
  $addTestBtn.addEventListener('click', () => {
    const id = 'tc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const tc = { id, input: '', expectedOutput: '' };
    state.testCases.push(tc);
    vscode.postMessage({ type: 'addTestCase', testCase: tc });
    render();

    // Scroll to the new card and focus input
    setTimeout(() => {
      const card = selectCardById(id);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const textarea = card.querySelector('.test-card__textarea[data-field="input"]');
        if (textarea) { textarea.focus(); }
      }
    }, 50);
  });

  // Collapse / expand all
  $collapseAllBtn.addEventListener('click', () => {
    const cards = [...$testList.querySelectorAll('.test-card')];
    if (cards.length === 0) { return; }
    const allCollapsed = cards.every(c => c.classList.contains('test-card--collapsed'));
    cards.forEach(c => {
      c.classList.toggle('test-card--collapsed', !allCollapsed);
    });
  });

  // Time limit
  $timeLimitInput.addEventListener('change', () => {
    const v = Number.parseInt($timeLimitInput.value, 10);
    state.timeLimit = Number.isFinite(v) && v > 0 ? v : 3000;
  });

  // Memory limit
  $memoryLimitInput.addEventListener('change', () => {
    const v = Number.parseInt($memoryLimitInput.value, 10);
    state.memoryLimit = Number.isFinite(v) && v > 0 ? v : 256;
  });



  /* ==========================
     MESSAGE HANDLING
     ========================== */

  window.addEventListener('message', (event) => {
    // VS Code extension-host messages carry a vscode-webview: origin.
    // Reject anything that explicitly identifies itself as a different origin
    // (the strict CSP already blocks external scripts and iframes, but this
    // is the defence-in-depth origin check SonarLint S2819 asks for).
    if (event.origin && !event.origin.startsWith('vscode-webview:')) { return; }
    if (!event.data || typeof event.data.type !== 'string') { return; }
    const msg = event.data;

    switch (msg.type) {
      case 'init':
        state.testCases = msg.testCases || [];
        state.filePath = msg.filePath;
        state.fileName = msg.fileName;
        state.langId = msg.langId;
        state.langName = msg.langName;
        if (typeof msg.timeLimit === 'number') { state.timeLimit = msg.timeLimit; }
        if (typeof msg.memoryLimit === 'number') { state.memoryLimit = msg.memoryLimit; }
        state.results = {};
        state.isRunning = false;
        state.runningIds = new Set();
        render();
        break;

      case 'fileChanged':
        state.filePath = msg.filePath;
        state.fileName = msg.fileName;
        state.langId = msg.langId;
        state.langName = msg.langName;
        state.testCases = msg.testCases || [];
        state.results = {};
        state.isRunning = false;
        state.runningIds = new Set();
        render();
        break;

      case 'testResult':
        state.results[msg.testCaseId] = msg.result;
        updateTestCard(msg.testCaseId);
        renderSummaryBar();
        renderToolbar();
        break;

      case 'runOneDone':
        state.runningIds.delete(msg.id);
        updateTestCard(msg.id);
        renderHeader();
        break;

      case 'allDone':
        state.isRunning = false;
        $runAllBtn.classList.remove('is-running');
        render();
        break;

      case 'triggerRunAll':
        $runAllBtn.click();
        break;

      case 'error':
        state.isRunning = false;
        state.runningIds = new Set();
        $runAllBtn.classList.remove('is-running');
        render();
        // Show inline error
        $summaryBar.classList.remove('hidden');
        $summaryBar.innerHTML = `<div class="summary-bar__stat summary-bar__stat--error">⚠ ${escapeHtml(msg.message)}</div>`;
        break;
    }
  });

  /* ==========================
     UTILITIES
     ========================== */

  function escapeHtml(str) {
    if (!str) { return ''; }
    return str
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  /** Format a kilobyte memory value into a compact, readable string. */
  function formatMemory(kb) {
    if (typeof kb !== 'number' || !Number.isFinite(kb) || kb <= 0) { return '0 KB'; }
    if (kb >= 1024) {
      const mb = kb / 1024;
      return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
    }
    return `${Math.round(kb)} KB`;
  }


  /* ---- Initial setup ---- */
  setupDelegatedListeners();
  vscode.postMessage({ type: 'ready' });
})();
