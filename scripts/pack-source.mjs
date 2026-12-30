import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const releaseDir = path.join(root, 'release');
fs.mkdirSync(releaseDir, { recursive: true });

const sourceZipPath = path.join(releaseDir, 'kiwi-proxy-source.zip');
if (fs.existsSync(sourceZipPath)) fs.unlinkSync(sourceZipPath);

// Clean source archive for Mozilla AMO reviewers to reproduce dist/ and kiwi-proxy-firefox.xpi
const includePaths = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'popup.html',
  'options.html',
  'README.md',
  'PRIVACY.md',
  'public',
  'src',
  'scripts',
].filter((rel) => fs.existsSync(path.join(root, rel)));

execFileSync(
  'zip',
  ['-r', '-q', sourceZipPath, ...includePaths, '-x', '*.DS_Store', '*/.DS_Store'],
  { cwd: root }
);

console.log(
  `Packaged AMO source archive: ${sourceZipPath} (${fs.statSync(sourceZipPath).size} bytes)`
);
