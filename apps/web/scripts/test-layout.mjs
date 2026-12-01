import assert from 'node:assert/strict';
import { layoutTags, fitText } from '../src/lib/compose/layout.ts';
const measure = (text, size) => Array.from(text).length * size;
assert.deepEqual(fitText('轻薄透气', 20, 10, measure).lines, ['轻薄', '透气']);
assert.deepEqual(fitText('ABC 123', 32, 10, measure).lines, ['ABC', '123']);
assert.equal(fitText('夏日透气新品', 24, 10, measure).size, 8);
const long = fitText('longword123456', 30, 10, measure);
assert.equal(long.size, 7);
assert.ok(long.lines.at(-1).endsWith('…'));
assert.ok(long.lines.every(line => measure(line, long.size) <= 30));

const points = ['轻薄透气面料','四季可穿','长时间保持干爽','八个字符全部保留'];
for (const side of [true,false]) for (const [w,h] of [[720,720],[300,750],[750,300]]) {
  const tags = layoutTags(points,w,h,side,measure);
  assert.ok(tags.height <= h*(side ? .45 : .18));
  assert.ok(side ? tags.width <= w*.34 : tags.rows.length <= 2);
  assert.deepEqual(tags.rows.flat().map(tag=>tag.text),points);
}
const {estimateCredits} = await import('../src/pages/tools/prices.ts');
for (const [resolution,prices] of [['1k',[60,120,200]],['2k',[72,140,220]]])
  for(const [i,length] of ['short','medium','long'].entries())
    for(const count of [1,2,3]) assert.equal(estimateCredits('detail-draft',resolution,length,count),prices[i]+count*.8);
assert.equal(estimateCredits('upscale','4k','',1),24.8);
assert.equal(estimateCredits('upscale','2k','',1),16.8);
