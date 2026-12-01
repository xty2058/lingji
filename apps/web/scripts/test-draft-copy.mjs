import assert from 'node:assert/strict';
import test from 'node:test';
import {editLine,sourceLabel} from '../src/pages/tools/copy-source.ts';
test('正文显示对应事实编号，编辑后显示已手改',() => {
  const line = {text:'纯棉',source:[1,3],warnings:[]};
  assert.equal(sourceLabel(line),'出自 ①③');
  assert.equal(sourceLabel(editLine(line,'棉质')),'已手改');
});
