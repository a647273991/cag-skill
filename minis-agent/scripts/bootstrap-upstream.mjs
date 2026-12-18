import { mkdir, readFile, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function checkoutPlan(lock, destination) {
  if (lock.repository !== 'https://github.com/ccch1mneyyy/dsh-Go.git'
      || !/^[a-f0-9]{40}$/.test(lock.commit)) throw new Error('请先核对上游仓库与完整提交哈希。');
  return [
    ['clone', '--filter=blob:none', '--no-checkout', '--depth', '1', '--no-tags', lock.repository, destination],
    ['-C', destination, 'fetch', '--depth', '1', 'origin', lock.commit],
    ['-C', destination, 'checkout', '-b', 'minis-agent-workbench', lock.commit],
  ];
}

export async function bootstrapUpstream() {
  const { dshGo: lock } = JSON.parse(await readFile(resolve(root, 'upstream.lock.json'), 'utf8'));
  const destination = resolve(root, 'upstream/dsh-go');
  const git = args => execFileSync('git', args, { cwd: root,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: 'inherit' });
  let existing;
  try { existing = await stat(destination); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!existing) {
    await mkdir(dirname(destination), { recursive: true });
    for (const command of checkoutPlan(lock, destination)) git(command);
  }
  const output = args => execFileSync('git', ['-C', destination, ...args], { encoding: 'utf8' }).trim();
  if (resolve(output(['rev-parse', '--show-toplevel'])) !== destination
      || output(['rev-parse', 'HEAD']) !== lock.commit) {
    throw new Error('已有上游副本不符合锁定版本；未切分支或覆盖改动。');
  }
  console.log('上游提交已确认；未执行其中的构建脚本。');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await bootstrapUpstream();
