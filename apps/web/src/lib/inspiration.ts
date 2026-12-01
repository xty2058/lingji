import { useEffect, useState } from 'react';
import { apiFetch, readJson } from './api';

export interface Structure { shots: { index: number; role: string; description: string }[]; style: string; ratio: string; mock: boolean }
export async function getJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch(url, options);
  const data = await readJson(response);
  if (!response.ok) throw new Error(data.error || '请求失败，请稍后再试');
  return data;
}
export function useStructure(id: string, enabled: boolean) {
  const [result, setResult] = useState<{id:string; data?:Structure; error?:string}>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    getJson<Structure>(`/bff/inspirations/${id}/template`).then(data => {
      if (active) setResult({id,data});
    }).catch(e => { if (active) setResult({id,error:e.message}); });
    return () => { active = false; };
  }, [id,enabled]);
  return result?.id === id ? result : undefined;
}
