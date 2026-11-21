import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface ProcessAccounting {
  event: 'exit';
  cpuTimeMs: number;
  wallTimeMs: number;
  peakMemoryBytes: number;
  exitCode: number;
  cpuExceeded: boolean;
}

export function parseProcessAccounting(line: string): ProcessAccounting | undefined {
  try {
    const value = JSON.parse(line);
    if (value?.event !== 'exit' || !Number.isFinite(value.cpuTimeMs) || value.cpuTimeMs < 0
      || !Number.isFinite(value.wallTimeMs) || value.wallTimeMs < 0
      || !Number.isSafeInteger(value.peakMemoryBytes) || value.peakMemoryBytes < 0
      || !Number.isInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255
      || typeof value.cpuExceeded !== 'boolean') { return undefined; }
    return value as ProcessAccounting;
  } catch { return undefined; }
}

let processHelper: Promise<string | undefined> | undefined;

export function nativeProcessHelper(): Promise<string | undefined> {
  processHelper ??= (async () => {
    if (!['darwin', 'linux'].includes(process.platform)) { return undefined; }
    const executable = path.resolve(__dirname, '../native', `${process.platform}-${process.arch}`, 'measure');
    try {
      const response = await new Promise<string>((resolve, reject) => {
        execFile(executable, ['--probe'], { timeout: 2000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
      });
      return response.trim() === 'cpjudge-process-accounting-v1' ? executable : undefined;
    } catch { return undefined; }
  })();
  return processHelper;
}

/** System time implementations have different flags and peak-RSS units. */
export function resourceUsageArgs(file: string | undefined, platform: string = process.platform): string[] | undefined {
  const output = file === undefined ? [] : ['-o', file];
  if (platform === 'darwin') { return ['-l', ...output]; }
  if (platform === 'linux') { return ['-f', 'CPJUDGE_MAX_RSS_KB=%M', ...output]; }
  return undefined;
}

/** Peak RSS survives process exit, unlike a live ps or /proc sample. */
export function parsePeakMemory(text: string, platform: string = process.platform): number | null {
  const match = platform === 'darwin'
    ? /^\s*(\d+)\s+maximum resident set size\s*$/m.exec(text)
    : platform === 'linux' ? /^CPJUDGE_MAX_RSS_KB=(\d+)\s*$/m.exec(text) : null;
  const bytes = match ? Number(match[1]) * (platform === 'linux' ? 1024 : 1) : 0;
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

let available: Promise<boolean> | undefined;

export async function readPeakMemory(file: string): Promise<number | null> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 4096) { return null; }
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer);
    return parsePeakMemory(buffer.toString('utf8', 0, bytesRead));
  } finally {
    await handle.close();
  }
}

export function nativeMemoryAvailable(): Promise<boolean> {
  available ??= probe();
  return available;
}

async function probe(): Promise<boolean> {
  const args = resourceUsageArgs(undefined);
  if (!args) { return false; }
  try {
    const usage = await new Promise<string>((resolve, reject) => {
      execFile('/usr/bin/time', [...args, '/bin/sh', '-c', 'exit 0'], {
        timeout: 2000, env: { ...process.env, LC_ALL: 'C' },
      }, (error, _stdout, stderr) => error ? reject(error) : resolve(stderr));
    });
    return parsePeakMemory(usage) !== null;
  } catch {
    // Missing GNU time, older macOS, or restricted process-accounting access:
    // retain live monitoring and report unavailable readings honestly.
    return false;
  }
}
