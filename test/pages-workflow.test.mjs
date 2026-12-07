import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// 取出 jobs 底下某個 job 的區塊文字（兩格縮排的 key 到下一個同層 key）
function jobBlock(name) {
  const lines = (text.split(/^jobs:\n/m)[1] || '').split('\n');
  const start = lines.findIndex((l) => l === '  ' + name + ':');
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}\S/.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start + 1, end).join('\n');
}

test('pages.yml：有 build 與 deploy 兩個 job', () => {
  assert.ok(jobBlock('build'), '缺 build job');
  assert.ok(jobBlock('deploy'), '缺 deploy job');
});

test('pages.yml：deploy 需要 build', () => {
  assert.match(jobBlock('deploy'), /^    needs: build$/m);
});

test('pages.yml：upload 在 build、deploy-pages 在 deploy', () => {
  assert.match(jobBlock('build'), /actions\/upload-pages-artifact@/);
  assert.doesNotMatch(jobBlock('build'), /actions\/deploy-pages@/);
  assert.match(jobBlock('deploy'), /actions\/deploy-pages@/);
  assert.doesNotMatch(jobBlock('deploy'), /actions\/upload-pages-artifact@/);
});

test('pages.yml：deploy 後有 verify job，網址取自 Pages 的 page_url 輸出，只用 node（腳本內用 curl），不新增套件', () => {
  assert.match(jobBlock('verify'), /^    needs: deploy$/m);
  assert.match(jobBlock('deploy'), /page_url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);
  assert.match(jobBlock('verify'), /PAGE_URL: \$\{\{ needs\.deploy\.outputs\.page_url \}\}/);
  assert.match(jobBlock('verify'), /run: node scripts\/check-deploy\.mjs "\$PAGE_URL"/);
  assert.match(jobBlock('verify'), /actions\/checkout@/);
  assert.doesNotMatch(jobBlock('verify'), /npm (i|ci|install)\b|npx |setup-node|pip |apt/);
  assert.doesNotMatch(text, /https?:\/\/[a-z0-9-]+\.github\.io/i);
});
