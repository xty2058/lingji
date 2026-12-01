import { useEffect, useRef, useState } from 'react';
import { brand } from '../config/brand';
import { features, type FeatureKey } from '../config/features';
import styles from './AgentInput.module.css';

export interface AgentDraft {
  text: string;
  feature: FeatureKey | null;
  images: File[];
}

interface Props {
  feature: FeatureKey | null;
  onFeatureChange: (key: FeatureKey | null) => void;
  onSubmit: (draft: AgentDraft) => void;
  /** 对话页底部用的紧凑样式 */
  compact?: boolean;
  homeSendStyle?: boolean;
  /** Agent 正在回复：发送按钮变成停止按钮 */
  busy?: boolean;
  onStop?: () => void;
  /** 提交后清空输入（对话页需要；首页提交后会跳转，不需要） */
  clearOnSubmit?: boolean;
  initialText?: string;
  placeholder?: string;
}

interface Picked {
  file: File;
  url: string;
}

export function AgentInput({ feature, onFeatureChange, onSubmit, compact, homeSendStyle, busy, onStop, clearOnSubmit, initialText = '', placeholder }: Props) {
  const [text, setText] = useState(initialText);
  const [picked, setPicked] = useState<Picked[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const pickedRef = useRef<Picked[]>([]);
  pickedRef.current = picked;

  // 卸载时释放本地预览地址
  useEffect(() => () => pickedRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  // 输入框高度随内容增长
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  // 选中功能后把光标放进输入框
  useEffect(() => {
    if (feature) textRef.current?.focus();
  }, [feature]);

  const featureInfo = features.find((f) => f.key === feature) ?? null;
  const canSend = text.trim().length > 0 || picked.length > 0;

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...list].filter((f) => f.type.startsWith('image/')).map((file) => ({ file, url: URL.createObjectURL(file) }));
    setPicked((prev) => [...prev, ...next]);
  };

  const removeAt = (index: number) => {
    setPicked((prev) => {
      URL.revokeObjectURL(prev[index].url);
      return prev.filter((_, i) => i !== index);
    });
  };

  const submit = () => {
    if (!canSend || busy) return;
    onSubmit({ text: text.trim(), feature, images: picked.map((p) => p.file) });
    if (clearOnSubmit) {
      picked.forEach((p) => URL.revokeObjectURL(p.url));
      setText('');
      setPicked([]);
      onFeatureChange(null);
    }
  };

  const first = picked[0];

  return (
    <section className={`${styles.composer} ${compact ? styles.compact : ''}`} aria-label="创作需求输入">
      <div className={styles.materialActions}>
        {first ? (
          <div className={styles.thumb}>
            <img src={first.url} alt="已添加的图片" />
            {picked.length > 1 && <span className={styles.count}>{picked.length}</span>}
            <button type="button" className={styles.remove} aria-label="移除图片" onClick={() => removeAt(0)}>×</button>
          </div>
        ) : (
          <button type="button" className={styles.addButton} aria-label="添加图片" onClick={() => fileRef.current?.click()}>
            <img className={styles.addIcon} src="/brand/add-icon.svg" alt="" />
          </button>
        )}
        <input
          ref={fileRef}
          className={styles.hidden}
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
        />
      </div>

      <div className={styles.editorArea}>
        {featureInfo && (
          <span className={styles.featureTag}>
            {featureInfo.title}
            <button type="button" aria-label={`移除${featureInfo.title}`} onClick={() => onFeatureChange(null)}>×</button>
          </span>
        )}
        <textarea
          ref={textRef}
          className={styles.textarea}
          rows={1}
          value={text}
          placeholder={placeholder ?? brand.composerPlaceholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
        />
      </div>

      <div className={styles.actionGroup}>
        {busy ? (
          <button type="button" className={styles.stop} aria-label="停止生成" onClick={onStop}>
            <span className={styles.stopIcon} />
          </button>
        ) : (
          <button type="button" className={homeSendStyle ? styles.homeSubmit : styles.send} disabled={!canSend} aria-label="发送" onClick={submit}>
            <img className={styles.submitIcon} src="/brand/send-icon.svg" alt="" />
          </button>
        )}
      </div>
    </section>
  );
}
