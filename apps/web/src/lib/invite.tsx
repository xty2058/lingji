// 邀请码：全局状态 + 输入弹窗。
// 页面里需要权限的动作先调用 requireInvite()：已验证直接放行，未验证则弹窗，返回用户是否通过。
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { readJson, apiFetch, UNAUTHORIZED_EVENT } from './api';
import styles from './invite.module.css';

interface InviteContextValue {
  /** null 表示还在查询 */
  authorized: boolean | null;
  requireInvite: () => Promise<boolean>;
}

const InviteContext = createContext<InviteContextValue | null>(null);

export function useInvite() {
  const value = useContext(InviteContext);
  if (!value) throw new Error('useInvite 必须在 InviteProvider 内使用');
  return value;
}

export function InviteProvider({ children }: { children: ReactNode }) {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const authorizedRef = useRef<boolean | null>(null);
  authorizedRef.current = authorized;
  const waiters = useRef<((ok: boolean) => void)[]>([]);
  const sessionCheck = useRef<Promise<boolean> | null>(null);

  const checkSession = useCallback(() => {
    sessionCheck.current ??= apiFetch('/bff/session')
      .then((r) => (r.ok ? readJson(r) : { authorized: false }))
      .then((d) => { setAuthorized(!!d.authorized); return !!d.authorized; })
      .catch(() => { setAuthorized(false); return false; });
    return sessionCheck.current;
  }, []);

  useEffect(() => { void checkSession(); }, [checkSession]);

  // 邀请码被停用等情况：任意接口返回 401 时，回到未验证状态
  useEffect(() => {
    const onUnauthorized = () => setAuthorized(false);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const settle = (ok: boolean) => {
    setOpen(false);
    for (const resolve of waiters.current.splice(0)) resolve(ok);
  };

  const requireInvite = useCallback(async () => {
    if (authorizedRef.current === true) return true;
    if (authorizedRef.current === null && (await checkSession())) return true;
    return new Promise<boolean>((resolve) => { waiters.current.push(resolve); setOpen(true); });
  }, [checkSession]);

  return (
    <InviteContext.Provider value={{ authorized, requireInvite }}>
      {children}
      {open && <InviteDialog onSuccess={() => { setAuthorized(true); settle(true); }} onCancel={() => settle(false)} />}
    </InviteContext.Provider>
  );
}

function InviteDialog({ onSuccess, onCancel }: { onSuccess: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim() || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/bff/invite/redeem', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      if (res.ok) return onSuccess();
      const body = await readJson(res).catch(() => ({error: '服务暂时不可用，请稍后重试'}));
      setError(body?.error ?? '验证失败，请稍后重试');
    } catch {
      setError('网络异常，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.mask} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="invite-title" onSubmit={submit}>
        <button type="button" className={styles.close} aria-label="关闭" onClick={onCancel}>×</button>
        <h2 id="invite-title" className={styles.title}>输入邀请码</h2>
        <p className={styles.desc}>目前仅对受邀用户开放，输入邀请码后即可开始创作。</p>
        <input
          ref={inputRef}
          className={`${styles.input} ${error ? styles.inputError : ''}`}
          value={code}
          maxLength={100}
          placeholder="请输入邀请码"
          aria-label="邀请码"
          aria-invalid={!!error}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => { setCode(e.target.value); setError(''); }}
        />
        <p className={styles.error} role="alert">{error}</p>
        <button type="submit" className={styles.submit} disabled={!code.trim() || submitting}>{submitting ? '验证中…' : '开始使用'}</button>
      </form>
    </div>
  );
}
