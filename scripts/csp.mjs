// 정적 빌드 결과의 HTML 에 CSP 를 넣는다. Next 가 만드는 인라인 스크립트는 해시로만 허용해
// 다른 출처 스크립트와 주입된 스크립트가 이 앱 페이지에서 실행되지 않게 한다.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function addCsp(html) {
  if (html.includes('http-equiv="Content-Security-Policy"')) return html;
  const hashes = new Set();
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(attrs) || !body) continue;
    hashes.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  const policy = [
    "default-src 'self'",
    ["script-src 'self'", ...hashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  // charset 선언 바로 뒤(첫 스크립트보다 앞)에 둔다.
  const charset = html.match(/<meta charSet="[^"]*"\s*\/?>/i);
  const at = charset ? charset.index + charset[0].length : html.indexOf('<head>') + '<head>'.length;
  return html.slice(0, at) + meta + html.slice(at);
}

function htmlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(full);
    return entry.name.endsWith('.html') ? [full] : [];
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
  const files = htmlFiles(out);
  for (const file of files) writeFileSync(file, addCsp(readFileSync(file, 'utf8')));
  console.log(`CSP 적용: HTML ${files.length}개`);
}
