import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { dateTime, phoneText } from '../format.ts';
import { Badge, Check, Dialog, Empty, Field, Form, Loaded, Note, Section, useAction, useToast } from '../ui.tsx';
import { useHotel } from './hotel.ts';

export interface Whatsapp { connected: boolean; tokenHint: string | null; notifyTasks: boolean; updatedAt: string | null; messages: { id: string; kind: string; recipient: string; phone: string; error: string | null; createdAt: string }[] }
export type Sent = { sent: true } | { sent: false; error: string };
const kinds: Record<string, string> = { test: 'Pesan uji', invite: 'Undangan', reset: 'Reset password', task: 'Tugas kebersihan' };

export function WhatsappTab() {
  const { base, hotel, can } = useHotel();
  const toast = useToast();
  const { busy, run } = useAction();
  const state = useApi<Whatsapp>(`${base}/whatsapp`);
  const [open, setOpen] = useState<'token' | 'remove'>();
  const [test, setTest] = useState<Sent>();
  const close = () => setOpen(undefined);
  const tokenForm = <Form submit="Simpan token" onSubmit={async (v) => { await api('PUT', `${base}/whatsapp/token`, { token: v.text('token') }); close(); setTest(undefined); toast('Token tersimpan. Kirim pesan uji untuk memastikannya'); await state.reload(); }}>
    <Field label="Token Fonnte" hint="Di dasbor Fonnte, buka menu Device, lalu tekan tombol Token pada nomor hotel" wide><input name="token" type="password" autoComplete="off" spellCheck={false} minLength={8} maxLength={200} required /></Field></Form>;
  return <Loaded state={state}>{(s) => <>
    <Section title="Token Fonnte" actions={s.connected && can('whatsapp:token') && <><button className="btn" onClick={() => setOpen('token')}>Ganti token</button><button className="btn danger-line" onClick={() => setOpen('remove')}>Hapus</button></>}>
      <p className="muted">Hotelku mengirim pesan WhatsApp dari nomor hotel Anda lewat <a href="https://fonnte.com" target="_blank" rel="noreferrer">Fonnte</a>. Pesan memakai kuota paket Fonnte hotel.</p>
      {s.connected ? <dl className="facts"><div><dt>Token</dt><dd><Badge tone="checked_in">Tersimpan</Badge> berakhiran {s.tokenHint}</dd></div><div><dt>Terakhir diganti</dt><dd>{dateTime(s.updatedAt!, hotel.timezone)}</dd></div></dl> : can('whatsapp:token') ? tokenForm : <Note>Token belum diisi. Hanya Owner yang bisa mengisinya, karena pemegang akun Fonnte bisa membaca tautan reset password yang dikirim.</Note>}
    </Section>
    {s.connected && <><Section title="Kirim pesan uji"><Form key={s.updatedAt} submit="Kirim pesan uji" onSubmit={async (v) => { setTest(undefined); setTest(await api('POST', `${base}/whatsapp/test`, { phone: v.text('phone') })); await state.reload(); }}>
      <Field label="Nomor WhatsApp" hint="Misalnya nomor Anda sendiri, 0812…"><input name="phone" type="tel" inputMode="tel" maxLength={30} required /></Field></Form>
      {test && (test.sent ? <Note>Fonnte menerima pesannya. Periksa WhatsApp di nomor itu.</Note> : <Note tone="bad">{test.error}</Note>)}</Section>
      <Section title="Pesan otomatis"><Check label="Beri tahu petugas saat mendapat tugas kebersihan" hint="Dikirim ke nomor WhatsApp petugas di tab Pengguna, sekitar setengah menit setelah kamar dibagikan" checked={s.notifyTasks} onChange={(e) => { const on = e.target.checked; if (!busy) void run(async () => { await api('PATCH', `${base}/whatsapp`, { notifyTasks: on }); await state.reload(); }, on ? 'Pemberitahuan tugas dinyalakan' : 'Pemberitahuan tugas dimatikan'); }} />
        <p className="fine">Tautan "Lupa password" di halaman masuk juga dikirim lewat nomor ini, ke nomor WhatsApp yang diisi di tab <a href="#/pengaturan/pengguna">Pengguna</a>. Isi juga nomor Anda sendiri. Tamu tidak menerima pesan apa pun.</p></Section></>}
    {(s.connected || s.messages.length > 0) && <Section title="Pengiriman terakhir">{s.messages.length ? <ul className="rows">{s.messages.map((m) => <li key={m.id}><Badge tone={m.error ? 'cancelled' : 'checked_in'}>{m.error ? 'Gagal' : 'Terkirim'}</Badge><span><b>{kinds[m.kind]}</b>, {m.kind === 'test' ? '' : `${m.recipient}, `}{phoneText(m.phone)}{m.error && <><br />{m.error}</>}</span><span className="push muted">{dateTime(m.createdAt, hotel.timezone)}</span></li>)}</ul> : <Empty>Belum ada pesan yang dikirim.</Empty>}</Section>}
    {open === 'token' && <Dialog title="Ganti token" onClose={close}>{tokenForm}</Dialog>}
    {open === 'remove' && <Dialog title="Hapus token Fonnte?" onClose={close}><Form danger submit="Hapus token" onSubmit={async () => { await api('DELETE', `${base}/whatsapp/token`); close(); setTest(undefined); toast('Token dihapus'); await state.reload(); }}><p>Semua pengiriman WhatsApp dari hotel ini berhenti sampai token baru diisi.</p></Form></Dialog>}
  </>}</Loaded>;
}
