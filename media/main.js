/* CP Judge panel. Test data and results live only in this webview session. */
(function () {
  const vscode = acquireVsCodeApi();
  const VERDICTS = {
    AC: 'Accepted', WA: 'Wrong answer', TLE: 'Time limit exceeded',
    MLE: 'Memory limit exceeded', RE: 'Runtime error', CE: 'Compilation error',
  };
  const VALID_VERDICTS = new Set(Object.keys(VERDICTS));
  const ICONS = {
    check: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 8 3 3 5-6"/></svg>',
    cross: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m4 4 8 8m0-8-8 8"/></svg>',
    clock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
    pending: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5"/></svg>',
    play: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>',
  };
  const $ = (id) => document.getElementById(id);
  const state = {
    testCases: [], results: Object.create(null), filePath: null, fileName: null, langName: null,
    isRunning: false, runningIds: new Set(), selectedId: null, editing: false,
    timeLimit: 3000, memoryLimit: 256, lastRunAt: null, error: null,
    contextId: null, trusted: false, maxTestCases: 0, maxFieldLength: 0,
  };
  const busy = () => state.isRunning || state.runningIds.size > 0;
  const canRun = () => state.trusted && state.langName;
  const post = message => vscode.postMessage({ ...message, contextId: state.contextId });
  const results = () => state.testCases.map(tc => state.results[tc.id]).filter(r => r && VALID_VERDICTS.has(r.status));
  const status = (id) => VALID_VERDICTS.has(state.results[id]?.status) ? state.results[id].status : '';

  function render() {
    renderHeader();
    renderProgress();
    renderCases();
    renderDetail();
    renderFooter();
  }

  function renderHeader() {
    $('file-name').textContent = state.fileName || 'No file open';
    $('file-name').title = state.filePath || '';
    $('file-description').textContent = !state.fileName ? 'Open a solution to get started' :
      !state.langName ? 'Choose a supported language to run cases' :
        !state.trusted ? 'Running is disabled in Restricted Mode' : 'Local test suite';
    $('lang-badge').textContent = state.langName || '';
    $('lang-badge').classList.toggle('hidden', !state.langName);
    $('time-limit-input').value = state.timeLimit;
    $('memory-limit-input').value = state.memoryLimit;
    $('time-limit-input').disabled = busy();
    $('memory-limit-input').disabled = busy();
    $('add-test-btn').disabled = busy() || !state.fileName || state.testCases.length >= state.maxTestCases;
    $('add-test-btn').title = state.maxTestCases && state.testCases.length >= state.maxTestCases
      ? `Up to ${state.maxTestCases} test cases per file` : '';
    $('run-all-btn').disabled = busy() || !canRun() || !state.testCases.length;
    $('run-all-btn').classList.toggle('is-running', busy());
    $('run-all-btn').setAttribute('aria-busy', String(busy()));
    $('run-all-label').textContent = busy() ? 'Running cases…' : 'Run all cases';
    $('run-all-btn').title = !state.langName ? 'Open a supported source file to run cases' :
      !state.trusted ? 'Trust the workspace to run cases' : !state.testCases.length ? 'Add a test case to get started' : 'Run all cases (Cmd+Alt+R / Ctrl+Alt+R)';
  }

  function renderProgress() {
    const total = state.testCases.length;
    const current = results();
    const passed = current.filter(r => r.status === 'AC').length;
    const failed = current.filter(r => r.status !== 'AC');
    $('progress-count').textContent = `${passed}/${total}`;
    $('progress-ring').setAttribute('aria-valuemax', String(total));
    $('progress-ring').setAttribute('aria-valuenow', String(passed));
    $('progress-ring').setAttribute('aria-valuetext', `${passed} of ${total} cases passed`);
    // CSSOM property assignment works under the webview's strict CSP.
    $('progress-value').style.strokeDasharray = `${total ? passed / total * 100 : 0} 100`;
    $('summary-title').textContent = busy() ? 'Judging your solution' : state.error ? 'Run interrupted' :
      passed === total && total > 0 ? 'All cases accepted' : failed.length ? 'Not yet accepted' : 'Ready to run';
    const descriptions = { WA: 'wrong', TLE: 'time limit', MLE: 'memory limit', RE: 'runtime error', CE: 'compile error' };
    const breakdown = Object.entries(descriptions).map(([key, label]) => {
      const count = failed.filter(r => r.status === key).length;
      return count ? `${count} ${label}${count > 1 && (key === 'RE' || key === 'CE') ? 's' : ''}` : '';
    }).filter(Boolean);
    $('summary-text').textContent = state.isRunning ? `${current.length} of ${total} cases finished` :
      busy() ? 'Running the selected case' :
      state.error ? 'Review the error below and try again' :
          breakdown.length ? breakdown.join(' · ') : passed === total && total > 0 ? `${total} of ${total} passed` :
            total ? `${total} case${total === 1 ? '' : 's'} ready to run` : 'Add your first test case';
  }

  function resultIcon(verdict, running = false) {
    if (running) { return '<span class="spinner"></span>'; }
    return ICONS[verdict === 'AC' ? 'check' : verdict === 'TLE' ? 'clock' : verdict ? 'cross' : 'pending'];
  }

  function timing(result) {
    const ms = Number.isFinite(result.executionTimeMs) ? result.executionTimeMs : 0;
    const cpu = result.timingMode === 'cpu';
    const text = cpu && ms < 1 ? '<1' : cpu ? ms.toFixed(1).replace(/\.0$/, '') : String(Math.round(ms));
    const title = cpu ? `Submitted-process CPU time: ${ms.toFixed(3)} ms. Elapsed: ${(result.wallTimeMs ?? ms).toFixed(1)} ms. Compilation and cleanup excluded.` :
      'Elapsed runtime (CPU accounting unavailable). Compilation and cleanup excluded.';
    return { text: `${text} ms`, mode: cpu ? 'CPU' : 'wall', title };
  }

  function renderRow(tc, index) {
    const verdict = status(tc.id);
    const running = (state.isRunning || state.runningIds.has(tc.id)) && !state.results[tc.id];
    const selected = state.selectedId === tc.id;
    const result = state.results[tc.id];
    const time = verdict && verdict !== 'CE' ? timing(result) : null;
    const label = running ? 'Running' : VERDICTS[verdict] || 'Not run';
    return `<li class="test-case" data-id="${escapeHtml(tc.id)}">
      <button type="button" class="case-row ${selected ? 'is-selected' : ''} ${verdict ? `verdict-${verdict.toLowerCase()}` : ''}"
        data-action="select" data-id="${escapeHtml(tc.id)}" aria-expanded="${selected}" aria-controls="case-detail" aria-label="Case ${index + 1}: ${label}">
        <span class="status-icon" aria-hidden="true">${resultIcon(verdict, running)}</span>
        <span class="case-row__name">Case #${index + 1}</span>
        ${verdict ? `<span class="verdict-badge">${verdict}</span>` : ''}
        <span class="case-row__time" ${time ? `title="${escapeHtml(time.title)}"` : ''}>${time ? `${escapeHtml(time.text)} <small>${time.mode}</small>` : running ? 'Running…' : '—'}</span>
      </button>
    </li>`;
  }

  function renderCases() {
    $('test-list').innerHTML = state.testCases.map(renderRow).join('');
    $('empty-state').classList.toggle('hidden', state.testCases.length > 0);
    if (!state.fileName) {
      $('empty-state').querySelector('h3').textContent = 'No source file open';
      $('empty-state').querySelector('p').textContent = 'Open a C, C++, Rust, Go, Python, Java, or JavaScript file to get started.';
    } else {
      $('empty-state').querySelector('h3').textContent = 'No test cases yet';
      $('empty-state').querySelector('p').textContent = 'Add an input and expected output to start testing your solution.';
    }
  }

  function updateRow(id) {
    const index = state.testCases.findIndex(tc => tc.id === id);
    if (index < 0) { return; }
    const row = [...$('test-list').children].find(el => el.dataset.id === id);
    if (!row) { return; }
    const template = document.createElement('template');
    template.innerHTML = renderRow(state.testCases[index], index);
    const focused = row.contains(document.activeElement);
    row.replaceWith(template.content.firstElementChild);
    if (focused) { [...$('test-list').children].find(el => el.dataset.id === id)?.querySelector('button').focus(); }
  }

  function renderDetail() {
    const tc = state.testCases.find(tc => tc.id === state.selectedId);
    $('case-detail').classList.toggle('hidden', !tc);
    if (!tc) { $('case-detail').replaceChildren(); return; }
    const index = state.testCases.indexOf(tc) + 1;
    const verdict = status(tc.id);
    const result = state.results[tc.id];
    const editing = state.editing || !verdict;
    $('case-detail').className = `case-detail ${verdict && !editing ? `verdict-${verdict.toLowerCase()}` : ''}`;
    const disabled = busy() ? 'disabled' : '';
    let content;
    if (editing) {
      content = `<div class="case-editor">
        <label class="field-label" for="case-input">Input</label>
        <textarea id="case-input" data-field="input" spellcheck="false" maxlength="${state.maxFieldLength}" placeholder="Optional standard input" ${disabled}></textarea>
        <label class="field-label" for="case-expected">Expected output</label>
        <textarea id="case-expected" data-field="expectedOutput" spellcheck="false" maxlength="${state.maxFieldLength}" placeholder="Expected standard output" ${disabled}></textarea>
      </div>`;
    } else if (verdict === 'WA') {
      content = renderDiff(tc.expectedOutput, result.stdout);
    } else if (verdict === 'CE' || verdict === 'RE') {
      const diagnostic = verdict === 'CE' ? 'Compiler output' :
        result.outputLimitExceeded ? 'Output exceeded the 1 MB stream limit' :
          result.exitCode == null ? 'Process terminated' : `Process exited with code ${result.exitCode}`;
      content = `<div class="field-label">${escapeHtml(diagnostic)}</div>
        <pre class="error-output">${escapeHtml(result.compileError || result.stderr || 'No error output was captured.')}</pre>`;
    } else {
      content = verdict === 'AC' ? `<div class="field-label expected-label">Output</div><pre class="output">${escapeHtml(result.stdout) || '(empty output)'}</pre>` :
        `<p class="detail-note">${verdict === 'TLE' ? `This case exceeded the ${result.timeLimitKind === 'cpu' ? 'CPU time limit' :
          result.timingMode === 'cpu' ? 'elapsed-time watchdog' : 'elapsed-time limit'}.` : 'This case exceeded the memory limit.'} Adjust the limits above or review your solution.</p>`;
    }
    const time = result && verdict && verdict !== 'CE' ? timing(result) : null;
    const memoryTitle = result?.memoryIsPeak ? 'Peak resident memory recorded at process exit' : 'Highest captured sample; actual peak may be higher';
    $('case-detail').innerHTML = `
      <header class="case-detail__header">
        <span class="detail-icon status-icon" aria-hidden="true">${resultIcon(editing ? '' : verdict)}</span>
        <div><h2>${editing ? `Case #${index}` : VERDICTS[verdict]}</h2><p>${editing ? 'Input & expected output' : `on case #${index} of ${state.testCases.length}`}</p></div>
        <button type="button" class="btn btn--icon detail-close" data-action="close" aria-label="Close case details">${ICONS.cross}</button>
      </header>
      <div class="case-detail__body">
        ${content}
        ${!editing && result?.outputPreviewTruncated ? '<p class="detail-note">The output preview is truncated.</p>' : ''}
        ${!editing && (time || result?.memoryKb != null) ? `<p class="detail-measurements">${time ? `<span title="${escapeHtml(time.title)}">${escapeHtml(time.text)} ${time.mode}</span>` : ''}${result?.memoryKb != null ? `<span title="${memoryTitle}">${formatMemory(result.memoryKb)} ${result.memoryIsPeak ? 'peak' : 'sampled'}</span>` : verdict !== 'CE' ? '<span>Memory N/A</span>' : ''}</p>` : ''}
        <div class="detail-actions">
          <button type="button" class="btn btn--primary" data-action="run-one" ${busy() || !canRun() ? 'disabled' : ''}>${ICONS.play} Run case</button>
          ${editing ? '' : `<button type="button" class="btn btn--secondary" data-action="edit" ${disabled}>Edit case</button>`}
          <button type="button" class="btn btn--danger" data-action="delete" ${disabled} aria-label="Delete case ${index}">Delete</button>
        </div>
      </div>`;
    if (editing) {
      $('case-input').value = tc.input;
      $('case-expected').value = tc.expectedOutput;
    }
  }

  function renderDiff(expected, actual) {
    const previewLength = 64 * 1024;
    const lineLimit = 400;
    const normalize = value => (value || '').slice(0, previewLength).replaceAll('\r\n', '\n').trimEnd().split('\n', lineLimit + 1);
    const exp = normalize(expected);
    const act = normalize(actual);
    let left = '', right = '';
    const visibleLines = Math.max(exp.length, act.length);
    for (let i = 0; i < Math.min(lineLimit, visibleLines); i++) {
      const same = (exp[i] ?? '').trimEnd() === (act[i] ?? '').trimEnd();
      left += `<div class="${same ? '' : 'diff-added'}">${escapeHtml(exp[i] ?? '') || ' '}</div>`;
      right += `<div class="${same ? '' : 'diff-removed'}">${escapeHtml(act[i] ?? '') || ' '}</div>`;
    }
    return `<div class="diff-view"><div><h3 class="field-label expected-label">Expected</h3><pre class="output">${left}</pre></div>
      <div><h3 class="field-label actual-label">Actual</h3><pre class="output">${right}</pre></div></div>
      <p class="detail-note">${visibleLines > lineLimit || expected.length > previewLength ?
        'Showing the start of the comparison. ' : ''}Trailing whitespace is ignored.</p>`;
  }

  function renderFooter() {
    const current = results();
    $('summary-bar').classList.toggle('hidden', !current.length);
    let cpu = 0, wall = 0, cpuCount = 0, wallCount = 0;
    current.filter(r => r.status !== 'CE').forEach(r => {
      if (r.timingMode === 'cpu') { cpu += r.executionTimeMs || 0; cpuCount++; }
      else { wall += r.executionTimeMs || 0; wallCount++; }
    });
    const memories = current.filter(r => r.memoryKb != null);
    const allPeaks = memories.length > 0 && memories.every(r => r.memoryIsPeak);
    const memory = memories.length ? Math.max(...memories.map(r => r.memoryKb)) : null;
    const timeValue = cpuCount ? cpu < 1 ? '&lt;1 ms' : formatDuration(cpu) : wallCount ? formatDuration(wall) : '—';
    $('summary-bar').innerHTML = `<div class="metric" title="Sum of test runtimes. Compilation and cleanup excluded; parallel tests can overlap.">
        <span>${cpuCount ? 'CPU TIME' : 'WALL TIME'}</span><strong>${timeValue}</strong>${cpuCount && wallCount ? `<small>+ ${formatDuration(wall)} wall</small>` : ''}</div>
      <div class="metric" title="${allPeaks ? 'Largest recorded peak resident memory across tests' : 'Largest available resident memory reading; sampled readings can miss the peak'}">
        <span>${allPeaks ? 'PEAK MEM' : 'MEMORY'}</span><strong>${memory == null ? 'N/A' : formatMemory(memory)}</strong></div>
      <div class="metric"><span>PASSED</span><strong>${current.filter(r => r.status === 'AC').length}/${state.testCases.length}</strong></div>`;
    updateLastRun();
    $('run-error').classList.toggle('hidden', !state.error);
    $('run-error').textContent = state.error || '';
  }

  function updateLastRun() {
    const seconds = state.lastRunAt ? (Date.now() - state.lastRunAt) / 1000 : 0;
    const age = seconds < 60 ? 'just now' : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : `${Math.floor(seconds / 3600)} hr ago`;
    $('last-run').textContent = busy() ? 'Running · results update live' : state.lastRunAt ? `Last run · ${age}` : 'No runs yet';
  }

  function startRun(id = null) {
    if (busy() || !canRun()) { return; }
    const chosen = id ? state.testCases.filter(tc => tc.id === id) : state.testCases;
    if (!chosen.length) { return; }
    state.error = null;
    if (!id) { state.results = Object.create(null); state.selectedId = null; state.editing = false; }
    for (const tc of chosen) { delete state.results[tc.id]; }
    if (id) { state.runningIds.add(id); }
    else { state.isRunning = true; }
    render();
    post({ type: id ? 'runOne' : 'runAll', id: id ?? undefined, timeLimit: state.timeLimit, memoryLimit: state.memoryLimit });
  }

  $('test-list').addEventListener('click', event => {
    const row = event.target.closest('[data-action="select"]');
    if (!row) { return; }
    state.selectedId = state.selectedId === row.dataset.id ? null : row.dataset.id;
    state.editing = false;
    renderCases();
    renderDetail();
    if (state.selectedId) { $('case-detail').scrollIntoView({ block: 'nearest' }); }
    // Keep the row focused after rendering so keyboard navigation stays in the list.
    [...$('test-list').children].find(el => el.dataset.id === row.dataset.id)?.querySelector('button').focus({ preventScroll: true });
  });

  $('case-detail').addEventListener('click', event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) { return; }
    if (action === 'close') {
      const id = state.selectedId;
      state.selectedId = null;
      renderCases(); renderDetail();
      [...$('test-list').children].find(el => el.dataset.id === id)?.querySelector('button').focus();
    } else if (!busy() && action === 'run-one') { startRun(state.selectedId); }
    else if (!busy() && action === 'edit') { state.editing = true; renderDetail(); $('case-input')?.focus(); }
    else if (!busy() && action === 'delete') {
      const id = state.selectedId;
      state.testCases = state.testCases.filter(tc => tc.id !== id);
      delete state.results[id];
      state.selectedId = null;
      post({ type: 'deleteTestCase', id });
      render();
      $('add-test-btn').focus();
    }
  });

  $('case-detail').addEventListener('input', event => {
    const field = event.target.dataset.field;
    if (!['input', 'expectedOutput'].includes(field) || busy()) { return; }
    const tc = state.testCases.find(tc => tc.id === state.selectedId);
    if (!tc) { return; }
    tc[field] = event.target.value;
    delete state.results[tc.id];
    updateRow(tc.id); renderProgress(); renderFooter();
    post({ type: 'updateTestCase', id: tc.id, field, value: event.target.value });
  });
  $('run-all-btn').addEventListener('click', () => startRun());
  $('add-test-btn').addEventListener('click', () => {
    if (busy() || !state.fileName || state.testCases.length >= state.maxTestCases) { return; }
    const tc = { id: 'tc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), input: '', expectedOutput: '' };
    state.testCases.push(tc);
    state.selectedId = tc.id;
    state.editing = true;
    post({ type: 'addTestCase', testCase: tc });
    render();
    $('case-detail').scrollIntoView({ block: 'nearest' });
    $('case-input')?.focus({ preventScroll: true });
  });

  function bindLimit(id, key, min, max, fallback) {
    $(id).addEventListener('change', () => {
      const value = Number.parseInt($(id).value, 10);
      state[key] = Math.max(min, Math.min(max, Number.isFinite(value) ? value : fallback));
      $(id).value = state[key];
    });
  }
  bindLimit('time-limit-input', 'timeLimit', 500, 30000, 3000);
  bindLimit('memory-limit-input', 'memoryLimit', 16, 4096, 256);

  window.addEventListener('message', event => {
    if (event.origin && !event.origin.startsWith('vscode-webview:')) { return; }
    if (!event.data || typeof event.data.type !== 'string') { return; }
    const msg = event.data;
    if (['testResult', 'runDone', 'error'].includes(msg.type) && msg.contextId !== state.contextId) { return; }
    switch (msg.type) {
      case 'init':
      case 'fileChanged':
        state.testCases = msg.testCases || [];
        state.filePath = msg.filePath;
        state.fileName = msg.fileName;
        state.langName = msg.langName;
        state.contextId = msg.contextId;
        state.trusted = msg.trusted;
        state.maxTestCases = msg.maxTestCases;
        state.maxFieldLength = msg.maxFieldLength;
        if (typeof msg.timeLimit === 'number') { state.timeLimit = msg.timeLimit; }
        if (typeof msg.memoryLimit === 'number') { state.memoryLimit = msg.memoryLimit; }
        state.results = Object.create(null); state.isRunning = false; state.runningIds.clear();
        state.selectedId = null; state.editing = false; state.lastRunAt = null; state.error = null;
        render();
        break;
      case 'testResult':
        if (!state.testCases.some(tc => tc.id === msg.testCaseId) || !VALID_VERDICTS.has(msg.result?.status)) { return; }
        state.results[msg.testCaseId] = msg.result;
        updateRow(msg.testCaseId);
        if (state.selectedId === msg.testCaseId) { state.editing = false; renderDetail(); }
        renderProgress(); renderFooter();
        break;
      case 'runDone': {
        state.isRunning = false;
        state.runningIds.clear();
        if (!state.error) { state.lastRunAt = Date.now(); }
        // Select the first failure by case order, regardless of worker completion order.
        if (!msg.id && !state.selectedId) {
          state.selectedId = state.testCases.find(tc => status(tc.id) && status(tc.id) !== 'AC')?.id || null;
        }
        render();
        break;
      }
      case 'triggerRunAll': startRun(); break;
      case 'workspaceTrusted':
        state.trusted = true;
        renderHeader(); renderDetail();
        break;
      case 'error':
        state.error = msg.message;
        break;
    }
  });

  function escapeHtml(value) {
    return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  }
  function formatMemory(kb) {
    return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
  }
  function formatMs(ms) { return ms.toFixed(1).replace(/\.0$/, ''); }
  function formatDuration(ms) { return ms >= 1000 ? `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')} s` : `${formatMs(ms)} ms`; }
  setInterval(updateLastRun, 30000);
  render();
  vscode.postMessage({ type: 'ready' });
})();
