const esbuild = require('esbuild');
const fs = require('fs');

async function main() {
  fs.rmSync('dist', { recursive: true, force: true });
  const common = { bundle: true, sourcemap: false, minify: process.argv.includes('--production'), logLevel: 'warning' };
  await esbuild.build({ ...common, entryPoints: ['src/ext/extension.ts'], outfile: 'dist/extension.js', platform: 'node', target: 'node20', format: 'cjs', external: ['vscode', '@lydell/node-pty'] });
  await esbuild.build({ ...common, entryPoints: { webview: 'src/webview/main.ts', settings: 'src/webview/settings.ts' }, outdir: 'dist', platform: 'browser', target: 'es2022', format: 'iife' });
  fs.copyFileSync('src/webview/webview.css', 'dist/webview.css');
  fs.copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css');
}

main().catch(() => process.exit(1));
