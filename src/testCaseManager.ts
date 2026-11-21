import * as fsp from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface StoredTestCase {
  id: string;
  input: string;
  expectedOutput: string;
}

interface TestCaseFile {
  version: 1;
  testCases: StoredTestCase[];
}

/* ------------------------------------------------------------------ */
/*  Limits & sanitisation                                             */
/* ------------------------------------------------------------------ */

/** Maximum test cases retained per file. */
export const MAX_TEST_CASES = 200;
/** Maximum characters for input / expected output fields. */
export const MAX_FIELD_LENGTH = 1_000_000; // 1M chars
const MAX_FIXTURE_BYTES = 8 * 1024 * 1024;
/** Allowed characters in an id; anything else is stripped. */
const ID_PATTERN = /[^A-Za-z0-9_-]/g;
const MAX_ID_LENGTH = 64;

function coerceString(value: unknown, max: number): string {
  if (typeof value !== 'string') { return ''; }
  return value.length > max ? value.slice(0, max) : value;
}

/** Normalise an id to a safe, selector- and attribute-friendly token. */
export function sanitizeId(raw: unknown): string {
  const cleaned = typeof raw === 'string'
    ? raw.slice(0, MAX_ID_LENGTH * 2).replace(ID_PATTERN, '').slice(0, MAX_ID_LENGTH)
    : '';
  return cleaned || TestCaseManager.generateId();
}

/**
 * Coerce arbitrary (possibly crafted/malformed) data into a safe, bounded list
 * of test cases. Used on disk load and on inbound webview payloads.
 */
export function sanitizeTestCases(raw: unknown): StoredTestCase[] {
  if (!Array.isArray(raw)) { return []; }

  const seen = new Set<string>();
  const out: StoredTestCase[] = [];

  for (const item of raw) {
    if (out.length >= MAX_TEST_CASES) { break; }
    if (!item || typeof item !== 'object') { continue; }
    const obj = item as Record<string, unknown>;

    let id = sanitizeId(obj.id);
    // Guarantee uniqueness so ids remain safe DOM keys.
    while (seen.has(id)) { id = TestCaseManager.generateId(); }
    seen.add(id);

    out.push({
      id,
      input: coerceString(obj.input, MAX_FIELD_LENGTH),
      expectedOutput: coerceString(obj.expectedOutput, MAX_FIELD_LENGTH),
    });
  }

  return out;
}

async function readFixture(file: string): Promise<string | undefined> {
  // Skip special files before opening. The flags and fstat also protect
  // against a pathname being replaced between the two operations on POSIX.
  if (!(await fsp.lstat(file)).isFile()) { return; }
  const handle = await fsp.open(file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_FIXTURE_BYTES) { return; }
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) { break; }
      length += bytesRead;
    }
    if (length === stat.size) { return buffer.toString('utf8', 0, length); }
  } finally {
    await handle.close();
  }
}

/* ------------------------------------------------------------------ */
/*  Manager                                                            */
/* ------------------------------------------------------------------ */

export class TestCaseManager {
  private static readonly sessionCases = new Map<string, StoredTestCase[]>();
  private static generation = 0;

  /** Clear all test inputs and expected outputs when the extension deactivates. */
  static clear(): void {
    this.generation++;
    this.sessionCases.clear();
  }

  /**
   * Derive the test-cases JSON path from a solution file path.
   * e.g.  /code/a.cpp  →  /code/a.testcases.json
   */
  static testCasePath(solutionPath: string): string {
    const dir = path.dirname(solutionPath);
    const base = path.basename(solutionPath, path.extname(solutionPath));
    return path.join(dir, `${base}.testcases.json`);
  }

  /**
   * Keep edits in RAM only. Existing user-authored test files are read-only
   * inputs; the extension never creates or modifies them.
   */
  static async load(solutionPath: string): Promise<StoredTestCase[]> {
    const cached = this.sessionCases.get(solutionPath);
    if (cached) { return cached.map(testCase => ({ ...testCase })); }
    const generation = this.generation;
    const fp = TestCaseManager.testCasePath(solutionPath);
    let cases: StoredTestCase[] = [];
    try {
      const raw = await readFixture(fp);
      if (raw !== undefined) {
        const data = JSON.parse(raw) as Partial<TestCaseFile>;
        cases = sanitizeTestCases(data?.testCases);
      }
    } catch {
      // Missing file or invalid JSON → treat as no test cases.
      // No file is created for a new session.
    }
    if (generation !== this.generation) { return []; }
    if (!this.sessionCases.has(solutionPath)) { this.sessionCases.set(solutionPath, cases); }
    return this.sessionCases.get(solutionPath)!.map(testCase => ({ ...testCase }));
  }

  /**
   * Update the current session only; never write test data to disk.
   */
  static async save(solutionPath: string, testCases: StoredTestCase[]): Promise<void> {
    this.sessionCases.set(solutionPath, sanitizeTestCases(testCases));
  }

  /**
   * Generate a unique ID for a new test case.
   */
  static generateId(): string {
    return `tc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Remove a test case from the current session.
   */
  static async remove(solutionPath: string, testCaseId: string): Promise<StoredTestCase[]> {
    const generation = this.generation;
    let cases = await TestCaseManager.load(solutionPath);
    if (generation !== this.generation) { return []; }
    cases = cases.filter((tc) => tc.id !== testCaseId);
    await TestCaseManager.save(solutionPath, cases);
    return cases;
  }

  /**
   * Update a test case in the current session.
   */
  static async update(
    solutionPath: string,
    testCaseId: string,
    patch: Partial<Pick<StoredTestCase, 'input' | 'expectedOutput'>>
  ): Promise<StoredTestCase[]> {
    const generation = this.generation;
    const cases = await TestCaseManager.load(solutionPath);
    if (generation !== this.generation) { return []; }
    const tc = cases.find((c) => c.id === testCaseId);
    if (tc) {
      if (patch.input !== undefined) { tc.input = patch.input; }
      if (patch.expectedOutput !== undefined) { tc.expectedOutput = patch.expectedOutput; }
    }
    await TestCaseManager.save(solutionPath, cases);
    return cases;
  }
}
