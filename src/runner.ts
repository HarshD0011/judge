import * as cp from 'node:child_process';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LanguageConfig } from './languages';
import { nativeMemoryAvailable, nativeProcessHelper, readPeakMemory, parseProcessAccounting,
  ProcessAccounting, resourceUsageArgs } from './resourceUsage';

/* ==================================================================== */
/*  SECURITY MODEL — READ BEFORE MODIFYING                              */
/* ==================================================================== */
/*
 * This runner compiles and executes the user's source code DIRECTLY on the
 * host machine with the SAME OS privileges as the VS Code process. There is:
 *
 *   - NO sandbox / container / jail / namespace isolation
 *   - NO filesystem isolation beyond running inside a temp directory
 *   - NO network isolation
 *   - Only best-effort CPU (timeout), output-size, and — when explicitly
 *     enabled via `resourceLimits` on POSIX — coarse memory/process caps.
 *
 * Consequently this extension MUST only be used to run code the user trusts.
 * Judging is disabled in untrusted workspaces (see package.json and
 * webviewProvider.ts); viewing and editing test cases is still allowed.
 *
 * For running genuinely untrusted submissions, execution should be moved into
 * a container (Docker/Podman), an OS sandbox (seccomp/landlock, sandbox-exec,
 * Job Objects), or a dedicated low-privilege user. Those are out of scope for
 * this lightweight local judge.
 */

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export type VerdictStatus = 'AC' | 'WA' | 'TLE' | 'MLE' | 'RE' | 'CE';

export class RunCancelledError extends Error {
  constructor() {
    super('Run cancelled.');
    this.name = 'RunCancelledError';
  }
}

export interface RunResult {
  status: VerdictStatus;
  executionTimeMs: number;
  timingMode?: 'cpu' | 'wall';
  wallTimeMs?: number;
  timeLimitKind?: 'cpu' | 'wall';
  memoryKb: number | null;
  /** True when peak RSS was collected after exit, rather than live sampling. */
  memoryIsPeak?: boolean;
  stdout: string;
  stderr: string;
  outputPreviewTruncated?: boolean;
  outputLimitExceeded?: boolean;
  exitCode: number | null;
  /** Populated only when status === 'CE' */
  compileError?: string;
}

export interface TestCase {
  id: string;
  input: string;
  expectedOutput: string;
}

export interface TestResult extends RunResult {
  testCase: TestCase;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

async function cleanDir(dir: string): Promise<void> {
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

function execFileText(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    cp.execFile(file, args, { timeout: 1000, windowsHide: true }, (err, stdout) => {
      if (err) { reject(new Error(err.message)); } else { resolve(stdout); }
    });
  });
}

interface MemorySample {
  /** Current resident set size in bytes — used for per-poll limit enforcement. */
  rssBytes: number | null;
  /**
   * Kernel-tracked all-time peak RSS in bytes (Linux VmHWM).
   * The kernel updates this continuously, so one sample near the end of
   * execution captures the true peak — no polling granularity error.
   * null on non-Linux platforms.
   */
  hwmBytes: number | null;
}

/**
 * Sample a process's memory usage.
 *  - Linux:   read /proc/<pid>/status — cheap, no subprocess.
 *             Returns VmRSS (current) AND VmHWM (kernel-tracked peak RSS).
 *  - macOS:   `ps -o rss=` — current RSS in KB; no peak tracking.
 *  - Windows: `tasklist /fo csv /nh` — Working Set in KB; no peak tracking.
 *             Thousands separators are locale-dependent (comma, dot, or space),
 *             so we strip all non-digits before parsing.
 *  - Other:   unsupported → null.
 */
