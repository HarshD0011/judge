const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const releaseTag = `v${manifest.version}`;
const docsRef = process.env.GITHUB_REF === `refs/tags/${releaseTag}` ? releaseTag : 'main';
const host = `${process.platform}-${process.arch}`;
const target = process.argv[2] ?? host;
const targets = new Set(['universal', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64']);

if (process.argv.length > 3 || !targets.has(target)) {
  console.error(`Usage: npm run package -- [${[...targets].join('|')}]`);
  process.exit(1);
}
if (target !== 'universal' && target !== host) {
  console.error(`Build ${target} on a matching host; this host is ${host}.`);
  process.exit(1);
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cpjudge-package-'));
try {
  const native = target.startsWith('darwin-') || target.startsWith('linux-');
  const ignore = path.join(directory, '.vscodeignore');
  fs.writeFileSync(ignore, fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8')
    + (native ? `\n!native/${target}/measure\n` : ''));
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  const output = path.join(root, 'dist', `${manifest.name}-${manifest.version}-${target}.vsix`);
  const result = spawnSync(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package',
    '--no-dependencies', '--githubBranch', docsRef, '--ignoreFile', ignore, '--out', output,
    ...(target === 'universal' ? [] : ['--target', target])], {
    cwd: root,
    env: { ...process.env, CPJUDGE_SKIP_NATIVE: native ? '0' : '1' },
    stdio: 'inherit',
  });
  if (result.error) { throw result.error; }
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
