import * as path from 'path';

export interface LanguageConfig {
  id: string;
  name: string;
  extensions: string[];
  /** Command to compile. `{source}` and `{output}` are replaced at runtime. null = interpreted. */
  compileCommand: ((sourcePath: string, outputPath: string) => string[]) | null;
  /** Some toolchains need longer to build their standard library on first use. */
  compileTimeoutMs?: number;
  /** Command to run the compiled/interpreted program. `{source}` / `{output}` replaced at runtime. */
  runCommand: (sourcePath: string, outputPath: string) => string[];
  /** The file name pattern the temp source file should use (some languages require specific names). */
  sourceFileName: (originalName: string) => string;
}

export const LANGUAGES: Record<string, LanguageConfig> = {
  c: {
    id: 'c',
    name: 'C',
    extensions: ['.c'],
    compileCommand: (source, output) => ['gcc', '-O2', '-pipe', '-std=c17', '-o', output, source, '-lm'],
    runCommand: (_source, output) => [output],
    sourceFileName: (_original) => 'solution.c',
  },
  cpp: {
    id: 'cpp',
    name: 'C++',
    extensions: ['.cpp', '.cc', '.cxx', '.c++'],
    compileCommand: (source, output) => ['g++', '-O2', '-pipe', '-std=c++17', '-o', output, source],
    runCommand: (_source, output) => [output],
    sourceFileName: (_original) => 'solution.cpp',
  },
  rust: {
    id: 'rust',
    name: 'Rust',
    extensions: ['.rs'],
    compileCommand: (source, output) => ['rustc', '-O', '--edition=2021', '-o', output, source],
    runCommand: (_source, output) => [output],
    sourceFileName: (_original) => 'solution.rs',
  },
  go: {
    id: 'go',
    name: 'Go',
    extensions: ['.go'],
    compileCommand: (source, output) => ['go', 'build', '-trimpath', '-o', output, source],
    compileTimeoutMs: 60000,
    runCommand: (_source, output) => [output],
    sourceFileName: (_original) => 'solution.go',
  },
  python: {
    id: 'python',
    name: 'Python',
    extensions: ['.py'],
    compileCommand: null,
    runCommand: (source) => ['python3', source],
    sourceFileName: (_original) => 'solution.py',
  },
  java: {
    id: 'java',
    name: 'Java',
    extensions: ['.java'],
    compileCommand: (source) => ['javac', '-proc:none', '-classpath', path.dirname(source), source],
    runCommand: (source) => {
      const dir = path.dirname(source);
      const className = path.basename(source, '.java');
      return ['java', '-cp', dir, className];
    },
    sourceFileName: (original) => {
      // Java requires the file name to match the public class name.
      // Always preserve the original name so it matches the class inside.
      return path.basename(original, path.extname(original)) + '.java';
    },
  },
  javascript: {
    id: 'javascript',
    name: 'JavaScript',
    extensions: ['.js', '.mjs'],
    compileCommand: null,
    runCommand: (source) => ['node', source],
    sourceFileName: (original) => path.extname(original).toLowerCase() === '.mjs' ? 'solution.mjs' : 'solution.js',
  },
};

/**
 * Detect the language from a file extension.
 */
export function detectLanguage(filePath: string): LanguageConfig | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return Object.values(LANGUAGES).find((lang) => lang.extensions.includes(ext));
}

/**
 * Detect language from a VS Code languageId string.
 */
export function detectLanguageFromId(languageId: string): LanguageConfig | undefined {
  const map: Record<string, string> = {
    cpp: 'cpp',
    c: 'c',
    rust: 'rust',
    go: 'go',
    python: 'python',
    java: 'java',
    javascript: 'javascript',
    javascriptreact: 'javascript',
  };
  const key = Object.hasOwn(map, languageId) ? map[languageId] : undefined;
  return key ? LANGUAGES[key] : undefined;
}