async function sampleMemory(pid: number): Promise<MemorySample> {
  try {
    if (process.platform === 'linux') {
      const status = await fsp.readFile(`/proc/${pid}/status`, 'utf-8');
      const rssMatch = /^VmRSS:\s+(\d+)\s*kB/m.exec(status);
      const hwmMatch = /^VmHWM:\s+(\d+)\s*kB/m.exec(status);
      return {
        rssBytes: rssMatch ? Number.parseInt(rssMatch[1], 10) * 1024 : null,
        hwmBytes: hwmMatch ? Number.parseInt(hwmMatch[1], 10) * 1024 : null,
      };
    }
    if (process.platform === 'darwin') {
      const out = await execFileText('/bin/ps', ['-o', 'rss=', '-p', String(pid)]);
      const kb = Number.parseInt(out.trim(), 10);
      const bytes = Number.isFinite(kb) ? kb * 1024 : null;
      return { rssBytes: bytes, hwmBytes: null };
    }
    if (process.platform === 'win32') {
      // tasklist /fo csv /nh produces one CSV row per matching process:
      //   "process.exe","5678","Console","1","45,672 K"
      // The last quoted field before the newline is the Working Set in KB.
      // pid is a number so there is no shell-injection surface here.
      const out = await execFileText(windowsSystemTool('tasklist.exe'), [
        '/fi', `PID eq ${pid}`,
        '/fo', 'csv',
        '/nh',
      ]);
      // Match the memory field; strip locale thousands separators before parsing.
      const match = /"([\d\s,.]+)\s*K"/i.exec(out);
      if (match) {
        const kb = Number.parseInt(match[1].replace(/\D/g, ''), 10);
        return { rssBytes: Number.isFinite(kb) ? kb * 1024 : null, hwmBytes: null };
      }
    }
  } catch {
    // Process likely exited between sampling and reading — ignore.
  }
  return { rssBytes: null, hwmBytes: null };
}

/** How often to sample memory while a program runs. */
const MEMORY_POLL_INTERVAL_MS = 250;
const OUTPUT_LIMIT_BYTES = 1_000_000;
const OUTPUT_PREVIEW_LENGTH = 64 * 1024;

function windowsSystemTool(name: string): string {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
}

/**
 * Detach listeners and destroy a finished child's stdio streams so Node can
 * reclaim the stream buffers and the process object immediately, instead of
 * keeping them alive until the next garbage-collection cycle.
 */
function releaseProcess(proc: cp.ChildProcess): void {
  try {
    proc.stdout?.removeAllListeners();
    proc.stderr?.removeAllListeners();
    proc.stdin?.removeAllListeners();
    proc.stdout?.destroy();
    proc.stderr?.destroy();
    proc.stdin?.destroy();
    proc.removeAllListeners();
    proc.unref?.();
  } catch {
    // The process is already gone — nothing to release.
  }
}

/**
 * Normalise output for comparison: trim trailing whitespace per line,
 * remove trailing empty lines, collapse \\r\\n → \\n.
 */
function normalise(s: string): string {
  return s.split('\n').map(line => line.trimEnd()).join('\n').trimEnd();
}

/**
 * Hard ceiling on concurrent executions, derived from available cores
 * (leaving one for the editor). The effective value is the smaller of this
 * and the user-configured `maxParallelism`, and is reduced further for long
 * time limits to avoid sustained CPU pressure.
 */
const CORE_PARALLEL_CEILING = Math.max(1, Math.min(8, (os.cpus()?.length ?? 4) - 1));

/** Coarse memory cap (KB) applied via `ulimit -v` when resourceLimits is on. */
const ULIMIT_VIRTUAL_MEMORY_KB = 1024 * 1024; // 1 GB
/** Max user processes via `ulimit -u` when resourceLimits is on. */
const ULIMIT_MAX_PROCESSES = 256;

/* ------------------------------------------------------------------ */
/*  Internal exec result type                                         */
/* ------------------------------------------------------------------ */

interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  memExceeded: boolean;
  peakMemoryBytes: number;
  memoryIsPeak: boolean;
  elapsedMs: number;
  cpuTimeMs: number | null;
  cpuExceeded: boolean;
  outputLimitExceeded: boolean;
}

