import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, errorText } from './api.ts';
import mark from './assets/logo-mark.webp';

// ---------- Alamat halaman: #/bagian/id?kunci=nilai ----------
export function useRoute(): { path: string[]; query: URLSearchParams } {
  const read = () => location.hash.replace(/^#\/?/, '');
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const on = () => { setHash(read()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const [path = '', query = ''] = hash.split('?');
  return { path: path.split('/').filter(Boolean), query: new URLSearchParams(query) };
}
export const go = (path: string) => { location.hash = `/${path}`; };

// ---------- Pemberitahuan singkat ----------
const ToastContext = createContext<(text: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastContext);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; bad?: boolean; n: number }>();
  const show = useCallback((text: string, bad?: boolean) => setToast((t) => ({ text, bad, n: (t?.n ?? 0) + 1 })), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(undefined), toast.bad ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);
  return <ToastContext value={show}>{children}
    <div className="toasts" role="status">{toast && <button key={toast.n} className={toast.bad ? 'toast bad' : 'toast'} onClick={() => setToast(undefined)}>{toast.text}</button>}</div>
  </ToastContext>;
}
/** Jalankan tindakan tanpa formulir: tombol terkunci selama berjalan, kegagalan muncul sebagai pemberitahuan. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); if (done) toast(done); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { busy, run };
}

// ---------- Unsur dasar ----------
export function Page({ title, sub, actions, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <><header className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{actions && <div className="actions">{actions}</div>}</header>{children}</>;
}
export function Section({ title, actions, children, count }: { title: ReactNode; actions?: ReactNode; children: ReactNode; count?: number }) {
  return <section className="section"><div className="section-head"><h2>{title}{count !== undefined && <span className="count">{count}</span>}</h2>{actions && <div className="actions">{actions}</div>}</div>{children}</section>;
}
export const Badge = ({ tone, children }: { tone: string; children: ReactNode }) => <span className={`badge ${tone}`}>{children}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Note = ({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad'; children: ReactNode }) => <div className={`note ${tone}`}>{children}</div>;

export function Loaded<T>({ state, children }: { state: { data?: T; error?: ApiError; reload: () => void }; children: (data: T) => ReactNode }) {
  if (state.data !== undefined) return <>{state.error && <Note tone="warn">Data di bawah mungkin sudah lama. {state.error.message}</Note>}{children(state.data)}</>;
  if (state.error) return <Note tone="bad">{state.error.message} <button className="link" onClick={state.reload}>Coba lagi</button></Note>;
  return <p className="loading">Memuat…</p>;
}

export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return <label className={wide ? 'field wide' : 'field'}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Check({ label, hint, ...rest }: { label: ReactNode; hint?: string; name?: string; checked?: boolean; defaultChecked?: boolean; onChange?: (e: { target: { checked: boolean } }) => void }) {
  return <label className="check"><input type="checkbox" {...rest} /><span>{label}{hint && <small>{hint}</small>}</span></label>;
}
/** Pilihan yang harus dijawab; tidak ada yang terpilih lebih dulu supaya staf benar-benar menjawab. */
export function Choice({ label, name, options }: { label: string; name: string; options: [string, string][] }) {
  return <fieldset className="field wide"><legend>{label}</legend>{options.map(([v, t]) => <label key={v} className="check"><input type="radio" name={name} value={v} required /><span>{t}</span></label>)}</fieldset>;
}
export function Select({ options, ...rest }: { options: Record<string, string> | [string, string][] } & React.ComponentProps<'select'>) {
  return <select {...rest}>{(Array.isArray(options) ? options : Object.entries(options)).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
}
/** Isian uang dengan pemisah ribuan. Nilai yang dikirim ke formulir berupa satuan terkecil. */
export function MoneyInput({ name, decimals, defaultValue, required, id }: { name: string; decimals: number; defaultValue?: number | null; required?: boolean; id?: string }) {
  const show = (v: number | null) => (v === null ? '' : (v / 10 ** decimals).toLocaleString('id-ID', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  const [value, setValue] = useState<number | null>(defaultValue ?? null);
  const [text, setText] = useState(() => show(defaultValue ?? null));
  return <><input id={id} inputMode="decimal" autoComplete="off" required={required} value={text}
    onChange={(e) => {
      const raw = e.target.value.replace(decimals ? /[^\d,]/g : /\D/g, '');
      const n = raw === '' ? null : Math.round(Number(raw.replace(',', '.')) * 10 ** decimals);
      if (n !== null && !Number.isSafeInteger(n)) return;
      setValue(n);
      setText(decimals ? raw : show(n));
    }} onBlur={() => setText(show(value))} />
    <input type="hidden" name={name} value={value ?? ''} /></>;
}

/** Pembaca isian formulir. Teks kosong menjadi undefined. */
export class Values {
  #data: FormData;
  constructor(form: HTMLFormElement) { this.#data = new FormData(form); }
  text(name: string): string | undefined { return String(this.#data.get(name) ?? '').trim() || undefined; }
  /** Apa adanya, untuk password: spasi di ujung ikut dikirim. */
  raw(name: string): string { return String(this.#data.get(name) ?? ''); }
  /** Untuk mengubah data lama: isian yang dikosongkan menghapus nilainya. */
  nullable(name: string): string | null { return this.text(name) ?? null; }
  number(name: string): number | undefined { const t = this.text(name); return t === undefined ? undefined : Number(t); }
  checked(name: string): boolean { return this.#data.get(name) !== null; }
  all(name: string): string[] { return this.#data.getAll(name).map(String); }
}
export function Form({ onSubmit, submit, children, extra, danger, disabled }: {
  onSubmit: (v: Values) => Promise<unknown>; submit: string; children?: ReactNode; extra?: ReactNode; danger?: boolean; disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return <form onSubmit={async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await onSubmit(new Values(e.currentTarget)); } catch (err) { if (alive.current) setError(errorText(err)); } finally { if (alive.current) setBusy(false); }
  }}>
    <div className="fields">{children}</div>
    {error && <Note tone="bad">{error}</Note>}
    <div className="form-foot">{extra}<button className={danger ? 'btn danger' : 'btn primary'} disabled={busy || disabled}>{busy ? 'Menyimpan…' : submit}</button></div>
  </form>;
}
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={label} onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <div className="dialog-head"><h2 id={label}>{title}</h2><button type="button" className="icon-btn" aria-label="Tutup" onClick={onClose}>×</button></div>
    <div className="dialog-body">{children}</div>
  </dialog>;
}
/** Kotak tautan yang bisa disalin, misalnya undangan yang hanya tampil sekali. */
export function CopyBox({ text }: { text: string }) {
  const toast = useToast();
  return <div className="copy"><input readOnly aria-label="Tautan" value={text} onFocus={(e) => e.target.select()} />
    <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(text).then(() => toast('Tersalin'), () => toast('Tidak bisa menyalin otomatis; salin tautannya secara manual', true))}>Salin</button></div>;
}
export const Logo = ({ name }: { name: string }) => <span className="logo"><img src={mark} alt="" width={54} height={41} />{name}</span>;

// ---------- Kerangka ----------
export interface NavItem { path: string; label: string; icon?: ReactNode }
export function Shell({ name, nav, current, top, foot, children }: { name: string; nav: NavItem[]; current: string; top?: ReactNode; foot?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [current]);
  return <div className="shell">
    <aside className={open ? 'side open' : 'side'}>
      <div className="side-top"><Logo name={name} /><button className="menu-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Tutup' : 'Menu'}</button></div>
      <div className="side-body">{top}
        <nav>{nav.map((n) => <a key={n.path} href={`#/${n.path}`} aria-current={n.path === current ? 'page' : undefined} onClick={() => setOpen(false)}>{n.icon}{n.label}</a>)}</nav>
        <div className="side-foot">{foot}</div>
      </div>
    </aside>
    <main>{children}</main>
  </div>;
}
