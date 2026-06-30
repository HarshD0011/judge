<div align="center">

# ⚡ CP Code Judge

**Compile, run, and judge your competitive programming solutions against test cases — without leaving VS Code.**

![Version](https://img.shields.io/badge/version-1.2.0-58a6ff?style=flat-square)
![VS Code](https://img.shields.io/badge/VS_Code-1.93+-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-3fb950?style=flat-square)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-8b949e?style=flat-square)

<br>

<img src="sample_image.png" alt="CP Judge panel showing a test case with input and expected output fields" width="320">

</div>

---

## ✨ Features

| | |
|---|---|
| 🏆 **Six verdict types** | AC · WA · TLE · MLE · RE · CE with colour-coded cards |
| 🔍 **Side-by-side diff** | Line-by-line expected vs. actual output on Wrong Answer |
| 📊 **Execution stats** | Time (ms) and memory (KB / MB) shown per test card |
| ▶️ **Run All / Run One** | Judge the whole suite or a single test with one click |
| ⚡ **Parallel execution** | Compiled languages run tests concurrently (configurable) |
| 💾 **Persistent test cases** | Auto-saved to `<file>.testcases.json` alongside your solution |
| 📐 **Responsive panel** | Layout adapts correctly at any sidebar width via container queries |
| 🎨 **Theme-adaptive UI** | Follows VS Code's active colour theme automatically |

---

## 🚀 Quick Start

1. Open a supported source file (`.cpp`, `.py`, `.java`, `.js`).
2. Press **`Cmd+Alt+J`** (macOS) or **`Ctrl+Alt+J`** (Windows/Linux) to open the CP Judge panel.
3. Click **＋ Add Test** and enter your input and expected output.
4. Press **`Cmd+Alt+R`** / **`Ctrl+Alt+R`** (or click **Run All**) to judge.
5. Verdicts, diffs, and stats appear inline on each card.

---

## 🏆 Verdicts

| Verdict | Meaning |
|---|---|
| ![AC](https://img.shields.io/badge/AC-Accepted-3fb950?style=flat-square) | Output matches expected output (trailing whitespace is ignored). |
| ![WA](https://img.shields.io/badge/WA-Wrong_Answer-f85149?style=flat-square) | Output differs — a line-by-line diff is shown directly on the card. |
| ![TLE](https://img.shields.io/badge/TLE-Time_Limit_Exceeded-d29922?style=flat-square) | Process did not finish within the configured time limit. |
| ![MLE](https://img.shields.io/badge/MLE-Memory_Limit_Exceeded-58a6ff?style=flat-square) | Resident memory (Working Set) exceeded the limit — enforced on all platforms. |
| ![RE](https://img.shields.io/badge/RE-Runtime_Error-e3b341?style=flat-square) | Process exited with a non-zero code; stderr is shown on the card. |
| ![CE](https://img.shields.io/badge/CE-Compile_Error-bc8cff?style=flat-square) | Compilation failed; the full compiler error output is shown. |

> Output comparison is whitespace-tolerant: trailing spaces and trailing blank lines are ignored.

---

## 🌐 Supported Languages

| Language | Compiler / Runtime | Compile command |
|---|---|---|
| C++ | `g++` | `g++ -O2 -o a.out <src>` |
| Python 3 | `python3` | *(interpreted — no compile step)* |
| Java | `javac` + `java` | `javac <src>` |
| JavaScript | `node` | *(interpreted — no compile step)* |

> The compiler / interpreter must be installed and available on your `PATH`.

---

## ⌨️ Keyboard Shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Open CP Judge panel | `Cmd+Alt+J` | `Ctrl+Alt+J` |
| Run all tests | `Cmd+Alt+R` | `Ctrl+Alt+R` |

---

## 💾 Test Case Files

Test cases live in a plain JSON file next to your solution — commit them alongside your code:

```
solution.cpp               ← your source file
solution.testcases.json    ← test cases (auto-managed by the extension)
```

```json
{
  "version": 1,
  "testCases": [
    {
      "id": "tc_1234_abc",
      "input": "5\n1 2 3 4 5",
      "expectedOutput": "15"
    }
  ]
}
```

---

## ⚙️ Configuration

All settings live under **Settings → Extensions → CP Code Judge** (`cpJudge.*`).

| Setting | Default | Description |
|---|---|---|
| `cpJudge.defaultTimeLimitMs` | `3000` | Per-test time limit in ms (500 – 30 000). Overridable per session in the panel header. |
| `cpJudge.defaultMemoryLimitMb` | `256` | Per-test memory limit in MB (16 – 4096). Exceeding this gives ![MLE](https://img.shields.io/badge/MLE-58a6ff?style=flat-square). |
| `cpJudge.maxParallelism` | `4` | Max compiled tests to run concurrently. Auto-capped at `(CPU cores − 1)` and reduced for long time limits. |
| `cpJudge.resourceLimits` | `false` | Apply `ulimit` memory/process caps on macOS/Linux. Off by default — strict caps can prevent some runtimes (e.g. the JVM) from starting. |

---

## 🔒 Security & Sandboxing

> ⚠️ **Only run code you trust.**

CP Code Judge compiles and executes the active file **directly on your machine with your own OS privileges**. It is a local convenience tool, **not** a hardened sandbox.

**❌ Not provided:**
- No container, VM, namespace, or filesystem isolation
- No network isolation  
- No syscall filtering

**✅ Best-effort protections in place:**
- Per-test **time limit** — process is killed on expiry
- Per-test **output cap** — 1 MB stdout + 1 MB stderr; process killed if exceeded
- Per-test **memory monitoring** on all platforms — samples Working Set (RSS on Linux/macOS via `/proc` and `ps`; Working Set on Windows via `tasklist`), reports ![MLE](https://img.shields.io/badge/MLE-58a6ff?style=flat-square) and kills when exceeded
- Optional **`ulimit` caps** via `cpJudge.resourceLimits` for an extra POSIX layer
- **Untrusted workspace guard** — judging is disabled in VS Code Restricted Mode

For genuinely untrusted code, run it inside a container (Docker/Podman) or OS sandbox instead.

---

## 📋 Requirements

- **VS Code 1.93** or later
- Compiler / interpreter on your `PATH`:
  - C++: `g++`
  - Python: `python3`
  - Java: `javac` and `java`
  - JavaScript: `node`

---

## ⚠️ Known Limitations

- **Windows memory monitoring uses Working Set** — sampled via `tasklist` (~50 ms per poll). Working Set can temporarily dip if the OS pages out memory, so it may undercount peak usage compared to Linux's kernel-tracked VmHWM. For most competitive programming solutions this is not a practical issue.
- **Large outputs are truncated** at 1 MB; the process is killed to protect the extension host from runaway memory.
- **Parallelism applies to compiled languages only** — Python and JavaScript run sequentially to avoid file contention on the script itself.
- **Test cases are per-file** — renaming or moving a solution does not automatically migrate its `.testcases.json`.

---

## 📝 Release Notes

See [CHANGELOG.md](CHANGELOG.md) for the full history.

### 1.2.0 — Latest

- 🎨 **Responsive layout overhaul** — two-row header, container-query breakpoints, smooth card expand/collapse, no re-animation glitch on result arrival
- ▶️ **Run One** button per test card
- 💾 **Atomic file writes** — write-then-rename prevents `.testcases.json` corruption on crash
- 🔄 **Pending-edit flush on file switch** — in-flight debounced edits are never dropped
- 🐛 Multiple fixes: UI unlock bug, output cap, `parseInt` validation, dispose lifecycle

### 1.1.0

- ![MLE](https://img.shields.io/badge/MLE-58a6ff?style=flat-square) verdict with memory enforcement on macOS / Linux / Windows
- Parallel test execution for compiled languages
- Memory usage metric per result card

### 1.0.0

- Initial release: core judging loop, diff view, execution stats, C++ / Python / Java / JavaScript
