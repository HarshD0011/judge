import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/extension.test.js',
	version: '1.93.1',
	launchArgs: ['--disable-gpu', '--no-sandbox'],
});