/* ------------------------------------------------------------------ */
/*  Compile scratch dir                                               */
/* ------------------------------------------------------------------ */

interface PreparedRun {
  /** Fresh working directory for this run's files. */
  dir: string;
  srcPath: string;
  outPath: string;
  /** Present only when compilation failed (→ CE). */
  compileError?: { stderr: string; exitCode: number | null };
}

/* ------------------------------------------------------------------ */
/*  Runner                                                             */
/* ------------------------------------------------------------------ */

export class CodeRunner {
  private timeLimitMs: number;
  /** Per-test memory limit in bytes (0 = unlimited). */
  private memoryLimitBytes: number = 0;
  /** User-configured upper bound on concurrent executions. */
  private maxParallelism: number = 4;
  /** When true, apply best-effort ulimit caps on POSIX (see security note). */
  private resourceLimits: boolean = false;
  /** Track active child processes so we can kill them on cancel/dispose */
  private readonly _activeProcesses = new Map<cp.ChildProcess, () => void>();
  /** Abort controller for the current run — allows cancellation */
  private _currentAbort: AbortController | null = null;
  private readonly _pendingRuns = new Set<Promise<unknown>>();

  constructor(
    timeLimitMs: number = 3000,
    private readonly temporaryRoot: string = os.tmpdir()
  ) {
    this.timeLimitMs = timeLimitMs;
  }

  setTimeLimit(ms: number): void {
    this.timeLimitMs = ms;
  }

  /** Set the per-test memory limit in bytes (<= 0 disables enforcement). */
  setMemoryLimit(bytes: number): void {
    this.memoryLimitBytes = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  }

  /** Configure the concurrency ceiling (clamped to a sane range). */
  setMaxParallelism(n: number): void {
    if (Number.isFinite(n)) {
      this.maxParallelism = Math.max(1, Math.min(16, Math.floor(n)));
    }
  }

  /** Enable/disable opt-in POSIX resource limits. */
  setResourceLimits(enabled: boolean): void {
    this.resourceLimits = !!enabled;
  }

  /**
   * Effective concurrency: bounded by cores and the user setting, and reduced
   * for long time limits so a slow/accepted run can't pin every core for long.
   */
  private effectiveParallelism(): number {
    let p = Math.min(CORE_PARALLEL_CEILING, this.maxParallelism);
    if (this.timeLimitMs >= 10000) {
      p = Math.min(p, 2);
    } else if (this.timeLimitMs >= 5000) {
      p = Math.min(p, 3);
    }
    return Math.max(1, p);
  }

  /**
   * Cancel any in-progress run and kill all active child processes.
   */
  cancel(): void {
    this._currentAbort?.abort();
    this._currentAbort = null;
    for (const kill of this._activeProcesses.values()) { kill(); }
    this._activeProcesses.clear();
  }

  /**
   * Dispose — clean up everything. Call on extension deactivate.
   */
  async dispose(): Promise<void> {
    this.cancel();
    await Promise.allSettled([...this._pendingRuns]);
  }

  /* ---------- compile scratch ---------- */

  private async scratchDir(root: string = this.temporaryRoot): Promise<string> {
    await fsp.mkdir(root, { recursive: true, mode: 0o700 });
    return fsp.mkdtemp(path.join(root, 'cpjudge-'));
  }

  private async releasePrepared(prep: PreparedRun): Promise<void> {
    if (prep.dir) { await cleanDir(prep.dir); }
  }

  private trackRun<T>(run: Promise<T>): Promise<T> {
    this._pendingRuns.add(run);
    void run.then(() => this._pendingRuns.delete(run), () => this._pendingRuns.delete(run));
    return run;
  }

  private executionEnv(dir: string): NodeJS.ProcessEnv {
    return { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir,
      NODE_DISABLE_COMPILE_CACHE: '1', PYTHONDONTWRITEBYTECODE: '1',
      XDG_CACHE_HOME: path.join(dir, 'runtime-cache') };
  }

