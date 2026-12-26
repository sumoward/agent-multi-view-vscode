// npm only installs the PTY prebuild for the host; a universal VSIX needs all of them.
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const lock = require(path.join(root, 'package-lock.json'));
const wanted = require(path.join(root, 'node_modules/@lydell/node-pty/package.json')).optionalDependencies;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ptys-'));

for (const [name, version] of Object.entries(wanted)) {
  const dir = path.join(root, 'node_modules', name);
  if (fs.existsSync(path.join(dir, 'package.json'))) continue;
  const tgz = path.join(tmp, execFileSync('npm', ['pack', `${name}@${version}`, '--silent'], { cwd: tmp, shell: process.platform === 'win32' }).toString().trim());
  const integrity = 'sha512-' + createHash('sha512').update(fs.readFileSync(tgz)).digest('base64');
  if (integrity !== lock.packages[`node_modules/${name}`].integrity) throw new Error(`integrity mismatch for ${name}`);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-xzf', tgz, '-C', dir, '--strip-components=1']);
  console.log(`fetched ${name}@${version}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
