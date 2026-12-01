import { VersionRegistry } from './registry.ts';
import { adoptionWindow, weeklyAdoption } from './weekly.ts';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--week')) throw new Error('用法：npm run metrics -- [--week YYYY-MM-DD]');
const store = new VersionRegistry(process.env.BFF_DATA_DIR ?? fileURLToPath(new URL('../../data/', import.meta.url)));
const result = weeklyAdoption(store.versions(), store.events(), { now: new Date(), windowHours: adoptionWindow(), weekOf: args[1] });
console.log(result.week, '当周有效采纳', result.adopted, '条 · 待定', result.pending, '条 · 被推倒重做', result.redone, '条');
console.table(result.byKind);