  private compilationEnv(dir: string, lang: LanguageConfig): NodeJS.ProcessEnv {
    const env = this.executionEnv(dir);
    if (lang.id === 'go') {
      // Go normally retains compiled user packages in its global build cache.
      // Keep all build/telemetry/module state inside this disposable run instead.
      Object.assign(env, {
        GOCACHE: path.join(dir, 'go-cache'), GOMODCACHE: path.join(dir, 'go-modules'),
        GOPATH: path.join(dir, 'go-path'), TEST_TELEMETRY_DIR: path.join(dir, 'go-telemetry'),
        GOCACHEPROG: '',
        GOENV: 'off', GOFLAGS: '', GOWORK: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off',
      });
    }
    if (lang.id === 'c' || lang.id === 'cpp') {
      delete env.CCACHE_NODISABLE;
      Object.assign(env, { CCACHE_DISABLE: '1', CLANG_MODULE_CACHE_PATH: path.join(dir, 'clang-modules') });
    }
    return env;
  }

  /**
   * Compile once for this submission in a private temporary directory. Nothing
   * is reused by another run; the caller removes the directory in finally.
   */
  private async prepare(
    code: string,
    lang: LanguageConfig,
    filePath: string,
    abort?: AbortController
  ): Promise<PreparedRun> {
    const srcName = path.basename(lang.sourceFileName(path.basename(filePath)));
    const dir = await this.scratchDir();
    try {
      const srcPath = path.join(dir, srcName);
      const outPath = path.join(dir, process.platform === 'win32' ? 'solution.exe' : 'a.out');
      if (abort?.signal.aborted) { return { dir, srcPath, outPath }; }
      await fsp.writeFile(srcPath, code, 'utf-8');
      if (lang.compileCommand) {
        if (abort?.signal.aborted) { return { dir, srcPath, outPath }; }
        if (lang.id === 'go') {
          const telemetry = path.join(dir, 'go-telemetry');
          await fsp.mkdir(telemetry, { mode: 0o700 });
          await fsp.writeFile(path.join(telemetry, 'mode'), 'off\n');
        }
        const compiled = await this.exec(lang.compileCommand(srcPath, outPath), dir, '',
          lang.compileTimeoutMs ?? 15000, 0, abort?.signal, this.compilationEnv(dir, lang));
        if (compiled.exitCode !== 0 || compiled.timedOut || compiled.outputLimitExceeded) {
          const reason = compiled.timedOut ? 'Compilation timed out.' :
            compiled.outputLimitExceeded ? 'Compiler output exceeded the 1 MB stream limit.' : '';
          return { dir, srcPath, outPath,
            compileError: {
              stderr: [reason, compiled.stderr].filter(Boolean).join('\n').slice(0, OUTPUT_PREVIEW_LENGTH),
              exitCode: compiled.exitCode,
            } };
        }
        // Compiled runtimes need the artifact, not the temporary source file.
        await fsp.unlink(srcPath);
      }
      return { dir, srcPath, outPath };
    } catch (err) {
      await cleanDir(dir);
      throw err;
    }
  }

  /**
   * Run a single test case.
   */
  runTest(
    code: string, lang: LanguageConfig, testCase: TestCase, filePath: string = 'solution'
  ): Promise<TestResult> {
    return this.trackRun(this.runTestInternal(code, lang, testCase, filePath));
  }

  private async runTestInternal(
    code: string,
    lang: LanguageConfig,
    testCase: TestCase,
    filePath: string = 'solution'
  ): Promise<TestResult> {
    this.cancel();
    const abort = new AbortController();
    this._currentAbort = abort;
    let prep: PreparedRun | undefined;
    try {
      prep = await this.prepare(code, lang, filePath, abort);
      if (abort.signal.aborted) { throw new RunCancelledError(); }
      if (prep.compileError) {
        return {
          testCase, status: 'CE', executionTimeMs: 0, memoryKb: null, stdout: '',
          stderr: prep.compileError.stderr, exitCode: prep.compileError.exitCode,
          compileError: prep.compileError.stderr,
        };
      }
      const result = await this.executeCase(prep, lang, testCase, abort.signal);
      if (abort.signal.aborted) { throw new RunCancelledError(); }
      return this.buildTestResult(testCase, result);
    } finally {
      if (this._currentAbort === abort) { this._currentAbort = null; }
      if (prep) { await this.releasePrepared(prep); }
    }
  }

