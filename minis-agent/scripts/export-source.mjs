import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPublish, credentialFindings } from './check-publish.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function exportSource() {
  const audit = await checkPublish();
  if (audit.findings.length) throw new Error('源码清单有凭据告警，停止导出；不打印命中内容。');
  const output = resolve(root, 'build/source-exports');
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(resolve(output, 'source-'));
  const records = [];
  for (const path of audit.files) {
    const source = resolve(root, path);
    const target = resolve(directory, path);
    const data = await readFile(source);
    if (credentialFindings(data.toString('utf8')).length) throw new Error(`文件在检查后发生凭据变化：${path}`);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target, constants.COPYFILE_EXCL);
    // Verify the copied bytes, not just the source read before copying.
    const copied = await readFile(target);
    const sha256 = createHash('sha256').update(copied).digest('hex');
    if (!copied.equals(data)) throw new Error(`复制期间内容发生变化：${path}`);
    records.push({ path, bytes: copied.length, sha256 });
  }
  const manifest = `${directory}.manifest.json`;
  await writeFile(manifest, JSON.stringify({ format: 1, developmentSourceOnly: true, files: records }, null, 2) + '\n', { flag: 'wx' });
  return { directory, manifest, fileCount: records.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await exportSource(), null, 2));
