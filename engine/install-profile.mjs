// 把引擎配置安装到 $DSH_HOME/profiles/<name>。BFF 启动 dsh 之前调用，也可以单独运行。
import { mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * @param {{ dshHome: string, name?: string, llm: 'account' | 'apikey' }} opts
 *   llm=account：用 DSH_HOME 里已登录的 DeepSeek 账号（本机开发）
 *   llm=apikey ：用环境变量 DEEPSEEK_API_KEY（服务器部署）
 */
export function installProfile({ dshHome, name = 'lingji-engine', llm }) {
  const dir = join(dshHome, 'profiles', name);
  mkdirSync(dir, { recursive: true });

  const patch = JSON.parse(readFileSync(join(here, 'patch.base.json'), 'utf8'));
  patch.push({ id: 'system-prompt', config: { personaPrefix: readFileSync(join(here, 'persona.md'), 'utf8').trim() } });
  if (llm === 'apikey') {
    patch.push({ id: 'llm-deepseek-account', disabled: true });
    patch.push({ id: 'llm-deepseek', config: { apiKeyEnv: 'DEEPSEEK_API_KEY' } });
  } else {
    patch.push({ id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'off' } });
  }

  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `dsh-profile-${name}`, private: true, type: 'module', dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }, null, 2));
  writeFileSync(join(dir, 'cordis.yml'), '[]\n');
  // JSON 是 YAML 的子集，dsh 可以直接读
  writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify(patch, null, 2));

  // 工具源码用软链接指回仓库，import 才能从 engine/node_modules 解析
  const link = join(dir, 'src');
  if (existsSync(link) || lstatExists(link)) rmSync(link, { recursive: true, force: true });
  symlinkSync(join(here, 'src'), link);
  return dir;
}

function lstatExists(p) { try { lstatSync(p); return true; } catch { return false; } }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dshHome = process.env.DSH_HOME;
  if (!dshHome) { console.error('需要设置 DSH_HOME'); process.exit(1); }
  console.log(installProfile({ dshHome, llm: process.env.DEEPSEEK_API_KEY ? 'apikey' : 'account' }));
}
