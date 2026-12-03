import fs from 'node:fs';
import path from 'node:path';

const distHtmlPath = path.resolve(process.cwd(), 'dist', 'index.html');

if (!fs.existsSync(distHtmlPath)) {
  console.error(`patch-web-html: ${distHtmlPath} not found`);
  process.exit(1);
}

let html = fs.readFileSync(distHtmlPath, 'utf8');

// Ensure <html lang="pt-BR">
if (/<html\b[^>]*\blang=/i.test(html)) {
  html = html.replace(/(<html\b[^>]*\blang=)(["'])[^"']*\2/i, '$1"pt-BR"');
} else {
  html = html.replace(/<html\b/i, '<html lang="pt-BR"');
}

// Ensure <title>Prumo</title>
if (/<title>[\s\S]*?<\/title>/i.test(html)) {
  html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>Prumo</title>');
} else {
  html = html.replace(/<\/head>/i, '  <title>Prumo</title>\n</head>');
}

// Ensure viewport-fit=cover
if (/<meta\b[^>]*name=["']viewport["'][^>]*>/i.test(html)) {
  html = html.replace(
    /(<meta\b[^>]*name=["']viewport["'][^>]*content=["'])([^"']*)(["'][^>]*>)/i,
    (match, prefix, content, suffix) => {
      if (content.includes('viewport-fit=cover')) return match;
      return `${prefix}${content}, viewport-fit=cover${suffix}`;
    },
  );
}

// Remove Expo's default favicon.ico link if present so /favicon.svg takes precedence
html = html.replace(/<link\b[^>]*rel=["']icon["'][^>]*href=["']\/favicon\.ico["'][^>]*>\s*/gi, '');

const headSnippets = [
  {
    check: /name=["']theme-color["']/i,
    tag: '<meta name="theme-color" content="#F59E0B" />',
  },
  {
    check: /name=["']apple-mobile-web-app-capable["']/i,
    tag: '<meta name="apple-mobile-web-app-capable" content="yes" />',
  },
  {
    check: /name=["']apple-mobile-web-app-status-bar-style["']/i,
    tag: '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
  },
  {
    check: /name=["']apple-mobile-web-app-title["']/i,
    tag: '<meta name="apple-mobile-web-app-title" content="Prumo" />',
  },
  {
    check: /href=["']\/favicon\.svg["']/i,
    tag: '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
  },
  {
    check: /href=["']\/manifest\.json["']/i,
    tag: '<link rel="manifest" href="/manifest.json" />',
  },
  {
    check: /href=["']\/apple-touch-icon\.png["']/i,
    tag: '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
  },
  {
    check: /href=["']https:\/\/fonts\.googleapis\.com["']/i,
    tag: '<link rel="preconnect" href="https://fonts.googleapis.com" />',
  },
  {
    check: /href=["']https:\/\/fonts\.gstatic\.com["']/i,
    tag: '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />',
  },
  {
    check: /fonts\.googleapis\.com\/css2\?family=Outfit/i,
    tag: '<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400..800&display=swap" rel="stylesheet" />',
  },
  {
    check: /navigator\.serviceWorker\.register\(['"]\/sw\.js['"]\)/i,
    tag: "<script>if ('serviceWorker' in navigator && location.hostname !== 'localhost') { window.addEventListener('load', function() { navigator.serviceWorker.register('/sw.js').catch(function() {}); }); }</script>",
  },
];

const missingTags = headSnippets
  .filter(({ check }) => !check.test(html))
  .map(({ tag }) => `  ${tag}`);

if (missingTags.length > 0) {
  html = html.replace(/<\/head>/i, `${missingTags.join('\n')}\n</head>`);
}

fs.writeFileSync(distHtmlPath, html, 'utf8');
console.log('patch-web-html: patched dist/index.html');
