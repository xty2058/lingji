/** 投放数据统一格式：卡片、列表、详情均保留金额两位，不使用紧凑取整。
 * 比率接收后端按原始合计计算的值；分母为零由后端返回 null。
 */
type Value = number | null | undefined;
const missing = (value: Value) => value == null || !Number.isFinite(value);
const decimal = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatMoney = (value: Value) => missing(value) ? '—' : `¥${decimal.format(value!)}`;
export const formatCount = (value: Value) => missing(value) ? '—' : integer.format(value!);
export const formatCtr = (value: Value) => missing(value) ? '—' : percentage.format(value!);
export const formatRoi = (value: Value) => missing(value) ? '—' : decimal.format(value!);
