import * as fsp from 'node:fs/promises';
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
    ? raw.replace(ID_PATTERN, '').slice(0, MAX_ID_LENGTH)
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

/* ------------------------------------------------------------------ */
/*  Manager                                                            */
/* ------------------------------------------------------------------ */

export class TestCaseManager {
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
   * Load test cases from disk. Returns empty array if file does not exist.
   * Async so it never blocks the extension host event loop.
   */
  static async load(solutionPath: string): Promise<StoredTestCase[]> {
    const fp = TestCaseManager.testCasePath(solutionPath);
    try {
      const raw = await fsp.readFile(fp, 'utf-8');
      const data = JSON.parse(raw) as Partial<TestCaseFile>;
      // Sanitise on load — the file is user-editable and may be crafted.
      return sanitizeTestCases(data?.testCases);
    } catch {
      // Missing file or invalid JSON → treat as no test cases.
      return [];
    }
  }

  /**
   * Save test cases to disk alongside the solution.
   */
  static async save(solutionPath: string, testCases: StoredTestCase[]): Promise<void> {
    const fp = TestCaseManager.testCasePath(solutionPath);
    if (testCases.length === 0) {
      // Clean up the file when no test cases remain
      try { await fsp.unlink(fp); } catch { /* file may not exist */ }
      return;
    }
    const data: TestCaseFile = { version: 1, testCases };
    const tmp = fp + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
    await fsp.rename(tmp, fp);
  }

  /**
   * Generate a unique ID for a new test case.
   */
  static generateId(): string {
    return `tc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Add a test case and persist.
   */
  static async add(
    solutionPath: string,
    input: string,
    expectedOutput: string
  ): Promise<StoredTestCase[]> {
    const cases = await TestCaseManager.load(solutionPath);
    const [safe] = sanitizeTestCases([{ id: TestCaseManager.generateId(), input, expectedOutput }]);
    if (safe) { cases.push(safe); }
    await TestCaseManager.save(solutionPath, cases);
    return cases;
  }

  /**
   * Remove a test case by ID and persist.
   */
  static async remove(solutionPath: string, testCaseId: string): Promise<StoredTestCase[]> {
    let cases = await TestCaseManager.load(solutionPath);
    cases = cases.filter((tc) => tc.id !== testCaseId);
    await TestCaseManager.save(solutionPath, cases);
    return cases;
  }

  /**
   * Update a test case in place and persist.
   */
  static async update(
    solutionPath: string,
    testCaseId: string,
    patch: Partial<Pick<StoredTestCase, 'input' | 'expectedOutput'>>
  ): Promise<StoredTestCase[]> {
    const cases = await TestCaseManager.load(solutionPath);
    const tc = cases.find((c) => c.id === testCaseId);
    if (tc) {
      if (patch.input !== undefined) { tc.input = patch.input; }
      if (patch.expectedOutput !== undefined) { tc.expectedOutput = patch.expectedOutput; }
    }
    await TestCaseManager.save(solutionPath, cases);
    return cases;
  }
}
