import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAttemptLimiter, createInviteStore } from './invite.ts';

const fresh = () => createInviteStore(mkdtempSync(join(tmpdir(), 'lj-invite-')));

test('邀请码：兑换、大小写与空格、无效码', () => {
  const s = fresh();
  s.add('Spring2026', { note: '内测' });
  assert.equal(s.isAuthorized('v1'), false);
  assert.equal(s.redeem('v1', 'wrong'), 'invalid');
  assert.equal(s.redeem('v1', '  spring2026 '), 'ok');
  assert.equal(s.isAuthorized('v1'), true);
  assert.equal(s.isAuthorized('v2'), false);
});

test('邀请码：人数上限按访客计，同一访客重复兑换不重复计数', () => {
  const s = fresh();
  s.add('two', { maxUses: 2 });
  assert.equal(s.redeem('a', 'two'), 'ok');
  assert.equal(s.redeem('a', 'two'), 'ok');
  assert.equal(s.redeem('b', 'two'), 'ok');
  assert.equal(s.redeem('c', 'two'), 'full');
  assert.equal(s.list()[0].uses, 2);
});

test('邀请码：停用后已进入的访客失去权限，启用后恢复；删除后失效', () => {
  const s = fresh();
  s.add('code');
  s.redeem('a', 'code');
  s.update('CODE', { disabled: true });
  assert.equal(s.isAuthorized('a'), false);
  assert.equal(s.redeem('b', 'code'), 'invalid');
  s.update('code', { disabled: false });
  assert.equal(s.isAuthorized('a'), true);
  s.remove('code');
  assert.equal(s.isAuthorized('a'), false);
});

test('邀请码：另一个进程改了文件，服务端能读到（管理命令不需要重启服务）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lj-invite-'));
  const server = createInviteStore(dir), cli = createInviteStore(dir);
  assert.equal(server.redeem('a', 'late'), 'invalid');
  cli.add('late');
  assert.equal(server.redeem('a', 'late'), 'ok');
});

test('限流：窗口内失败达到上限后拒绝，过了窗口恢复', () => {
  const l = createAttemptLimiter(3, 1000);
  for (let i = 0; i < 3; i++) { assert.equal(l.blocked(['ip'], i), false); l.fail(['ip'], i); }
  assert.equal(l.blocked(['ip'], 10), true);
  assert.equal(l.blocked(['other'], 10), false);
  assert.equal(l.blocked(['ip'], 2000), false);
});
