import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`缺少环境变量 ${name}，请参考 apps/bff/.env.example`);
  return v;
}

export const config = {
  // 引擎里的工具回头调用中间层时用的口令。每次启动随机生成，只在内存里，经环境变量传给引擎进程
  internalToken: randomUUID() + randomUUID(),
  port: Number(process.env.BFF_PORT ?? 8787),
  dshBin: required('DSH_BIN'),
  dshHome: required('DSH_HOME'),
  dshPort: Number(process.env.DSH_PORT ?? 3091),
  profile: 'lingji-engine',
  llm: process.env.DEEPSEEK_API_KEY ? 'apikey' : 'account',
  dataDir: process.env.BFF_DATA_DIR ?? join(root, 'data'),
} as const;
