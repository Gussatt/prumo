import fs from 'node:fs';

const requiredFiles = [
  'dist/index.html',
  'dist/manifest.json',
  'dist/sw.js',
  'dist/favicon.svg',
  'dist/icon-192.png',
  'dist/icon-512.png',
  'dist/apple-touch-icon.png',
];

for (const file of requiredFiles) {
  if (!fs.existsSync(file)) {
    throw new Error(`Missing required build artifact: ${file}`);
  }
}

const html = fs.readFileSync('dist/index.html', 'utf8');
for (const needle of ['lang="pt-BR"', 'manifest.json', 'sw.js']) {
  if (!html.includes(needle)) {
    throw new Error(`dist/index.html is missing expected PWA snippet: ${needle}`);
  }
}

console.log('verify-web-build: verified all Web & PWA artifacts in dist/');
