const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// This builds extension code, never a submission. Matching binaries ship in
// the VSIX; end users do not need a compiler for the measurement helper.
if (process.env.CPJUDGE_SKIP_NATIVE !== '1' && (process.platform === 'darwin' || process.platform === 'linux')) {
  const root = path.resolve(__dirname, '..');
  const directory = path.join(root, 'native', `${process.platform}-${process.arch}`);
  fs.mkdirSync(directory, { recursive: true });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
    ...(process.platform === 'darwin' ? ['-mmacosx-version-min=11.0'] : []),
    path.join(root, 'native/measure.c'), '-o', path.join(directory, 'measure')], { stdio: 'inherit' });
}
