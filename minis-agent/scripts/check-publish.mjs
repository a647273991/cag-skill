import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const topFiles = ['README.md', 'LICENSE', 'UPSTREAM-NOTICE.md', 'package.json', 'package-lock.json', '.gitignore', 'upstream.lock.json'];
const sourceDirs = ['.github', 'docs', 'scripts', 'tests', 'web', 'integration'];
const skipped = new Set(['.git', '.dart_tool', '.tools', 'node_modules', 'build', 'dist']);
const rules = [
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['provider-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
];

export function credentialFindings(text) {
  return rules.filter(([, expression]) => expression.test(text)).map(([name]) => name);
}

export async function publishFiles(base = root) {
  const files = [...topFiles, 'reference/provenance.json', 'reference/original-ui.html'];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (skipped.has(entry.name)) continue;
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && /\.(?:md|json|mjs|js|css|html|dart|ya?ml|lock)$/.test(entry.name)) {
        files.push(relative(base, path).split('\\').join('/'));
      }
    }
  }
  for (const dir of sourceDirs) await visit(resolve(base, dir));
  return [...new Set(files)].sort();
}

export async function checkPublish() {
  const files = await publishFiles();
  const findings = [];
  for (const path of files) {
    const text = await readFile(resolve(root, path), 'utf8');
    for (const type of credentialFindings(text)) findings.push({ path, type });
  }
  return { files, findings, note: '基础模式扫描不能保证发现所有秘密；实际推送前仍须核对清单与仓库可见性。' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkPublish();
  console.log(JSON.stringify(result, null, 2));
  if (result.findings.length) process.exitCode = 1;
}
