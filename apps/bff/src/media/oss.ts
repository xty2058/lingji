import { createHash, createHmac, randomBytes } from 'node:crypto';

const algorithm = 'OSS4-HMAC-SHA256';
const payload = 'UNSIGNED-PAYLOAD';
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const path = (s: string) => s.split('/').map(encode).join('/');
const query = (params: Record<string,string>) => Object.entries(params).map(([k,v]) => [encode(k), encode(v)])
  .sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(pair => pair.join('=')).join('&');
export function canonicalRequest(method: string, bucket: string, key: string, params: Record<string,string>, headers: Record<string,string>, additional: string[] = []) {
  const lines = Object.entries(headers).map(([k,v]) => k.toLowerCase() + ':' + v.trim() + '\n').sort();
  return [method, path('/' + bucket + '/' + key), query(params), lines.join(''), [...additional].sort().join(';'), payload].join('\n');
}
const scope = (date: string, region: string) => [date.slice(0,8), region, 'oss', 'aliyun_v4_request'].join('/');
export function stringToSign(date: string, region: string, request: string) {
  return [algorithm,date,scope(date,region),createHash('sha256').update(request).digest('hex')].join('\n');
}
const hmac = (key: Buffer | string, data: string) => createHmac('sha256',key).update(data).digest();
export function signingKey(secret: string, date: string, region: string) {
  return scope(date,region).split('/').reduce((k,s) => hmac(k,s), Buffer.from('aliyun_v4' + secret) as Buffer);
}
export const sign = (key: Buffer, value: string) => hmac(key,value).toString('hex');

export function ossConfigured() {
  return ['OSS_REGION','OSS_BUCKET','OSS_ACCESS_KEY_ID','OSS_ACCESS_KEY_SECRET'].every(k => process.env[k]?.trim());
}
export class MediaUploadError extends Error {}
export function objectKey(ext: string) {
  const prefix = (process.env.OSS_PREFIX || 'lingji-tmp').replace(/\/+$/, '');
  return prefix + '/' + new Date().toISOString().slice(0,10).replaceAll('-','') + '/' + randomBytes(32).toString('base64url') + '.' + ext;
}
function requestContext(key: string) {
  if (!ossConfigured()) throw new MediaUploadError('请填写 OSS 地域、桶名和 AccessKey');
  const region = process.env.OSS_REGION!, bucket = process.env.OSS_BUCKET!;
  let url: URL;
  try {
    url = new URL(process.env.OSS_ENDPOINT || `https://${bucket}.oss-${region}.aliyuncs.com`);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error();
    url.pathname = '/' + path(key);
    if (url.pathname !== '/' + path(key)) throw Error();
  } catch { throw new MediaUploadError('OSS 地址或对象路径无效'); }
  const date = new Date().toISOString().replace(/[-:]|\.\d{3}/g,'');
  const credential = process.env.OSS_ACCESS_KEY_ID + '/' + scope(date, region);
  const signature = (request: string) => sign(signingKey(process.env.OSS_ACCESS_KEY_SECRET!,date,region),stringToSign(date,region,request));
  return {url, bucket, date, credential, signature};
}
export function presignGet(key: string, expiresSec = 3600) {
  if (!Number.isInteger(expiresSec) || expiresSec < 1 || expiresSec > 604800) throw new Error('OSS 链接有效期无效');
  const {url,bucket,date,credential,signature} = requestContext(key);
  const params = {'x-oss-signature-version':algorithm,'x-oss-credential':credential,'x-oss-date':date,'x-oss-expires':String(expiresSec),'x-oss-additional-headers':'host'};
  url.search = query(params) + '&x-oss-signature=' + signature(canonicalRequest('GET',bucket,key,params,{host:url.host},['host']));
  return url.href;
}
const reasons = new Map(Object.entries({
  AccessDenied:'子账号权限不够', NoSuchBucket:'桶名或地域写错', SignatureDoesNotMatch:'签名不匹配，请检查密钥',
  InvalidAccessKeyId:'AccessKey ID 无效', RequestTimeTooSkewed:'本机时间不准，请同步系统时间',
}));
async function send(method: 'PUT'|'DELETE', key: string, buffer?: Buffer, contentType?: string) {
  const {url,bucket,date,credential,signature} = requestContext(key);
  const headers: Record<string,string> = {'x-oss-date':date,'x-oss-content-sha256':payload};
  if (contentType) headers['content-type'] = contentType;
  headers.Authorization = algorithm + ' Credential=' + credential + ', Signature=' + signature(canonicalRequest(method,bucket,key,{},headers));
  try {
    const res = await fetch(url,{method,headers,body:buffer && new Uint8Array(buffer),redirect:'error',signal:AbortSignal.timeout(60_000)});
    if (res.ok) return;
    const xml = await res.text();
    const code = /<Code>([^<]*)<\/Code>/.exec(xml)?.[1];
    const message = /<Message>([^<]*)<\/Message>/.exec(xml)?.[1];
    throw new MediaUploadError('OSS 请求失败：' + (reasons.get(code || '') || reasons.get(message || '') || 'HTTP ' + res.status));
  } catch (err) {
    if (err instanceof MediaUploadError) throw err;
    throw new MediaUploadError('OSS 请求失败，请检查网络和地址');
  }
}
export const putObject = (key:string, buffer:Buffer, contentType:string) => send('PUT',key,buffer,contentType);
export async function deleteObject(key:string) {
  try { await send('DELETE',key); return true; }
  catch (err) { console.warn('OSS 删除失败', err instanceof MediaUploadError ? err.message : '请求异常'); return false; }
}
