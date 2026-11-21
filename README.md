<div align="center">

# ⚡ CP Code Judge

**Compile, run, and judge your competitive programming solutions against test cases — without leaving VS Code.**

![Version](https://img.shields.io/badge/version-2.0.0-58a6ff?style=flat-square)
![VS Code](https://img.shields.io/badge/VS_Code-1.93+-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-3fb950?style=flat-square)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-8b949e?style=flat-square)

<br>

<img src="sample_image.png" alt="CP Code Judge 2.0.0 in light and dark themes, showing accepted sorting tests, a wrong-answer comparison, and CPU and peak-memory statistics" width="920">

*Preview of the redesigned 2.0.0 panel in light and dark themes. The left panel shows accepted cases and the right panel shows a wrong-answer comparison. Measurements vary by machine.*

</div>

---

## ✨ Features

| | |
|---|---|
| 🏆 **Six verdict types** | AC · WA · TLE · MLE · RE · CE in a compact case list with a progress ring |
| 🔍 **Side-by-side diff** | Select a case to inspect expected vs. actual output, diagnostics, and runtime stats |
| 📊 **Execution stats** | Explicit CPU or wall time per case, memory readings in the inspector, and totals below the list |
| ▶️ **Run all / Run case** | Judge the whole suite or rerun a selected case with one click |
| ⚡ **Parallel execution** | Compiled languages run tests concurrently (configurable) |
| **Session-only test cases** | Inputs and expected outputs stay in RAM; no automatic file saves |
| 📐 **Responsive panel** | Layout adapts correctly at any sidebar width via container queries |
| 🎨 **Theme-adaptive UI** | Follows VS Code's light, dark, and high-contrast themes automatically |

---

## Installation

Install **CP Code Judge** (`harshdhiman.cp-judge`) from [Open VSX](https://open-vsx.org/extension/harshdhiman/cp-judge) in a compatible editor.

You can also download a VSIX from [GitHub Releases](https://github.com/HarshD0011/judge/releases) and choose **Extensions → … → Install from VSIX…** in your editor. Pick the package matching your platform and architecture for native CPU accounting on macOS/Linux. The **universal** package works on Windows and other supported desktop platforms with wall-time accounting.

The extension requires VS Code 1.93+ or a compatible Node-based extension host, plus the compiler or runtime for your chosen language. Browser-only editors are not supported.

---

## 🚀 Quick Start

1. Open a supported source file (`.c`, `.cpp`, `.rs`, `.go`, `.py`, `.java`, `.js`).
2. Press **`Cmd+Alt+J`** (macOS) or **`Ctrl+Alt+J`** (Windows/Linux) to open the CP Judge panel.
3. Click **+ Add** and enter your input and expected output. Leave either field empty when the case needs no input or produces no output. Set the time and memory limits above **Run all cases** if needed.
4. Press **`Cmd+Alt+R`** / **`Ctrl+Alt+R`** (or click **Run all cases**) to judge.
5. Follow the progress ring and verdict list. The first failing case opens automatically. Select a case to inspect its output, choose **Edit case** to change it, or **Run case** to rerun it. Runtime and memory totals appear below the list.

The screenshot above uses a C++ sorting solution with six fixture cases. Its dark-theme example deliberately changes one expected value to demonstrate the wrong-answer diff.

> Test-case edits and results last only for the current extension session. Keep any fixtures you need in a `.testcases.json` file; the panel does not save edits to disk.

---

## 🏆 Verdicts

| Verdict | Meaning |
|---|---|
| ![AC](https://img.shields.io/badge/AC-Accepted-3fb950?style=flat-square) | Output matches expected output (trailing whitespace is ignored). |
| ![WA](https://img.shields.io/badge/WA-Wrong_Answer-f85149?style=flat-square) | Output differs — select the case to see expected and actual output with differing lines highlighted. |
| ![TLE](https://img.shields.io/badge/TLE-Time_Limit_Exceeded-d29922?style=flat-square) | The process exceeded its CPU budget or elapsed-time limit. |
| ![MLE](https://img.shields.io/badge/MLE-Memory_Limit_Exceeded-58a6ff?style=flat-square) | Measured resident memory (Working Set on Windows) exceeded the limit. Sampling may miss brief peaks. |
| ![RE](https://img.shields.io/badge/RE-Runtime_Error-e3b341?style=flat-square) | The process failed or exceeded the output limit. The inspector shows available diagnostics. |
| ![CE](https://img.shields.io/badge/CE-Compile_Error-bc8cff?style=flat-square) | Compilation failed; select the case to inspect compiler diagnostics. |

> Output comparison is whitespace-tolerant: trailing spaces and trailing blank lines are ignored.

---

## 🌐 Supported Languages

| Language | Compiler / Runtime | Compile command |
|---|---|---|
| C | `gcc` | `gcc -O2 -pipe -std=c17 -o a.out <src> -lm` |
| C++ | `g++` | `g++ -O2 -pipe -std=c++17 -o a.out <src>` |
| Rust | `rustc` | `rustc -O --edition=2021 -o a.out <src>` |
| Go | `go` | `go build -trimpath -o a.out <src>` |
| Python 3 | `python3` | *(interpreted — no compile step)* |
| Java | `javac` + `java` | `javac -proc:none -classpath <temporary directory> <src>` |
| JavaScript | `node` | *(interpreted, with `.mjs` for ECMAScript modules)* |

> The compiler / interpreter must be installed and available on your `PATH`.

C and C++ solutions are compiled as single files using C17 and C++17 respectively. C links the standard math library. Save C source as `.c`, or select **C** in VS Code's language mode. A supported editor language mode takes priority over the filename; the extension falls back to the filename for unrecognised modes. The panel updates when the language mode changes.

Rust solutions are compiled as a single file using the Rust 2021 edition. The standard library is available; Cargo projects and external crates are not supported.

Go solutions must be a single `package main` file using the standard library. Workspace Go modules and additional source files are not loaded. Go builds use disposable build/module directories, so each submission can spend longer compiling its dependencies. Compilation has a separate 60-second timeout; the configured test time limit applies only when the executable runs.

Java solutions must use an entry-point class matching the file’s base name in the default package. Java annotation processing is disabled.

---

## ⌨️ Keyboard Shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Open CP Judge panel | `Cmd+Alt+J` | `Ctrl+Alt+J` |
| Run all tests | `Cmd+Alt+R` | `Ctrl+Alt+R` |

---

## 💾 Test Case Files

Test-case edits live only in memory for the current extension session and are discarded when it ends. The extension never automatically creates or modifies test-case files.

Existing JSON files next to a solution can be read as input fixtures. Edits made in the panel do not change those files:

```
solution.cpp               ← your source file
solution.testcases.json    ← optional read-only fixture, supplied by you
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

The panel supports up to 200 cases per source file and 1,000,000 characters per input or expected-output field. Fixture imports accept regular JSON files up to 8 MiB.

---

## ⚙️ Configuration

All settings live under **Settings → Extensions → CP Code Judge** (`cpJudge.*`).

| Setting | Default | Description |
|---|---|---|
| `cpJudge.defaultTimeLimitMs` | `3000` | Per-test CPU budget in native builds, or wall-time limit in fallback builds (500 – 30 000 ms). Native builds also enforce a separate wall watchdog. Overridable in the panel header. |
| `cpJudge.defaultMemoryLimitMb` | `256` | Per-test memory limit in MB (16 – 4096). Exceeding this gives ![MLE](https://img.shields.io/badge/MLE-58a6ff?style=flat-square). |
| `cpJudge.maxParallelism` | `4` | Max compiled tests to run concurrently. Auto-capped at `(CPU cores − 1)` and reduced for long time limits. |
| `cpJudge.resourceLimits` | `false` | Apply `ulimit` memory/process caps on macOS/Linux. Off by default — strict caps can prevent some runtimes (e.g. the JVM) from starting. |

---

## Runtime Measurements

On macOS/Linux builds with the bundled native collector, the primary time is **submitted-process CPU time (user + system)**, labelled **CPU** on each test. It is collected from the OS after the submitted process exits. Compilation, extension/helper CPU, scheduling waits, and cleanup are excluded. Runtime initialization and CPU work used for I/O are part of the submitted process and are counted. Very small values display as **<1 ms CPU**; hover for the recorded precision.

Hover over a time badge to see the separate elapsed duration. A new executable can spend much longer waiting to start than it actually spends using the CPU. The native collector enforces the CPU budget; a separate wall watchdog of at least 1 second, or three times the configured CPU budget, stops blocked/idle programs. CPU and elapsed time can differ, and multithreaded programs can consume CPU on several cores.

When a matching native collector is unavailable, the extension uses an explicit **wall** label for elapsed runtime. It does not estimate or fabricate CPU time. The summary keeps CPU and wall totals separate. Local measurements depend on your machine and runtime and are not guaranteed to match another judge's hardware.

Each **Run all cases** compiles the current source once and executes each test in a separate process with its own temporary working directory. **Run case** compiles a fresh submission. The runner removes temporary source, executables, compiler state, and measurement files at the end of the run. Compilation and cleanup are excluded from the displayed runtime.

The native collector also records **peak RSS at exit**, including for very short programs. Its protocol travels over a private pipe, separate from program output, without creating per-test metric files. On other macOS/Linux builds, a compatible `/usr/bin/time` can provide peak RSS while timing stays explicitly labelled wall time. Live sampling continues enforcing memory limits while programs run. Hover over a memory badge to distinguish a recorded peak from a sample; unavailable readings show **N/A**.

## Data Retention

The extension keeps test-case edits and results in memory. It stores no persistent build cache or run history, uploads no submissions, and collects no extension telemetry. Results are cleared when the panel is recreated. Test-case edits remain available until the extension session ends.

Compilers require temporary files. The runner uses private OS temporary directories and removes them after success, failure, or cancellation. Extension deactivation waits for cleanup. Go build/module state and Clang’s module cache are directed into those directories. The runner disables Go tool telemetry, ccache, Python bytecode writes, and Node’s compile cache. A forced termination or machine crash can leave temporary files behind. Custom compiler wrappers, the editor and OS, and the programs you run can maintain their own files.

On activation, the extension attempts to remove any legacy `build-cache` directory in its own VS Code global storage and reports cleanup failures. User-authored solutions and fixtures are left intact.

---

## 🔒 Security & Sandboxing

> ⚠️ **Only run code you trust.**

CP Code Judge compiles and executes the active file **directly on your machine with your own OS privileges**. It is a local convenience tool, **not** a hardened sandbox.

**❌ Not provided:**
- No container, VM, namespace, or filesystem isolation
- No network isolation  
- No syscall filtering

**✅ Best-effort protections in place:**
- Per-test **time limit** with best-effort process-tree cleanup on expiry
- Per-test **output cap** of 1 MB each on stdout and stderr. Exceeding it stops the process and reports RE.
- Per-test **memory monitoring** uses `/proc` on Linux, `ps` on macOS, and `tasklist` on Windows. macOS/Linux can also record peak RSS at exit. These measurements target the submitted process and do not enforce a combined limit across its descendants.
- Optional **`ulimit` caps** via `cpJudge.resourceLimits` for an extra POSIX layer
- **Untrusted workspace guard** — judging is disabled in VS Code Restricted Mode

For genuinely untrusted code, run it inside a container (Docker/Podman) or OS sandbox instead.

---

## 📋 Requirements

- **VS Code 1.93** or later
- Compiler / interpreter on your `PATH`:
  - C: `gcc` (with C17 support)
  - C++: `g++`
  - Rust: `rustc` (with Rust 2021 edition support)
  - Go: `go`
  - Python: `python3`
  - Java: `javac` and `java`
  - JavaScript: `node`

---

## ⚠️ Known Limitations

- **Windows memory monitoring samples Working Set** approximately every 250 ms. Brief peaks or short-lived processes may go unmeasured. Descendants that outlive their parent may also outlive a cancelled run.
- **Large outputs have a bounded preview**. Comparison uses the full captured stdout up to 1 MB. The inspector previews up to 65,536 characters per stream and up to 400 lines of a wrong-answer comparison.
- **Parallelism applies to compiled languages only**. Python and JavaScript run sequentially.
- **Test cases are per-file** — renaming or moving a solution does not automatically migrate its `.testcases.json`.

---

## 📝 Release Notes

See [CHANGELOG.md](CHANGELOG.md) for the full history.

### 2.0.0

- Redesigned judge panel with a progress ring, compact case list, and selected-case inspector
- Theme-aware layouts with responsive sizing and reduced-motion support
- C17 support, editor language selection, and native CPU/peak-memory accounting
- Cross-platform packages and automated GitHub/Open VSX releases

**Upgrading from 1.x**. test-case edits are now session-only and are discarded when the extension session ends. Existing fixture files remain read-only; save fixtures you want to retain yourself.

## Building the extension

Use **Node.js 22.13 or newer** and npm. On macOS/Linux, install a C compiler (`cc`) to build the process-accounting collector. The language integration tests also use `gcc`, `g++`, `rustc`, and `go` from your `PATH`; C, Rust, and Go suites skip when their toolchains are unavailable.

```sh
npm ci
npm run check
npm run test:integration
npm run package
```

`check` compiles the extension, runs ESLint, and executes the runner, resource-accounting, language-selection, and session-lifecycle tests in Node. `test:integration` launches VS Code 1.93.1 and verifies extension activation and command registration. On headless Linux, use `xvfb-run -a npm run test:integration`.

`npm run package` creates a VSIX in `dist/` for the build host's platform and architecture. macOS/Linux packages include their matching prebuilt collector. End users do not compile it. `npm run package -- universal` creates a portable package without native binaries, using the labelled wall-time fallback. The collector is extension software, not a cached user submission; it never stores user source or output.

CI checks Windows, macOS, and Linux, and tests extension activation against the minimum supported and current stable VS Code versions. Release builds produce `darwin-x64`, `darwin-arm64`, `linux-x64`, and `linux-arm64` packages, plus a universal fallback for Windows and other platforms. This extension requires a desktop or remote Node extension host; it does not run in browser-only editors.

See [RELEASING.md](RELEASING.md) for repository releases, Open VSX account setup, and publishing commands.
