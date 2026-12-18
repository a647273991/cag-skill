import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { exportSource } from './export-source.mjs';

const exported = await exportSource();
console.log(`只在新源码目录验证：${exported.directory}`);
const commands = [
  ['ci', '--ignore-scripts', '--offline', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'],
  ['test'], ['run', 'build:web'], ['run', 'publish:check'],
];
for (const args of commands) {
  console.log(`执行：npm ${args.join(' ')}`);
  const result = spawnSync('npm', args, { cwd: exported.directory, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`新目录验证失败，退出码 ${result.status ?? result.signal}；不自动重试。`);
}
const report = `${exported.directory}.validation.json`;
await writeFile(report, JSON.stringify({ ...exported, commands, allExitedZero: true,
  note: '没有使用原工程node_modules，没有获取上游源码或编译APK；npm依赖仅从本机公开包缓存按锁文件安装。' }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ ...exported, report, verified: true }, null, 2));