  /**
   * Run all test cases with parallelism for compiled languages.
   * Cancels any previous in-flight run first.
   */
  runAll(
    code: string, lang: LanguageConfig, testCases: TestCase[], filePath: string = 'solution',
    onProgress?: (index: number, result: TestResult) => void
  ): Promise<TestResult[]> {
    return this.trackRun(this.runAllInternal(code, lang, testCases, filePath, onProgress));
  }

  private async runAllInternal(
    code: string,
    lang: LanguageConfig,
    testCases: TestCase[],
    filePath: string = 'solution',
    onProgress?: (index: number, result: TestResult) => void
  ): Promise<TestResult[]> {
    // Cancel any previous run
    this.cancel();

    const abort = new AbortController();
    this._currentAbort = abort;

    const results: TestResult[] = new Array(testCases.length);

    let prep: PreparedRun | undefined;
    try {
      if (abort.signal.aborted || testCases.length === 0) { return results; }

      prep = await this.prepare(code, lang, filePath, abort);
      if (abort.signal.aborted) { return results; }

      if (prep.compileError) {
        for (let i = 0; i < testCases.length; i++) {
          const r: TestResult = {
            testCase: testCases[i],
            status: 'CE',
            executionTimeMs: 0,
            memoryKb: null,
            stdout: '',
            stderr: prep.compileError.stderr,
            exitCode: prep.compileError.exitCode,
            compileError: prep.compileError.stderr,
          };
          results[i] = r;
          onProgress?.(i, r);
        }
        return results;
      }

      // Refill a free worker immediately instead of waiting for the slowest
      // test in each fixed batch. Result ordering is still by test-case index.
      // Interpreted languages run sequentially to avoid file contention.
      const parallelism = lang.compileCommand ? this.effectiveParallelism() : 1;
      let nextIndex = 0;
      const prepared = prep;
      const worker = async () => {
        while (!abort.signal.aborted && nextIndex < testCases.length) {
          const index = nextIndex++;
          const tc = testCases[index];
          const result = await this.executeCase(prepared, lang, tc, abort.signal);
          if (abort.signal.aborted) { return; }
          const testResult = this.buildTestResult(tc, result);
          results[index] = testResult;
          onProgress?.(index, testResult);
        }
      };
      const workers = Array.from({ length: Math.min(parallelism, testCases.length) }, worker);
      try {
        await Promise.all(workers);
      } catch (error) {
        abort.abort();
        await Promise.allSettled(workers);
        throw error;
      }

      return results;
    } finally {
      if (this._currentAbort === abort) {
        this._currentAbort = null;
      }
      if (prep) { await this.releasePrepared(prep); }
    }
  }

  private async executeCase(prep: PreparedRun, lang: LanguageConfig, tc: TestCase, signal: AbortSignal): Promise<ExecResult> {
    const dir = await this.scratchDir(prep.dir);
    try {
      return await this.exec(lang.runCommand(prep.srcPath, prep.outPath), dir, tc.input,
        this.timeLimitMs, this.memoryLimitBytes, signal, undefined, true);
    } finally {
      await cleanDir(dir);
    }
  }

  /* ---------- low-level exec wrapper ---------- */

