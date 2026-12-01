import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney, formatCount, formatCtr, formatRoi } from '../../../web/src/lib/deliveryFormat.ts';

test('投放格式：金额千分位固定两位，卡片与明细统一', () => {
  assert.equal(formatMoney(1092.5), '¥1,092.50');
  assert.equal(formatMoney(2185), '¥2,185.00');
  assert.equal(formatMoney(0), '¥0.00');
  assert.equal(formatMoney(1234.567), '¥1,234.57');
  assert.equal(formatCount(1234567), '1,234,567');
  assert.equal(formatCount(0), '0');
  assert.equal(formatCtr(0.03), '3.00%');
  assert.equal(formatCtr(0), '0.00%');
  assert.equal(formatRoi(1.2), '1.20');
  assert.equal(formatRoi(3), '3.00');
  assert.equal(formatRoi(0), '0.00');
});
test('缺失或无效数值统一为横线，不添加货币或百分号', () => {
  for (const format of [formatMoney, formatCount, formatCtr, formatRoi]) {
    for (const value of [null, undefined, NaN, Infinity, -Infinity]) assert.equal(format(value), '—');
  }
});
