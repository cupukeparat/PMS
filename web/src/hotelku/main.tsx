import { StrictMode, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, setToken, useApi } from '../api.ts';
import { roleText } from '../format.ts';
import { Account, Gate, Login, logout, useToken, type Me } from '../session.tsx';
import { Field, Form, go, Loaded, Note, Page, Select, Shell, ToastProvider, useRoute } from '../ui.tsx';
import { CalendarPage } from './calendar.tsx';
import { Hotel, makeHotel, type HotelData } from './hotel.ts';
import { FinancePage } from './finance.tsx';
import { GatePage } from './gate.tsx';
import { HousekeepingPage } from './housekeeping.tsx';
import { Icon, type IconName } from './icons.tsx';
import { NewReservation } from './new-reservation.tsx';
import { PhotosPage } from './photos.tsx';
import { RatesPage } from './rates.tsx';
import { InvoicePage, ReservationPage } from './reservation.tsx';
import { Reservations } from './reservations.tsx';
import { RoomsPage } from './rooms.tsx';
import { HotelFields, hotelValues, SettingsPage } from './settings.tsx';
import { TodayPage } from './today.tsx';
import '../style.css';
import './theme.css';
import { useTheme } from './theme.ts';

function Invitation({ token }: { token: string }) {
  return <Gate title="Terima undangan" intro="Buat akun untuk mulai memakai Hotelku. Kalau email Anda sudah punya akun, isi password akun itu.">
    <Form submit="Lanjutkan" onSubmit={async (v) => {
      const s = await api('POST', '/auth/accept-invitation', { token, name: v.text('name'), password: v.raw('password') });
      history.replaceState(null, '', '#/'); // tautan sekali pakai tidak perlu tersisa di riwayat
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      setToken(s.token);
    }}>
      <Field label="Nama Anda" wide><input name="name" autoComplete="name" maxLength={200} required autoFocus /></Field>
      <Field label="Password" hint="Minimal 10 karakter" wide><input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={200} required /></Field>
    </Form></Gate>;
}
function ResetPassword({ token }: { token: string }) {
  return <Gate title="Buat password baru" intro="Setelah disimpan, semua perangkat yang masih masuk dengan password lama dikeluarkan.">
    <Form submit="Simpan dan masuk" onSubmit={async (v) => {
      const s = await api('POST', '/auth/reset-password', { token, password: v.raw('password') });
      history.replaceState(null, '', '#/');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      setToken(s.token);
    }}><Field label="Password baru" hint="Minimal 10 karakter" wide><input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={200} required autoFocus /></Field></Form></Gate>;
}
function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const back = <a href="#/">Kembali ke halaman masuk</a>;
  if (sent) return <Gate title="Periksa WhatsApp Anda" intro="Bila email itu terdaftar dan nomor WhatsApp-nya sudah diisi, tautan untuk membuat password baru segera sampai. Tautan berlaku 1 jam."><Note>Tidak ada pesan setelah beberapa menit? Minta tautan reset ke Admin atau Owner hotel Anda.</Note><p>{back}</p></Gate>;
  return <Gate title="Lupa password" intro="Tulis email akun Anda. Tautan untuk membuat password baru dikirim ke nomor WhatsApp yang terdaftar di hotel.">
    <Form submit="Kirim ke WhatsApp" onSubmit={async (v) => { await api('POST', '/auth/forgot-password', { email: v.text('email') }); setSent(true); }}>
      <Field label="Email" wide><input name="email" type="email" autoComplete="username" required autoFocus /></Field></Form><p>{back}</p></Gate>;
}
function ThemeButton() {
  const { theme, toggle } = useTheme();
  return <button className="theme-btn" onClick={toggle}><Icon name={theme === 'dark' ? 'sun' : 'moon'} />{theme === 'dark' ? 'Mode terang' : 'Mode gelap'}</button>;
}
const icons: Record<string, IconName> = { 'hari-ini': 'today', kalender: 'calendar', reservasi: 'booking', harga: 'price', keuangan: 'finance', housekeeping: 'clean', 'tamu-hari-ini': 'arrive', kamar: 'room', 'foto-fasilitas': 'photo', pengaturan: 'settings', akun: 'user', 'hotel-baru': 'add' };
function NewHotel({ me, done }: { me: Me; done: (id: string) => void }) {
  const orgs = me.organizations.filter((o) => o.isOwner && !o.suspended);
  return <Form submit="Buat hotel" onSubmit={async (v) => done((await api('POST', '/properties', { ...hotelValues(v), organizationId: v.text('org') ?? orgs[0]!.id, currency: v.text('currency') })).id)}>
    {orgs.length > 1 && <Field label="Perusahaan" wide><Select name="org" options={orgs.map((o) => [o.id, o.name])} /></Field>}
    <HotelFields /><Field label="Mata uang" hint="Tidak bisa diubah nanti"><Select name="currency" options={{ IDR: 'Rupiah (IDR)', USD: 'Dolar AS (USD)', SGD: 'Dolar Singapura (SGD)', MYR: 'Ringgit (MYR)', EUR: 'Euro (EUR)', AUD: 'Dolar Australia (AUD)', THB: 'Baht (THB)', JPY: 'Yen (JPY)' }} /></Field></Form>;
}