  /**
   * Resolve the actual binary + argv to spawn. When `resourceLimits` is on and
   * we're on POSIX, wrap the command in a `sh -c` that applies `ulimit` caps and
   * then `exec`s the real program. The program and its arguments are passed as
   * positional parameters ($0, $@) — NOT interpolated into the script text — so
   * there is no shell-injection surface.
   */
  private buildSpawnArgs(cmd: string[], submission: boolean): [string, string[]] {
    const [bin, ...args] = cmd;

    if (submission && this.resourceLimits && process.platform !== 'win32') {
      const script =
        `ulimit -v ${ULIMIT_VIRTUAL_MEMORY_KB} 2>/dev/null; ` +
        `ulimit -u ${ULIMIT_MAX_PROCESSES} 2>/dev/null; ` +
        `exec "$0" "$@"`;
      return ['/bin/sh', ['-c', script, bin, ...args]];
    }

    return [bin, args];
  }

  private buildTestResult(tc: TestCase, r: ExecResult): TestResult {
    const memoryKb = r.peakMemoryBytes > 0 ? Math.round(r.peakMemoryBytes / 1024) : null;
    const memoryIsPeak = r.memoryIsPeak;
    const timingMode = r.cpuTimeMs === null ? 'wall' as const : 'cpu' as const;
    const executionTimeMs = r.cpuTimeMs ?? r.elapsedMs;
    const timing = { executionTimeMs, timingMode, wallTimeMs: r.elapsedMs };
    const output = {
      stdout: r.stdout.slice(0, OUTPUT_PREVIEW_LENGTH),
      stderr: r.stderr.slice(0, OUTPUT_PREVIEW_LENGTH),
      outputPreviewTruncated: r.stdout.length > OUTPUT_PREVIEW_LENGTH || r.stderr.length > OUTPUT_PREVIEW_LENGTH,
      outputLimitExceeded: r.outputLimitExceeded,
    };
    if (r.timedOut) {
      return { testCase: tc, status: 'TLE', ...timing, timeLimitKind: r.cpuExceeded ? 'cpu' : 'wall', memoryKb, memoryIsPeak, ...output, exitCode: null };
    }
    if (r.memExceeded) {
      return { testCase: tc, status: 'MLE', ...timing, memoryKb, memoryIsPeak, ...output, exitCode: null };
    }
    if (r.exitCode !== 0 || r.outputLimitExceeded) {
      return { testCase: tc, status: 'RE', ...timing, memoryKb, memoryIsPeak, ...output, exitCode: r.exitCode };
    }
    const actual = normalise(r.stdout);
    const expected = normalise(tc.expectedOutput);
    return {
      testCase: tc,
      status: actual === expected ? 'AC' : 'WA',
      ...timing,
      memoryKb,
      memoryIsPeak,
      ...output,
      exitCode: r.exitCode,
    };
  }

