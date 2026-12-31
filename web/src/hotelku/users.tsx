import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { dateTime, phoneText, roleText } from '../format.ts';
import { Badge, Check, CopyBox, Dialog, Field, Form, Loaded, Note, Section, Select, useAction, useToast } from '../ui.tsx';
import { useHotel } from './hotel.ts';
import type { Sent, Whatsapp } from './whatsapp.tsx';

interface Member { id: string; userId: string; name: string; email: string; role: string; phone: string | null; active: boolean }
interface Invitation { id: string; email: string; role: string; phone: string | null; expiresAt: string }
type Open = { kind: 'invite' } | { kind: 'link'; title: string; to: string; path: string; token: string; expiresAt: string; whatsapp: Sent | null } | { kind: 'edit' | 'reset' | 'disable' | 'remove'; m: Member };
const access: [string, string][] = [
  ['owner', 'Semua hotel dalam perusahaan, termasuk mengatur Admin'], ['manager', 'Semua hal di hotel ini, kecuali mengatur Owner dan Admin'],
  ['receptionist', 'Reservasi, check-in dan check-out, pembayaran, tutup kamar rusak'], ['finance', 'Melihat reservasi, mengurus tagihan dan invoice'],
  ['housekeeping', 'Tugas kebersihan, status kamar, dan laporan kerusakan, tanpa data tamu'], ['security', 'Nama dan nomor kamar tamu yang datang dan pulang hari ini saja'],
];

