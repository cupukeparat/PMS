import { useCallback, useEffect, useRef, useState } from 'react';

const TOKEN = 'token';
export const getToken = () => localStorage.getItem(TOKEN);
export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN, token); else localStorage.removeItem(TOKEN);
  window.dispatchEvent(new Event('session'));
}

export class ApiError extends Error {
  status: number; code: string; details?: any;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status; this.code = code; this.details = details;
  }
}
type Options = { query?: Record<string, string | number | undefined>; idempotencyKey?: string };

export async function api<T = any>(method: string, path: string, body?: unknown, opts: Options = {}): Promise<T> {
  const query = new URLSearchParams(Object.entries(opts.query ?? {}).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`/v1${path}${query.size ? `?${query}` : ''}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(opts.idempotencyKey && { 'idempotency-key': opts.idempotencyKey }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'Tidak bisa terhubung ke server. Periksa internet, lalu coba lagi');
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  const e = data?.error;
  // Hanya token yang ditolak yang mengeluarkan pengguna; password salah juga berstatus 401.
  if (e?.code === 'unauthenticated' && token && token === getToken()) setToken(null);
  const fields = e?.code === 'validation_error' ? (e.details ?? []).map((d: any) => String(d.path).split('/').pop()).filter(Boolean).join(', ') : '';
  throw new ApiError(res.status, e?.code ?? 'server_error', (e?.message ?? 'Server sedang bermasalah, coba lagi sebentar') + (fields && ` (${fields})`), e?.details);
}
export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Terjadi kesalahan yang tidak terduga');

/** Ambil data; dimuat ulang saat alamat berubah, saat `reload` dipanggil, saat tab dibuka lagi, dan tiap `every` detik bila diisi. */
export function useApi<T = any>(path: string | null, query?: Options['query'], every?: number) {
  const key = path && JSON.stringify([path, query]);
  const [state, setState] = useState<{ key?: string | null; data?: T; error?: ApiError }>({});
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!key) return;
    const turn = ++latest.current;
    const [p, q] = JSON.parse(key);
    try {
      const data = await api<T>('GET', p, undefined, { query: q });
      if (turn === latest.current) setState({ key, data });
    } catch (e) {
      if (turn === latest.current) setState((s) => ({ key, data: s.key === key ? s.data : undefined, error: e as ApiError }));
    }
  }, [key]);
  useEffect(() => {
    void reload();
    const onShow = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', onShow);
    const timer = every ? setInterval(onShow, every * 1000) : undefined;
    return () => { latest.current++; clearInterval(timer); document.removeEventListener('visibilitychange', onShow); };
  }, [reload, every]);
  const fresh = state.key === key;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, loading: !fresh, reload };
}
