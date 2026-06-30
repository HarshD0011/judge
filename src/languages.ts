import * as path from 'path';

export interface LanguageConfig {
  id: string;
  name: string;
  extensions: string[];
  /** Command to compile. `{source}` and `{output}` are replaced at runtime. null = interpreted. */
  compileCommand: ((sourcePath: string, outputPath: string) => string[]) | null;
  /** Command to run the compiled/interpreted program. `{source}` / `{output}` replaced at runtime. */
  runCommand: (sourcePath: string, outputPath: string) => string[];
  /** The file name pattern the temp source file should use (some languages require specific names). */
  sourceFileName: (originalName: string) => string;
}

export const LANGUAGES: Record<string, LanguageConfig> = {
  cpp: {
    id: 'cpp',
    name: 'C++',
    extensions: ['.cpp', '.cc', '.cxx', '.c++'],
    compileCommand: (source, output) => ['g++', '-O2', '-pipe', '-std=c++17', '-o', output, source],
    runCommand: (_source, output) => [output],
    sourceFileName: (_original) => 'solution.cpp',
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
    compileCommand: (source, _output) => ['javac', source],
    runCommand: (source) => {
      const dir = path.dirname(source);
      const className = path.basename(source, '.java');
      return ['java', '-cp', dir, className];
    },
    sourceFileName: (original) => {
      // Java requires the file name to match the public class name.
      // Always preserve the original name so it matches the class inside.
      return path.basename(original);
    },
  },
  javascript: {
    id: 'javascript',
    name: 'JavaScript',
    extensions: ['.js', '.mjs'],
    compileCommand: null,
    runCommand: (source) => ['node', source],
    sourceFileName: (_original) => 'solution.js',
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
    c: 'cpp',
    python: 'python',
    java: 'java',
    javascript: 'javascript',
    javascriptreact: 'javascript',
  };
  const key = map[languageId];
  return key ? LANGUAGES[key] : undefined;
}