  private async exec(
    cmd: string[],
    cwd: string,
    stdin: string,
    timeout: number,
    memoryLimitBytes: number = 0,
    signal?: AbortSignal,
    env?: NodeJS.ProcessEnv,
    measureRun: boolean = false
  ): Promise<ExecResult> {
    const helper = measureRun ? await nativeProcessHelper() : undefined;
    const metricsPath = !helper && measureRun && memoryLimitBytes > 0 && await nativeMemoryAvailable()
      ? path.join(cwd, `.cpjudge-usage-${randomUUID()}.txt`) : undefined;
    if (signal?.aborted) {
      return { stdout: '', stderr: '', exitCode: null, timedOut: false, memExceeded: false,
        peakMemoryBytes: 0, memoryIsPeak: false, elapsedMs: 0, cpuTimeMs: null, cpuExceeded: false,
        outputLimitExceeded: false };
    }
    return new Promise((resolve) => {
      const [bin, args] = this.buildSpawnArgs(cmd, measureRun);
      // The private control pipe carries only the child's PID and OS resource
      // usage. The submitted program cannot inherit or write to this pipe.
      const proc = cp.spawn(helper ?? (metricsPath ? '/usr/bin/time' : bin), helper ? [String(timeout), bin, ...args] : metricsPath ? [
        ...resourceUsageArgs(metricsPath)!, '/bin/sh', '-c',
        'printf "%s\\n" "$$" >&3; exec 3>&-; exec "$@"', 'cpjudge', bin, ...args,
      ] : args, {
        cwd,
        env: env ?? this.executionEnv(cwd),
        stdio: ['pipe', 'pipe', 'pipe', ...(helper || metricsPath ? ['pipe' as const] : [])],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });

      let stopping = false;
      let forceStop: ReturnType<typeof setTimeout> | undefined;
      const kill = () => {
        if (stopping) { return; }
        stopping = true;
        try {
          // The native collector handles termination, kills its child group,
          // and returns final accounting. Fallback processes use group kill.
          if (helper) {
            proc.kill('SIGTERM');
            forceStop = setTimeout(() => {
              try { if (targetPid) { process.kill(-targetPid, 'SIGKILL'); } } catch { /* exited */ }
              proc.kill('SIGKILL');
              for (const stream of proc.stdio) { stream?.destroy(); }
            }, 1000);
          }
          else if (process.platform !== 'win32' && proc.pid) { process.kill(-proc.pid, 'SIGKILL'); }
          else if (proc.pid) {
            cp.execFile(windowsSystemTool('taskkill.exe'), ['/pid', String(proc.pid), '/t', '/f'],
              { timeout: 1000, windowsHide: true }, () => {
                if (settled) { return; }
                proc.kill('SIGKILL');
                proc.stdout?.destroy();
                proc.stderr?.destroy();
              });
          }
        } catch { /* already exited */ }
      };
      this._activeProcesses.set(proc, kill);
      signal?.addEventListener('abort', kill, { once: true });
      let targetPid = helper || metricsPath ? undefined : proc.pid;
      let accounting: ProcessAccounting | undefined;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutLen = 0;
      let stderrLen = 0;
      let timedOut = false;
      let memExceeded = false;
      let outputLimitExceeded = false;
      let peakMemoryBytes = 0;
      let memoryIsPeak = false;
      let settled = false;

      // Fallback wall clock only. Native CPU time comes from the submitted
      // child's wait4 resource usage, never this wrapper or the compiler.
      const startTime = process.hrtime.bigint();

      const timer = setTimeout(() => {
        if (!stopping) { timedOut = true; }
        kill();
        // A descendant may have inherited these streams. The watchdog
        // must still let the run settle even after the leader exits.
        proc.stdout?.destroy();
        proc.stderr?.destroy();
      }, helper ? Math.max(1000, timeout * 3) : timeout);

      let control = '';
      if (helper) {
        proc.stdio[3]?.on('data', (data: Buffer) => {
          control += data.toString();
          if (control.length > 16384) { kill(); return; }
          let newline: number;
          while ((newline = control.indexOf('\n')) !== -1) {
            const line = control.slice(0, newline);
            control = control.slice(newline + 1);
            const usage = parseProcessAccounting(line);
            if (usage) { accounting = usage; continue; }
            try {
              const event = JSON.parse(line);
            if (event.event === 'spawn' && Number.isSafeInteger(event.pid) && event.pid > 0) {
              targetPid = event.pid;
              void poll();
            }
            } catch { /* malformed helper output falls back to labelled wall time */ }
          }
        });
      }

      // Poll memory: track the peak RSS and kill if it exceeds the limit.
      let memTimer: ReturnType<typeof setInterval> | undefined;
      let sampling = false;
      const poll = async () => {
        if (!memoryLimitBytes || settled || sampling || !targetPid) { return; }
        sampling = true;
        const { rssBytes, hwmBytes } = await sampleMemory(targetPid);
        sampling = false;
        if (settled || rssBytes === null) { return; }
        // Linux's high-water mark catches spikes between live samples.
        const observed = hwmBytes ?? rssBytes;
        if (observed > peakMemoryBytes) { peakMemoryBytes = observed; }
        if (observed > memoryLimitBytes) {
          memExceeded = true;
          kill();
        }
      };
      if (memoryLimitBytes > 0) {
        memTimer = setInterval(poll, MEMORY_POLL_INTERVAL_MS);
        if (metricsPath) {
          let pidText = '';
          proc.stdio[3]?.on('data', (data: Buffer) => {
            if (pidText.length > 32 || targetPid) { return; }
            pidText += data.toString();
            const match = /^(\d+)\n/.exec(pidText);
            if (match) {
              const pid = Number(match[1]);
              if (Number.isSafeInteger(pid) && pid > 0) { targetPid = pid; void poll(); }
            }
          });
        }
        void poll();
      }

      proc.stdout!.on('data', (d: Buffer) => {
        const take = Math.min(d.length, OUTPUT_LIMIT_BYTES - stdoutLen);
        if (take) { stdoutChunks.push(d.subarray(0, take)); }
        stdoutLen += take;
        if (take < d.length) { outputLimitExceeded = true; kill(); }
      });

      proc.stderr!.on('data', (d: Buffer) => {
        const take = Math.min(d.length, OUTPUT_LIMIT_BYTES - stderrLen);
        if (take) { stderrChunks.push(d.subarray(0, take)); }
        stderrLen += take;
        if (take < d.length) { outputLimitExceeded = true; kill(); }
      });

      const settle = async (code: number | null, errMsg?: string) => {
        if (settled) { return; }
        settled = true;
        clearTimeout(timer);
        if (forceStop) { clearTimeout(forceStop); }
        if (memTimer) { clearInterval(memTimer); }
        this._activeProcesses.delete(proc);
        signal?.removeEventListener('abort', kill);

        const elapsedMs = accounting?.wallTimeMs ?? Math.round(Number(process.hrtime.bigint() - startTime) / 1_000_000);
        if (accounting) {
          peakMemoryBytes = Math.max(peakMemoryBytes, accounting.peakMemoryBytes);
          memoryIsPeak = accounting.peakMemoryBytes > 0;
          if (memoryLimitBytes > 0 && peakMemoryBytes > memoryLimitBytes) { memExceeded = true; }
          timedOut ||= accounting.cpuExceeded;
          code = accounting.exitCode;
        }
        if (metricsPath) {
          try {
            const peak = await readPeakMemory(metricsPath);
            if (peak !== null) {
              peakMemoryBytes = Math.max(peakMemoryBytes, peak);
              memoryIsPeak = true;
              if (peak > memoryLimitBytes) { memExceeded = true; }
            }
          } catch { /* cancellation can end the wrapper before it writes stats */ }
          await fsp.unlink(metricsPath).catch(() => {});
        }
        const stderr = Buffer.concat(stderrChunks).toString() + (errMsg ? '\n' + errMsg : '');
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString(),
          stderr,
          exitCode: code,
          timedOut,
          memExceeded,
          peakMemoryBytes,
          memoryIsPeak,
          elapsedMs,
          cpuTimeMs: accounting?.cpuTimeMs ?? null,
          cpuExceeded: accounting?.cpuExceeded ?? false,
          outputLimitExceeded,
        });

        // Eagerly release everything this process held so the extension host
        // doesn't sit on the captured stdout/stderr or the stream's internal
        // buffers until the next GC. The submission's finally block removes
        // its temporary directory after all tests have finished.
        stdoutChunks.length = 0;
        stderrChunks.length = 0;
        releaseProcess(proc);
      };

      if (!helper && process.platform !== 'win32') {
        proc.once('exit', () => {
          try { if (proc.pid) { process.kill(-proc.pid, 'SIGKILL'); } } catch { /* group exited */ }
        });
      }
      proc.on('close', (code) => { void settle(code); });
      proc.on('error', (err) => { void settle(1, err.message); });

      // Write stdin and close. Guard against EPIPE — a program may exit
      // before consuming all of stdin, which would otherwise throw.
      proc.stdin!.on('error', () => { /* broken pipe — process already gone */ });
      if (stdin) {
        proc.stdin!.write(stdin);
      }
      proc.stdin!.end();
    });
  }
}