export function UsersTab() {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const { busy, run } = useAction();
  const state = useApi<Member[]>(`${base}/members`), invites = useApi<Invitation[]>(`${base}/invitations`), wa = useApi<Whatsapp>(`${base}/whatsapp`);
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const owner = hotel.role === 'owner', ready = !!wa.data?.connected;
  const editable = (role: string) => owner || !['owner', 'manager'].includes(role);
  const roles = (withOwner: boolean) => Object.entries(roleText).filter(([r]) => editable(r) && (withOwner || r !== 'owner'));
  const done = async (text: string) => { close(); toast(text); await Promise.all([state.reload(), invites.reload()]); };
  const patch = (m: Member, body: object) => api('PATCH', `${base}/members/${m.id}`, body);
  const number = (value?: string | null) => <Field label="Nomor WhatsApp" hint="Boleh dikosongkan. Contoh 0812 3456 7890"><input name="phone" type="tel" inputMode="tel" defaultValue={value ? phoneText(value) : ''} maxLength={30} /></Field>;
  const viaWa = (hint?: string) => (ready ? <Check name="send" label="Kirim tautannya lewat WhatsApp" hint={hint} defaultChecked /> : <p className="fine">Supaya tautan bisa dikirim lewat WhatsApp, Owner perlu mengisi token di tab <a href="#/pengaturan/whatsapp">WhatsApp</a>. Tanpa itu tautannya disalin sendiri.</p>);
  return <>
    <Section title="Pengguna" count={state.data?.length} actions={<button className="btn primary" onClick={() => setOpen({ kind: 'invite' })}>Tambah pengguna</button>}>
      <Loaded state={state}>{(list) => <ul className="users">{list.map((m) => <li key={m.id} className={m.active ? undefined : 'off'}>
        <div><b>{m.name}</b><span>{m.email}</span><span>{m.phone ? phoneText(m.phone) : 'Nomor WhatsApp belum diisi'}</span></div>
        <div className="user-side"><span><Badge tone={m.active ? 'confirmed' : 'checked_out'}>{roleText[m.role]}</Badge>{!m.active && <> <Badge tone="cancelled">Nonaktif</Badge></>}</span>{editable(m.role) && <button className="btn" aria-label={`Kelola ${m.name}`} onClick={() => setOpen({ kind: 'edit', m })}>Kelola</button>}</div></li>)}</ul>}</Loaded>
    </Section>
    {invites.data && invites.data.length > 0 && <Section title="Undangan yang belum diterima" count={invites.data.length}><ul className="users">{invites.data.map((i) => <li key={i.id}>
      <div><b>{i.email}</b><span>Berlaku sampai {dateTime(i.expiresAt, hotel.timezone)}</span></div>
      <div className="user-side"><Badge tone="confirmed">{roleText[i.role]}</Badge>{editable(i.role) && <button className="btn" disabled={busy} aria-label={`Batalkan undangan ${i.email}`} onClick={() => run(async () => { await api('DELETE', `${base}/invitations/${i.id}`); await invites.reload(); }, 'Undangan dibatalkan')}>Batalkan</button>}</div></li>)}</ul></Section>}
    <Section title="Akses tiap peran"><dl className="facts">{access.map(([r, text]) => <div key={r}><dt>{roleText[r]}</dt><dd>{text}</dd></div>)}</dl></Section>

    {open?.kind === 'invite' && <Dialog title="Tambah pengguna" onClose={close}><Form submit="Buat undangan" onSubmit={async (v) => {
      const phone = v.text('phone'), i = await api('POST', `${base}/invitations`, { email: v.text('email'), role: v.text('role'), phone, sendWhatsapp: !!phone && v.checked('send') });
      setOpen({ kind: 'link', title: 'Undangan siap', to: i.email, path: 'undangan', ...i }); void invites.reload();
    }}><Field label="Email" hint="Dipakai untuk masuk"><input name="email" type="email" required /></Field><Field label="Peran"><Select name="role" options={roles(true)} defaultValue="housekeeping" /></Field>{number()}{viaWa('Bila nomornya diisi')}</Form></Dialog>}
    {open?.kind === 'link' && <Dialog title={open.title} onClose={close}>{open.whatsapp && (open.whatsapp.sent ? <Note>Tautan sudah dikirim lewat WhatsApp.</Note> : <Note tone="bad">Tidak terkirim lewat WhatsApp: {open.whatsapp.error}. Salin tautannya di bawah ini.</Note>)}
      <p>{open.whatsapp?.sent ? 'Bila tidak sampai, kirim' : 'Kirim'} tautan ini ke <b>{open.to}</b>. Berlaku sampai {dateTime(open.expiresAt, hotel.timezone)} dan hanya bisa dipakai sekali.</p><CopyBox text={`${location.origin}/#/${open.path}/${open.token}`} /><Note tone="warn">Tautan tidak bisa ditampilkan lagi setelah kotak ini ditutup.</Note><div className="form-foot"><button className="btn primary" onClick={close}>Selesai</button></div></Dialog>}
    {open?.kind === 'edit' && <Dialog title={open.m.name} onClose={close}><Form submit="Simpan" onSubmit={async (v) => { await patch(open.m, { ...(open.m.role !== 'owner' && { role: v.text('role') }), phone: v.nullable('phone') }); await done('Tersimpan'); }}>
      {open.m.role !== 'owner' && <Field label="Peran"><Select name="role" options={roles(false)} defaultValue={open.m.role} /></Field>}{number(open.m.phone)}</Form>
      <div className="stack user-actions">{open.m.role !== 'owner' && (open.m.active ? <><button className="btn" onClick={() => setOpen({ kind: 'reset', m: open.m })}>Reset password</button><button className="btn" onClick={() => setOpen({ kind: 'disable', m: open.m })}>Nonaktifkan</button></>
        : <button className="btn" disabled={busy} onClick={() => run(async () => { await patch(open.m, { active: true }); await done(`${open.m.name} aktif lagi`); })}>Aktifkan lagi</button>)}
        <button className="btn danger-line" onClick={() => setOpen({ kind: 'remove', m: open.m })}>Hapus dari hotel</button></div></Dialog>}
    {open?.kind === 'reset' && <Dialog title={`Reset password ${open.m.name}?`} onClose={close}><Form submit="Buat tautan reset" onSubmit={async (v) => { const r = await api('POST', `${base}/members/${open.m.id}/password-reset`, { sendWhatsapp: v.checked('send') }); setOpen({ kind: 'link', title: 'Tautan reset siap', to: open.m.name, path: 'reset', ...r }); }}>
      <p>{open.m.name} menerima tautan untuk membuat password barunya sendiri. Password lama tetap berlaku sampai tautan itu dipakai. Bila HP-nya hilang, nonaktifkan dulu akunnya.</p>{ready && !open.m.phone ? <p className="fine">Nomor WhatsApp-nya belum diisi, jadi tautannya disalin sendiri.</p> : viaWa()}</Form></Dialog>}
    {open?.kind === 'disable' && <Dialog title={`Nonaktifkan ${open.m.name}?`} onClose={close}><Form danger submit="Nonaktifkan" onSubmit={async () => { await patch(open.m, { active: false }); await done(`${open.m.name} dinonaktifkan`); }}><p>Orang ini langsung tidak bisa membuka hotel ini. Peran dan riwayatnya tetap tersimpan, dan aksesnya bisa diaktifkan lagi kapan saja.</p></Form></Dialog>}
    {open?.kind === 'remove' && <Dialog title={`Hapus ${open.m.name}?`} onClose={close}><Form danger submit="Hapus dari hotel" onSubmit={async () => { await api('DELETE', `${base}/members/${open.m.id}`); await done('Akses dihapus'); }}><p>{open.m.role === 'owner' ? 'Owner ini langsung kehilangan akses ke semua hotel dalam perusahaan.' : 'Orang ini langsung tidak bisa membuka hotel ini. Untuk kembali, perlu diundang lagi.'}</p></Form></Dialog>}
  </>;
}
