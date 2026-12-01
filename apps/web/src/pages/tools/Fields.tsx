import { useState } from 'react';
import s from './Tools.module.css';
export const ratios = ['1:1', '3:4', '4:3', '9:16', '16:9'];
export function fraction(value: string) {
  const [w, h] = value.split(':').map(Number);
  return w / h;
}
export function Choices({
  items,
  value,
  change,
}: {
  items: string[];
  value: string;
  change: (v: string) => void;
}) {
  return (
    <div className={s.row}>
      {items.map((item) => (
        <button type="button" key={item} aria-pressed={item === value} onClick={() => change(item)}>
          {item}
        </button>
      ))}
    </div>
  );
}
export function Entries({
  list,
  set,
  max,
  presets = [],
  name,
}: {
  list: string[];
  set: (v: string[]) => void;
  max: number;
  presets?: string[];
  name: string;
}) {
  const [draft, setDraft] = useState('');
  function add(value: string) {
    if (value.trim() && list.length < max) {
      set([...list, value.trim()]);
      setDraft('');
    }
  }
  return (
    <div className={s.fields}>
      <strong>
        {name}（最多 {max} 条）
      </strong>
      {presets.length > 0 && (
        <div className={s.row}>
          {presets.map((p) => (
            <button
              key={p}
              aria-pressed={list.includes(p)}
              disabled={!list.includes(p) && list.length >= max}
              onClick={() => (list.includes(p) ? set(list.filter((x) => x !== p)) : add(p))}
            >
              {p}
            </button>
          ))}
        </div>
      )}
      {list.map((v, i) => (
        <div key={i} className={s.entry}>
          <input
            aria-label={name + (i + 1)}
            value={v}
            onChange={(e) => set(list.map((x, j) => (j === i ? e.target.value : x)))}
          />
          <button onClick={() => set(list.filter((_, j) => i !== j))} aria-label={'删除' + name + (i + 1)}>
            删除
          </button>
        </div>
      ))}
      {list.length < max && (
        <div className={s.entry}>
          <input
            aria-label={'自定义' + name}
            placeholder={'自定义' + name}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) add(draft);
            }}
          />
          <button disabled={!draft.trim()} onClick={() => add(draft)}>
            添加
          </button>
        </div>
      )}
    </div>
  );
}
export function Upload({
  value,
  name,
  onFile, onFiles, disabled,
}: {
  value?: string;
  name: string;
  disabled?: boolean;
  onFiles?: (files: File[]) => void;
  onFile: (file: File) => void;
}) {
  return (
    <label
      className={s.upload}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (disabled) return;
        if (onFiles && e.dataTransfer.files.length > 1) { onFiles(Array.from(e.dataTransfer.files)); return; }
        const f = e.dataTransfer.files[0];
        if (f) onFile(f);
      }}
    >
      {value ? <img src={value} alt={name} /> : <span aria-hidden="true">＋</span>}
      <strong>{name}</strong>
      <small>{value ? '点击或拖入以替换' : '点击或拖入图片'}</small>
      <input
        aria-label={name}
        type="file"
        disabled={disabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = '';
        }}
      />
    </label>
  );
}
export function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}
