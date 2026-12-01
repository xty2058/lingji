import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {parseCheck, sliceDraft} from './draft-check.ts';
import {draftPrompt} from './prompts.ts';

test('按比例缩到 1024 宽，保留尾屏并限制八屏', async () => {
  for (const h of [500,768,769,6913]) {
    const input = await sharp({create:{width:512,height:h,channels:3,background:'white'}}).png().toBuffer();
    const {images,totalScreens} = await sliceDraft(input);
    assert.equal(totalScreens,Math.ceil(h*2/1536));
    assert.equal(images.length,Math.min(8,totalScreens));
    for (const [i,image] of images.entries()) {
      const meta = await sharp(image).metadata();
      assert.deepEqual([meta.width,meta.height],[1024,Math.min(1536,h*2-i*1536)]);
    }
  }
});
test('核对容忍围栏和无效条目，拒绝无效的整体结果', () => {
  const item = {screen:1,content:'XXXL',reason:'原文止于 XXL',kind:'spec'};
  const items = [null, item, {...item, screen:2}, {...item, kind:'x'}, {...item, content:'长'.repeat(61)}];
  assert.deepEqual(parseCheck('```json\n'+JSON.stringify({items,summary:'有疑点'})+'\n```',1,1),
    {items:[item],summary:'有疑点',screensChecked:1,totalScreens:1});
  assert.throws(()=>parseCheck({},1,1));
  assert.match(draftPrompt({}),/事实里没有的数字一律不要出现/);
});
