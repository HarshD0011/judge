# Changelog

All notable changes to CP Code Judge are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [1.2.0] — 2026-06-30

### Added
- **Windows memory enforcement** — memory is now monitored on all three platforms. Windows uses `tasklist /fo csv` to sample the Working Set every 250 ms; processes that exceed the memory limit are killed and receive an ![MLE](https://img.shields.io/badge/MLE-58a6ff?style=flat-square) verdict. Linux continues to use `/proc/<pid>/status` (VmHWM peak) and macOS uses `ps -o rss=`.
- **Run One** button per test card — run a single test without triggering the full suite.
- **Collapse / expand all** toggle in the toolbar.
- **Staggered card entrance** animations on initial load and new test case add.
- **Diff view stacking** — on very narrow sidebars (< 290 px) the expected / actual diff panels stack vertically instead of sitting side by side.
- **Container-query responsive layout** — the panel now responds to its own width rather than the VS Code viewport width, so cards and metrics adapt correctly at any sidebar size.
- **Atomic test-case file writes** — test cases are now saved via write-to-temp-then-rename so a crash mid-write cannot corrupt the `.testcases.json` file.
- **Pending-edit flush on file switch** — edits debounced for disk write are now flushed immediately when the active file changes, so no in-flight edits are silently dropped.
- **Message origin verification** in the webview — messages from non-webview origins are rejected (defence-in-depth alongside the existing strict CSP).

### Changed
- **Two-row header** — logo / file name / language badge occupy the first row; time-limit and memory-limit inputs occupy a dedicated second row. The previous single-row flex-wrap layout caused items to jump unpredictably when the sidebar was resized.
- **Card update animation** — when a result arrives for an existing card the slide-in animation is suppressed; only the brief status-flash plays. Previously every incoming result caused the card to re-enter from below (visible glitch).
- **Card expand / collapse** is now smooth in both directions — the expanded state now has an explicit `max-height: 1200px` so the CSS transition has a numeric target; previously the expand snapped open instantly while collapse was smooth.
- **Removed label field** from test cases — the auto-numbered label "Test #N" is generated from position and requires no user input.
- **IO serialisation** replaced the ever-growing promise chain with an explicit queue + drain loop, preventing unbounded memory growth with large test suites.
- **Memory poll interval** reduced from 100 ms to 250 ms to lower steady-state CPU overhead on long-running tests.

### Fixed
- **UI permanently locked** — when "Run One" cancelled an in-progress "Run All", `allDone` was never sent and `state.isRunning` stayed `true` forever, disabling the Run All button until the panel was reloaded.
- **Output cap off-by-one** — stdout and stderr are now capped at exactly 1 MB; the previous implementation could accumulate up to 1 MB plus one additional chunk before killing the process.
- **`parseInt` silent fallback** — time-limit and memory-limit inputs now use an explicit `Number.isFinite` check so that invalid values (e.g. `NaN` from a cleared field) are detected and replaced with the configured default rather than silently becoming `0`.
- **Temp directory leak on compile failure** — a compile error path now cleans up the scratch directory before returning the CE result.
- **`webviewView.onDidDispose` not in disposables** — the handler is now tracked in `_disposables` so it is unregistered when the extension deactivates before the webview is destroyed.
- **Stale `runWhenReady` flag** — `_runWhenReady` is now explicitly cleared in `dispose()` so a queued "run on load" request cannot fire into a recycled webview after the panel is reopened.

---

## [1.1.0] — 2024-11-15

### Added
- **MLE verdict** — Memory Limit Exceeded detection using `/proc/<pid>/status` (Linux VmHWM) and `ps -o rss=` (macOS).
- **Memory usage** shown as a metric chip on each result card.
- Per-test memory-limit input in the panel header.
- `cpJudge.defaultMemoryLimitMb` and `cpJudge.resourceLimits` settings.
- **Parallel execution** for compiled languages (configurable via `cpJudge.maxParallelism`).

### Changed
- Execution stats now show both time and memory per card.
- Parallelism is automatically reduced for long time limits to avoid sustained CPU pressure.

---

## [1.0.0] — 2024-10-01

### Added
- Core judging loop: compile → run → verdict.
- Verdicts: **AC**, **WA**, **TLE**, **RE**, **CE**.
- Side-by-side diff view for Wrong Answer cases.
- Compile error display for CE cases.
- Add / delete test cases from the panel.
- Test cases persisted to `<filename>.testcases.json` alongside the solution file.
- Keyboard shortcuts: `Cmd/Ctrl+Alt+J` (open panel), `Cmd/Ctrl+Alt+R` (run all).
- Language support: C++, Python 3, Java, JavaScript (Node).
- Strict Content Security Policy in the webview — no external network fetches.
- Untrusted workspace support — viewing and editing test cases allowed; running code blocked until the workspace is trusted.
