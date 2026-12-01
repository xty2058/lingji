// 邀请码管理命令。用法见 `npm run invite`（不带参数会打印帮助）。
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createInviteStore } from './invite.ts';

const dataDir = process.env.BFF_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const store = createInviteStore(dataDir);

const HELP = `邀请码管理

  npm run invite -- list                          查看所有邀请码和使用情况
  npm run invite -- add <邀请码> [--max 人数] [--note 备注]   新增
  npm run invite -- disable <邀请码>              停用（用它进来的访客立即失去权限）
  npm run invite -- enable <邀请码>               重新启用
  npm run invite -- max <邀请码> <人数|unlimited>  修改人数上限
  npm run invite -- remove <邀请码>               删除

邀请码不区分大小写。改动立即生效，不需要重启服务。`;

function parseMax(v: string | undefined): number | null {
  if (v === undefined || v === 'unlimited') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) { console.error('人数上限必须是正整数，或 unlimited'); process.exit(1); }
  return n;
}

const { positionals, values } = parseArgs({ allowPositionals: true, options: { max: { type: 'string' }, note: { type: 'string' } } });
const [cmd, code, extra] = positionals;
const need = () => { if (!code) { console.error('缺少邀请码\n\n' + HELP); process.exit(1); } return code; };
const notFound = () => { console.error(`没有这个邀请码：${code}`); process.exit(1); };

switch (cmd) {
  case 'list': {
    const rows = store.list();
    if (rows.length === 0) { console.log('还没有邀请码。用 `npm run invite -- add <邀请码>` 新增一个。'); break; }
    console.table(rows.map((r) => ({ 邀请码: r.code, 状态: r.disabled ? '已停用' : '可用', 已使用: r.uses, 上限: r.maxUses ?? '不限', 备注: r.note, 创建时间: new Date(r.createdAt).toLocaleString('zh-CN') })));
    break;
  }
  case 'add': {
    const result = store.add(need(), { note: values.note, maxUses: parseMax(values.max) });
    console.log(result === 'added' ? `已新增邀请码：${code}` : `邀请码已存在：${code}`);
    if (result === 'exists') process.exit(1);
    break;
  }
  case 'disable': console.log(store.update(need(), { disabled: true }) ? `已停用：${code}` : notFound()); break;
  case 'enable': console.log(store.update(need(), { disabled: false }) ? `已启用：${code}` : notFound()); break;
  case 'max': console.log(store.update(need(), { maxUses: parseMax(extra) }) ? `已更新人数上限：${code} → ${extra ?? 'unlimited'}` : notFound()); break;
  case 'remove': console.log(store.remove(need()) ? `已删除：${code}` : notFound()); break;
  default: console.log(HELP);
}