function Workspace({ me, reloadMe }: { me: Me; reloadMe: () => Promise<void> }) {
  const { path, query } = useRoute();
  const [chosen, setChosen] = useState(() => localStorage.getItem('hotel'));
  const property = me.properties.find((p) => p.id === chosen) ?? me.properties[0];
  const state = useApi<HotelData>(property ? `/properties/${property.id}` : null);
  const choose = (id: string) => { localStorage.setItem('hotel', id); setChosen(id); go(''); };
  const created = async (id: string) => { await reloadMe(); choose(id); };
  const isOwner = me.organizations.some((o) => o.isOwner && !o.suspended);
  const out = <button className="btn" onClick={() => void logout()}>Keluar</button>;
  if (!property) {
    if (isOwner) return <main className="solo"><Page title="Buat hotel pertama Anda" sub="Data ini muncul di invoice dan bisa diubah nanti." actions={out}><NewHotel me={me} done={created} /></Page></main>;
    const suspended = me.organizations.some((o) => o.suspended);
    return <Gate title={suspended ? 'Akses dinonaktifkan' : 'Belum ada hotel'} intro={suspended ? 'Akses perusahaan ini sedang dinonaktifkan. Hubungi BoboHost.' : 'Akun Anda belum terhubung ke hotel mana pun. Minta undangan dari Owner atau Admin hotel.'}>{out}</Gate>;
  }
  const picker = me.properties.length > 1 ? <Select className="hotel-pick" aria-label="Pilih hotel" value={property.id} onChange={(e) => choose(e.target.value)} options={me.properties.map((p) => [p.id, p.name])} /> : <b className="hotel-name">{property.name}</b>;
  const foot = <><ThemeButton /><span>{me.user.name}<small>{roleText[property.role]}</small></span><button onClick={() => void logout()}>Keluar</button></>;
  const frame = (nav: { path: string; label: string }[], current: string, body: ReactNode) => <Shell name="Hotelku" nav={nav.map((n) => ({ path: n.path, label: n.label, icon: icons[n.path] && <Icon name={icons[n.path]!} /> }))} current={current} top={picker} foot={foot}>{body}</Shell>;
  if (state.error && !state.data) return frame([], '', <Note tone="bad">{state.error.message}</Note>);
  if (!state.data) return frame([], '', <p className="loading">Memuat…</p>);

  const ctx = makeHotel(state.data, () => { void state.reload(); void reloadMe(); });
  const desk = ctx.can('reservations:read'), manage = ctx.can('property:write');
  const pages: { path: string; label: string; show: boolean; view: () => ReactNode }[] = [
    { path: 'hari-ini', label: 'Hari ini', show: desk, view: () => <TodayPage /> },
    { path: 'kalender', label: 'Kalender', show: desk, view: () => <CalendarPage /> },
    { path: 'reservasi', label: 'Reservasi', show: desk, view: () => (path[1] === 'baru' ? <NewReservation key={String(query)} query={query} /> : path[1] ? <ReservationPage key={path[1]} id={path[1]} /> : <Reservations />) },
    { path: 'harga', label: 'Harga dan stok', show: desk, view: () => <RatesPage /> },
    { path: 'keuangan', label: 'Keuangan', show: ctx.can('finance:read'), view: () => <FinancePage tab={path[1] ?? ''} /> },
    { path: 'housekeeping', label: 'Housekeeping', show: ctx.can('housekeeping:write'), view: () => <HousekeepingPage tab={path[1] ?? ''} /> },
    { path: 'tamu-hari-ini', label: 'Tamu hari ini', show: ctx.can('gate:read') && !desk, view: () => <GatePage /> },
    { path: 'kamar', label: 'Kamar', show: ctx.can('rooms:read'), view: () => <RoomsPage /> },
    { path: 'foto-fasilitas', label: 'Foto dan fasilitas', show: manage, view: () => <PhotosPage tab={path[1] ?? ''} /> },
    { path: 'pengaturan', label: 'Pengaturan', show: manage, view: () => <SettingsPage tab={path[1] ?? ''} /> },
    { path: 'akun', label: 'Akun saya', show: true, view: () => <Account me={me} /> },
  ];
  const nav = pages.filter((p) => p.show);
  if (isOwner) nav.push({ path: 'hotel-baru', label: 'Tambah hotel', show: true, view: () => <Page title="Tambah hotel"><NewHotel me={me} done={created} /></Page> });
  const page = nav.find((p) => p.path === path[0]) ?? nav[0]!;
  const invoice = path[0] === 'invoice' && path[1] && desk;
  return <Hotel value={ctx} key={property.id}>{frame(nav, invoice ? 'reservasi' : page.path, invoice ? <InvoicePage id={path[1]!} /> : page.view())}</Hotel>;
}
function App() {
  const token = useToken();
  const { path } = useRoute();
  if (path[0] === 'undangan' && path[1]) return <Invitation token={path[1]} />;
  if (path[0] === 'reset' && path[1]) return <ResetPassword token={path[1]} />;
  if (path[0] === 'lupa-password' && !token) return <ForgotPassword />;
  return token ? <Home key={token} /> : <Login name="Hotelku" intro="Untuk pemilik dan staf hotel. Belum punya akun? Minta tautan undangan ke Owner atau Admin hotel Anda." extra={<p><a href="#/lupa-password">Lupa password?</a></p>} />;
}
function Home() {
  const state = useApi<Me>('/me');
  return <Loaded state={state}>{(me) => <Workspace me={me} reloadMe={state.reload} />}</Loaded>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider><App /></ToastProvider></StrictMode>);
