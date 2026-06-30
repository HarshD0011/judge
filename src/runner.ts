import * as cp from 'node:child_process';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LanguageConfig } from './languages';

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
 * The extension declares `untrustedWorkspaces.supported = false` so judging is
 * disabled in untrusted workspaces (see package.json + extension.ts).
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

export interface RunResult {
  status: VerdictStatus;
  executionTimeMs: number;
  memoryKb: number | null;
  stdout: string;
  stderr: string;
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
  try {
    await fsp.rm(dir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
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
      const out = await execFileText('ps', ['-o', 'rss=', '-p', String(pid)]);
      const kb = Number.parseInt(out.trim(), 10);
      const bytes = Number.isFinite(kb) ? kb * 1024 : null;
      return { rssBytes: bytes, hwmBytes: null };
    }
    if (process.platform === 'win32') {
      // tasklist /fo csv /nh produces one CSV row per matching process:
      //   "process.exe","5678","Console","1","45,672 K"
      // The last quoted field before the newline is the Working Set in KB.
      // pid is a number so there is no shell-injection surface here.
      const out = await execFileText('tasklist', [
        '/fi', `PID eq ${pid}`,
        '/fo', 'csv',
        '/nh',
      ]);
      // Match the memory field; strip locale thousands separators before parsing.
      const match = /"([\d ,.]+)\s*K"/i.exec(out);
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
  return s
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trimEnd();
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
  elapsedMs: number;
}

/* ------------------------------------------------------------------ */
/*  Compile scratch dir                                               */
/* ------------------------------------------------------------------ */

interface PreparedRun {
  /** Working directory containing the source and compiled artifact. */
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
  /** Per-test memory limit in bytes (0 = unlimited / no monitoring). */
  private memoryLimitBytes: number = 0;
  /** User-configured upper bound on concurrent executions. */
  private maxParallelism: number = 4;
  /** When true, apply best-effort ulimit caps on POSIX (see security note). */
  private resourceLimits: boolean = false;
  /** Track active child processes so we can kill them on cancel/dispose */
  private readonly _activeProcesses: Set<cp.ChildProcess> = new Set();
  /** Abort controller for the current run — allows cancellation */
  private _currentAbort: AbortController | null = null;

  constructor(timeLimitMs: number = 3000) {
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
    for (const proc of this._activeProcesses) {
      try { proc.kill('SIGKILL'); } catch { /* already dead */ }
    }
    this._activeProcesses.clear();
  }

  /**
   * Dispose — clean up everything. Call on extension deactivate.
   */
  dispose(): void {
    this.cancel();
  }

  /* ---------- compile scratch ---------- */

  /**
   * Compile the source into a fresh per-run temp directory.
   * The caller is responsible for deleting the directory after use.
   */
  private async prepare(
    code: string,
    lang: LanguageConfig,
    filePath: string,
    abort?: AbortController
  ): Promise<PreparedRun> {
    const srcName = path.basename(lang.sourceFileName(path.basename(filePath)));
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cpjudge-'));
    try {
      await fsp.chmod(dir, 0o700).catch(() => {});
      const srcPath = path.join(dir, srcName);
      const outPath = path.join(dir, 'a.out');

      await fsp.writeFile(srcPath, code, 'utf-8');

      if (lang.compileCommand) {
        if (abort?.signal.aborted) { return { dir, srcPath, outPath }; }

        const compileResult = await this.exec(
          lang.compileCommand(srcPath, outPath),
          dir,
          '',
          15000
        );

        if (compileResult.exitCode !== 0) {
          await cleanDir(dir);
          return {
            dir: '',
            srcPath,
            outPath,
            compileError: { stderr: compileResult.stderr, exitCode: compileResult.exitCode },
          };
        }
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
  async runTest(
    code: string,
    lang: LanguageConfig,
    testCase: TestCase,
    filePath: string = 'solution'
  ): Promise<TestResult> {
    const prep = await this.prepare(code, lang, filePath);

    if (prep.compileError) {
      return {
        testCase,
        status: 'CE',
        executionTimeMs: 0,
        memoryKb: null,
        stdout: '',
        stderr: prep.compileError.stderr,
        exitCode: prep.compileError.exitCode,
        compileError: prep.compileError.stderr,
      };
    }

    try {
      const runCmd = lang.runCommand(prep.srcPath, prep.outPath);
      const result = await this.exec(runCmd, prep.dir, testCase.input, this.timeLimitMs, this.memoryLimitBytes);
      return this.buildTestResult(testCase, result);
    } finally {
      void cleanDir(prep.dir);
    }
  }

  /**
   * Run all test cases with parallelism for compiled languages.
   * Cancels any previous in-flight run first.
   */
  async runAll(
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
      if (abort.signal.aborted) { return results; }

      prep = await this.prepare(code, lang, filePath, abort);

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

      // Run tests in parallel batches for compiled languages (binary is standalone).
      // Interpreted languages run sequentially to avoid file contention.
      const parallelism = lang.compileCommand ? this.effectiveParallelism() : 1;

      for (let batchStart = 0; batchStart < testCases.length; batchStart += parallelism) {
        if (abort.signal.aborted) { break; }

        const batchEnd = Math.min(batchStart + parallelism, testCases.length);
        const batch: Promise<void>[] = [];

        for (let i = batchStart; i < batchEnd; i++) {
          batch.push(
            (async (idx: number) => {
              if (abort.signal.aborted) { return; }

              const tc = testCases[idx];
              const runCmd = lang.runCommand(prep.srcPath, prep.outPath);
              const result = await this.exec(runCmd, prep.dir, tc.input, this.timeLimitMs, this.memoryLimitBytes);

              if (abort.signal.aborted) { return; }

              const testResult = this.buildTestResult(tc, result);
              results[idx] = testResult;
              onProgress?.(idx, testResult);
            })(i)
          );
        }

        await Promise.all(batch);
      }

      return results;
    } finally {
      if (this._currentAbort === abort) {
        this._currentAbort = null;
      }
      if (prep?.dir) { void cleanDir(prep.dir); }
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
  private buildSpawnArgs(cmd: string[]): [string, string[]] {
    const [bin, ...args] = cmd;

    if (this.resourceLimits && process.platform !== 'win32') {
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
    if (r.timedOut) {
      return { testCase: tc, status: 'TLE', executionTimeMs: this.timeLimitMs, memoryKb, stdout: r.stdout, stderr: r.stderr, exitCode: null };
    }
    if (r.memExceeded) {
      return { testCase: tc, status: 'MLE', executionTimeMs: r.elapsedMs, memoryKb, stdout: r.stdout, stderr: r.stderr, exitCode: null };
    }
    if (r.exitCode !== 0) {
      return { testCase: tc, status: 'RE', executionTimeMs: r.elapsedMs, memoryKb, stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
    }
    const actual = normalise(r.stdout);
    const expected = normalise(tc.expectedOutput);
    return {
      testCase: tc,
      status: actual === expected ? 'AC' : 'WA',
      executionTimeMs: r.elapsedMs,
      memoryKb,
      stdout: r.stdout,
      stderr: r.stderr,
      exitCode: r.exitCode,
    };
  }

  private exec(
    cmd: string[],
    cwd: string,
    stdin: string,
    timeout: number,
    memoryLimitBytes: number = 0
  ): Promise<ExecResult> {
    return new Promise((resolve) => {
      const [bin, args] = this.buildSpawnArgs(cmd);
      const proc = cp.spawn(bin, args, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      // Track the process so we can kill it on cancel
      this._activeProcesses.add(proc);

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutLen = 0;
      let stderrLen = 0;
      let timedOut = false;
      let memExceeded = false;
      let peakMemoryBytes = 0;
      let settled = false;

      // Start timing after spawn — measures actual process runtime
      const startTime = process.hrtime.bigint();

      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill('SIGKILL');
      }, timeout);

      // Poll memory: track the peak RSS and kill if it exceeds the limit.
      let memTimer: ReturnType<typeof setInterval> | undefined;
      let sampling = false;
      if (memoryLimitBytes > 0) {
        const poll = async () => {
          if (settled || sampling || !proc.pid) { return; }
          sampling = true;
          const { rssBytes, hwmBytes } = await sampleMemory(proc.pid);
          sampling = false;
          if (settled || rssBytes === null) { return; }
          // Prefer the kernel's high-water-mark (Linux VmHWM) — it tracks the
          // true peak continuously, so a single late sample still captures
          // spikes that occurred between polling intervals.
          const observed = hwmBytes ?? rssBytes;
          if (observed > peakMemoryBytes) { peakMemoryBytes = observed; }
          if (rssBytes > memoryLimitBytes) {
            memExceeded = true;
            proc.kill('SIGKILL');
          }
        };
        memTimer = setInterval(poll, MEMORY_POLL_INTERVAL_MS);
        void poll();
      }

      proc.stdout.on('data', (d: Buffer) => {
        if (stdoutLen >= 1_000_000) { return; }
        const take = Math.min(d.length, 1_000_000 - stdoutLen);
        stdoutChunks.push(take < d.length ? d.subarray(0, take) : d);
        stdoutLen += take;
        if (stdoutLen >= 1_000_000) { proc.kill('SIGKILL'); }
      });

      proc.stderr.on('data', (d: Buffer) => {
        if (stderrLen >= 1_000_000) { return; }
        const take = Math.min(d.length, 1_000_000 - stderrLen);
        stderrChunks.push(take < d.length ? d.subarray(0, take) : d);
        stderrLen += take;
        if (stderrLen >= 1_000_000) { proc.kill('SIGKILL'); }
      });

      const settle = (code: number | null, errMsg?: string) => {
        if (settled) { return; }
        settled = true;
        clearTimeout(timer);
        if (memTimer) { clearInterval(memTimer); }
        this._activeProcesses.delete(proc);

        const elapsedMs = Math.round(Number(process.hrtime.bigint() - startTime) / 1_000_000);
        const stderr = Buffer.concat(stderrChunks).toString() + (errMsg ? '\n' + errMsg : '');
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString(),
          stderr,
          exitCode: code,
          timedOut,
          memExceeded,
          peakMemoryBytes,
          elapsedMs,
        });

        // Eagerly release everything this process held so the extension host
        // doesn't sit on the captured stdout/stderr or the stream's internal
        // buffers until the next GC. (The compiled binary on disk is untouched.)
        stdoutChunks.length = 0;
        stderrChunks.length = 0;
        releaseProcess(proc);
      };

      proc.on('close', (code) => settle(code));
      proc.on('error', (err) => settle(1, err.message));

      // Write stdin and close. Guard against EPIPE — a program may exit
      // before consuming all of stdin, which would otherwise throw.
      proc.stdin.on('error', () => { /* broken pipe — process already gone */ });
      if (stdin) {
        proc.stdin.write(stdin);
      }
      proc.stdin.end();
    });
  }
}
