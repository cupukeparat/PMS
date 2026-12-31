import { useEffect, useState, type ReactNode } from 'react';
import { api, getToken, setToken } from './api.ts';
import logo from './assets/logo.webp';
import { Field, Form, Page, Section, useToast } from './ui.tsx';

export interface Me {
  isPlatformAdmin: boolean;
  user: { id: string; name: string; email: string };
  organizations: { id: string; name: string; isOwner: boolean; suspended: boolean }[];
  properties: { id: string; name: string; city: string | null; organizationId: string; role: string }[];
}
export function useToken(): string | null {
  const [token, set] = useState(getToken);
  useEffect(() => {
    const on = () => set(getToken());
    window.addEventListener('session', on);
    window.addEventListener('storage', on); // masuk atau keluar di tab lain
    return () => { window.removeEventListener('session', on); window.removeEventListener('storage', on); };
  }, []);
  return token;
}
export async function logout(): Promise<void> {
  await api('POST', '/auth/logout').catch(() => {});
  setToken(null);
  location.hash = '';
}

/** Halaman di luar login: ilustrasi malam di satu sisi, formulir di sisi lain. */
export function Gate({ title, intro, children }: { title: string; intro: ReactNode; children?: ReactNode }) {
  const lit = new Set([1, 4, 6, 11, 12, 15, 21, 22, 26, 29, 33]);
  return <div className="gate">
    <div className="gate-art" aria-hidden="true">
      <svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMax slice">
        <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0e1830" /><stop offset="1" stopColor="#35548a" /></linearGradient></defs>
        <rect width="600" height="800" fill="url(#sky)" />
        <path d="M455 235A92 92 0 0 1 368 85a97 97 0 1 0 128 128 92 92 0 0 1-41 22z" fill="#f7c948" />
        {[[70, 90], [160, 190], [250, 70], [90, 300], [540, 330], [300, 260], [560, 60], [200, 360]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="2.5" fill="#dfe8fa" />)}
        <path d="M0 610q90-60 190-30t210-20 200 10v230H0z" fill="#22386a" />
        <rect x="170" y="390" width="250" height="410" fill="#14213d" /><rect x="365" y="390" width="55" height="410" fill="#0e1830" />
        <rect x="155" y="376" width="280" height="16" fill="#1d2f57" />
        {Array.from({ length: 35 }, (_, i) => <rect key={i} x={188 + (i % 5) * 34} y={416 + Math.floor(i / 5) * 44} width="20" height="27" rx="2" fill={lit.has(i) ? '#f7c948' : '#2b4274'} />)}
        <path d="M242 800v-62a24 24 0 0 1 48 0v62z" fill="#f7c948" />
        <path d="M0 740q120-40 240-8M600 800H0v-45q150-30 300-8t300-22z" fill="#0b1326" />
      </svg>
    </div>
    <div className="gate-form"><img className="gate-logo" src={logo} alt="bobo" /><h1>{title}</h1><p>{intro}</p>{children}</div>
  </div>;
}
export function Login({ name, intro, extra }: { name: string; intro: string; extra?: ReactNode }) {
  return <Gate title={`Masuk ke ${name}`} intro={intro}>
    <Form submit="Masuk" onSubmit={async (v) => setToken((await api('POST', '/auth/login', { email: v.text('email'), password: v.raw('password') })).token)}>
      <Field label="Email" wide><input name="email" type="email" autoComplete="username" required autoFocus /></Field>
      <Field label="Password" wide><input name="password" type="password" autoComplete="current-password" required /></Field>
    </Form>{extra}
  </Gate>;
}
export function Account({ me }: { me: Me }) {
  const toast = useToast();
  const [n, setN] = useState(0);
  return <Page title="Akun saya" sub={`${me.user.name}, ${me.user.email}`} actions={<button className="btn" onClick={() => void logout()}>Keluar</button>}>
    <Section title="Ganti password">
      <Form key={n} submit="Ganti password" onSubmit={async (v) => {
        await api('POST', '/auth/change-password', { currentPassword: v.raw('current'), newPassword: v.raw('next') });
        toast('Password sudah diganti. Perangkat lain dikeluarkan');
        setN(n + 1);
      }}>
        <Field label="Password saat ini"><input name="current" type="password" autoComplete="current-password" required /></Field>
        <Field label="Password baru" hint="Minimal 10 karakter"><input name="next" type="password" autoComplete="new-password" minLength={10} maxLength={200} required /></Field>
      </Form>
    </Section>
  </Page>;
}
