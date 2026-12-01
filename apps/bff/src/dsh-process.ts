// 启动并看管 dsh 进程。启动凭据只留在内存里，不写日志、不落盘。
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { installProfile } from '../../../engine/install-profile.mjs';
import { config } from './config.ts';

const redact = (line: string) => line.replace(/([?&]token=)[^\s&]+/g, '$1[已隐藏]');

export interface DshHandle {
  baseUrl: string;
  token: string;
  child: ChildProcess;
}

export function startDsh(): Promise<DshHandle> {
  installProfile({ dshHome: config.dshHome, name: config.profile, llm: config.llm });
  // dsh 会把启动目录当作会话的工作目录，给它一个空目录
  const cwd = join(config.dataDir, 'workspace');
  mkdirSync(cwd, { recursive: true });

  const child = spawn(
    config.dshBin,
    ['--profile', config.profile, '--no-open', '--host', '127.0.0.1', '--port', String(config.dshPort)],
    { cwd, env: { ...process.env, DSH_HOME: config.dshHome, DSH_TELEMETRY_DISABLED: '1', LINGJI_BFF_URL: `http://127.0.0.1:${config.port}`, LINGJI_INTERNAL_TOKEN: config.internalToken }, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('dsh 启动超时（90 秒）')), 90_000);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`dsh 退出，代码 ${code}`)); });
    for (const stream of [child.stdout!, child.stderr!]) {
      createInterface({ input: stream }).on('line', (line) => {
        const m = line.match(/dsh web: (https?:\/\/\S+)/);
        if (m) {
          const url = new URL(m[1]);
          const token = url.searchParams.get('token');
          if (token) { clearTimeout(timer); resolve({ baseUrl: url.origin, token, child }); return; }
        }
        console.log('[dsh]', redact(line).slice(0, 400));
      });
    }
  });
}
