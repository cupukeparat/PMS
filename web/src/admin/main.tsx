import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, useApi } from '../api.ts';
import type { Pricing, Tier } from '../../../src/pricing.ts';
import { dateShort, dateTime, money, monthName, number } from '../format.ts';
import { Account, Gate, Login, logout, useToken, type Me } from '../session.tsx';
import { Badge, CopyBox, Dialog, Empty, Field, Form, go, Loaded, MoneyInput, Note, Page, Section, Select, Shell, ToastProvider, useAction, useRoute, useToast } from '../ui.tsx';
import '../style.css';

interface Month { month: string; count: number; soldNights: number }
interface Bill { tier: string | null; subscription: number; usageFee: number; total: number }
interface Org { id: string; name: string; createdAt: string; suspendedAt: string | null; propertyCount: number; roomCount: number; bookedRooms: Month[]; estimatedBill: number }
interface OrgDetail extends Omit<Org, 'estimatedBill'> {
  owners: { name: string; email: string }[]; invitations: { id: string; email: string; expiresAt: string }[];
  properties: { id: string; name: string; city: string | null; createdAt: string; roomCount: number; bookedRooms: Month[]; bill: Bill }[];
}
interface Invitation { email: string; token: string; expiresAt: string }

const hotelkuUrl: string = import.meta.env.VITE_HOTELKU_URL ?? location.origin.replace('//admin.', '//hotelku.');
const day = (iso: string) => dateShort(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(iso)));
const thisMonth = (o: { bookedRooms: Month[] }) => o.bookedRooms.at(-1)?.count ?? 0;
const rp = (n: number) => money(n, 'IDR', 0);
const Status = ({ org }: { org: Pick<Org, 'suspendedAt' | 'propertyCount'> }) => (org.suspendedAt ? <Badge tone="cancelled">Nonaktif</Badge> : org.propertyCount === 0 ? <Badge tone="no_show">Belum ada hotel</Badge> : <Badge tone="checked_in">Aktif</Badge>);

function InviteResult({ invitation, onClose }: { invitation: Invitation; onClose: () => void }) {
  return <Dialog title="Undangan pemilik" onClose={onClose}>
    <p>Kirim tautan ini ke <b>{invitation.email}</b>. Berlaku sampai {dateTime(invitation.expiresAt)} dan hanya bisa dipakai sekali.</p>
    <CopyBox text={`${hotelkuUrl}/#/undangan/${invitation.token}`} />
    <Note>Tautan tidak bisa ditampilkan lagi setelah kotak ini ditutup. Kalau hilang, buat undangan baru.</Note>
    <div className="form-foot"><button className="btn primary" onClick={onClose}>Selesai</button></div>
  </Dialog>;
}

function Months({ rows }: { rows: Pick<Month, 'month' | 'count'>[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return <div className="bars">{rows.map((r) => <div key={r.month}><b>{number(r.count)}</b><i style={{ height: `${(r.count / max) * 100}%` }} /><span>{monthName(r.month)}</span></div>)}</div>;
}

function Customers() {
  const state = useApi<Org[]>('/platform/organizations');
  const [adding, setAdding] = useState(false);
  const [invitation, setInvitation] = useState<Invitation>();
  const [search, setSearch] = useState('');
  return <Page title="Pelanggan" sub="Perusahaan hotel yang memakai layanan Anda" actions={<button className="btn primary" onClick={() => setAdding(true)}>Tambah pelanggan</button>}>
    <Loaded state={state}>{(orgs) => {
      const sum = (f: (o: Org) => number) => orgs.reduce((s, o) => s + f(o), 0);
      const months = (orgs.find((o) => o.bookedRooms.length)?.bookedRooms ?? []).map(({ month }, i) => ({ month, count: sum((o) => o.bookedRooms[i]?.count ?? 0) }));
      const shown = orgs.filter((o) => o.name.toLowerCase().includes(search.trim().toLowerCase()));
      return <>
        <div className="hero">
          <div className="hero-main"><strong>{number(sum(thisMonth))}</strong><span>kamar terbooking bulan ini</span></div>
          {months.length > 0 && <Months rows={months} />}
          <dl><div><dt>Perkiraan tagihan bulan ini</dt><dd>{rp(sum((o) => (o.suspendedAt ? 0 : o.estimatedBill)))}</dd></div><div><dt>Pelanggan aktif</dt><dd>{number(orgs.filter((o) => !o.suspendedAt).length)}</dd></div><div><dt>Hotel</dt><dd>{number(sum((o) => o.propertyCount))}</dd></div><div><dt>Kamar</dt><dd>{number(sum((o) => o.roomCount))}</dd></div></dl>
        </div>
        <Section title="Daftar pelanggan" count={shown.length} actions={<input type="search" aria-label="Cari pelanggan" placeholder="Cari nama" value={search} onChange={(e) => setSearch(e.target.value)} />}>
          {shown.length ? <div className="scroll"><table><thead><tr><th>Nama</th><th>Status</th><th className="num">Hotel</th><th className="num">Kamar</th><th className="num">Terbooking bulan ini</th><th className="num">Perkiraan tagihan</th><th>Bergabung</th></tr></thead>
            <tbody>{shown.map((o) => <tr key={o.id} className="click" onClick={() => go(`pelanggan/${o.id}`)}><td><a href={`#/pelanggan/${o.id}`}>{o.name}</a></td><td><Status org={o} /></td><td className="num">{o.propertyCount}</td><td className="num">{number(o.roomCount)}</td><td className="num">{number(thisMonth(o))}</td><td className="num">{o.suspendedAt ? '-' : rp(o.estimatedBill)}</td><td>{day(o.createdAt)}</td></tr>)}</tbody></table></div>
            : <Empty>{orgs.length ? 'Tidak ada nama yang cocok.' : 'Belum ada pelanggan. Tambahkan yang pertama, lalu kirim tautan undangannya ke pemilik hotel.'}</Empty>}
          <p className="fine">Kamar terbooking dihitung sekali per kamar per booking, menurut bulan booking dibuat (WIB). Booking batal tidak dihitung. Perkiraan tagihan memakai <a href="#/pengaturan">harga sekarang</a> dan belum termasuk pajak; pelanggan nonaktif tidak dihitung.</p>
        </Section>
      </>;
    }}</Loaded>
    {adding && <Dialog title="Tambah pelanggan" onClose={() => setAdding(false)}>
      <Form submit="Simpan dan buat undangan" onSubmit={async (v) => {
        const org = await api('POST', '/platform/organizations', { organizationName: v.text('name'), ownerEmail: v.text('email') });
        setAdding(false); setInvitation(org.invitation); void state.reload();
      }}>
        <Field label="Nama perusahaan atau hotel" wide><input name="name" maxLength={200} required autoFocus /></Field>
        <Field label="Email pemilik" hint="Pemilik membuat password dan hotelnya sendiri lewat tautan undangan." wide><input name="email" type="email" required /></Field>
      </Form>
    </Dialog>}
    {invitation && <InviteResult invitation={invitation} onClose={() => setInvitation(undefined)} />}
  </Page>;
}

function Customer({ id }: { id: string }) {
  const path = `/platform/organizations/${id}`;
  const state = useApi<OrgDetail>(path);
  const { busy, run } = useAction();
  const [dialog, setDialog] = useState<'invite' | 'rename' | 'suspend'>();
  const [invitation, setInvitation] = useState<Invitation>();
  const close = () => setDialog(undefined);
  const save = async (body: object) => { await api('PATCH', path, body); close(); await state.reload(); };
  return <><a className="back" href="#/pelanggan">Semua pelanggan</a><Loaded state={state}>{(o) => <Page title={o.name} sub={<>{o.suspendedAt ? <Badge tone="cancelled">Nonaktif sejak {day(o.suspendedAt)}</Badge> : <Badge tone="checked_in">Aktif</Badge>} Bergabung {day(o.createdAt)}</>}
    actions={<><button className="btn" onClick={() => setDialog('rename')}>Ubah nama</button>
      {o.suspendedAt ? <button className="btn primary" disabled={busy} onClick={() => run(() => save({ suspended: false }), 'Pelanggan aktif lagi')}>Aktifkan lagi</button> : <button className="btn danger-line" onClick={() => setDialog('suspend')}>Nonaktifkan</button>}</>}>
    <Section title="Hotel" count={o.properties.length}>
      {o.properties.length ? <div className="scroll"><table><thead><tr><th>Hotel</th><th>Kota</th><th className="num">Kamar</th>{o.properties[0]!.bookedRooms.map((m) => <th key={m.month} className="num">{monthName(m.month)}</th>)}</tr></thead>
        <tbody>{o.properties.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.city ?? '-'}</td><td className="num">{p.roomCount}</td>{p.bookedRooms.map((m) => <td key={m.month} className="num">{number(m.count)}</td>)}</tr>)}</tbody></table><p className="fine">Kolom bulan berisi jumlah kamar terbooking.</p></div>
        : <Empty>Pemilik belum membuat hotelnya.</Empty>}
    </Section>
    {o.properties.length > 0 && <Section title="Perkiraan tagihan bulan ini"><div className="scroll"><table><thead><tr><th>Hotel</th><th>Golongan</th><th className="num">Langganan</th><th className="num">Biaya kamar terbooking</th><th className="num">Total</th></tr></thead>
      <tbody>{o.properties.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.bill.tier ?? 'Belum ada kamar'}</td><td className="num">{rp(p.bill.subscription)}</td><td className="num">{rp(p.bill.usageFee)}</td><td className="num"><b>{rp(p.bill.total)}</b></td></tr>)}</tbody></table></div>
      <p className="fine">Memakai harga di <a href="#/pengaturan">Pengaturan harga</a>, belum termasuk pajak. Angkanya berubah sampai akhir bulan.</p></Section>}
    <Section title="Pemilik" actions={<button className="btn" onClick={() => setDialog('invite')}>Undang pemilik</button>}>
      <ul className="rows">{o.owners.map((w) => <li key={w.email}><b>{w.name}</b><span>{w.email}</span></li>)}
        {o.invitations.map((i) => <li key={i.id}><b>{i.email}</b><span>Undangan belum diterima, berlaku sampai {dateTime(i.expiresAt)}</span></li>)}</ul>
      {!o.owners.length && !o.invitations.length && <Empty>Belum ada pemilik dan undangannya sudah habis. Buat undangan baru.</Empty>}
    </Section>
    {dialog === 'rename' && <Dialog title="Ubah nama" onClose={close}><Form submit="Simpan" onSubmit={(v) => save({ name: v.text('name') })}><Field label="Nama" wide><input name="name" defaultValue={o.name} maxLength={200} required /></Field></Form></Dialog>}
    {dialog === 'suspend' && <Dialog title={`Nonaktifkan ${o.name}?`} onClose={close}><Form danger submit="Nonaktifkan" onSubmit={() => save({ suspended: true })}><p>Pemilik dan semua stafnya langsung tidak bisa membuka hotel mereka. Data tetap tersimpan dan bisa diaktifkan lagi kapan saja.</p></Form></Dialog>}
    {dialog === 'invite' && <Dialog title="Undang pemilik" onClose={close}><Form submit="Buat undangan" onSubmit={async (v) => {
      const inv = await api('POST', `${path}/owner-invitations`, { email: v.text('email') });
      close(); setInvitation(inv); void state.reload();
    }}><Field label="Email" hint="Undangan lama untuk email yang sama tidak berlaku lagi." wide><input name="email" type="email" defaultValue={o.invitations[0]?.email} required /></Field></Form></Dialog>}
    {invitation && <InviteResult invitation={invitation} onClose={() => setInvitation(undefined)} />}
  </Page>}</Loaded></>;
}

const basisText = { booking: 'Per booking', night: 'Per malam' };
function PricingPage() {
  const state = useApi<Pricing & { updatedAt: string }>('/platform/pricing');
  return <Page title="Pengaturan harga" sub="Harga yang ditagihkan ke hotel, dalam rupiah"><Loaded state={state}>{(p) => <PricingForm key={p.updatedAt} pricing={p} saved={state.reload} />}</Loaded></Page>;
}
function PricingForm({ pricing, saved }: { pricing: Pricing & { updatedAt: string }; saved: () => Promise<void> }) {
  const toast = useToast();
  const [rows, setRows] = useState(() => pricing.tiers.map((t, key) => ({ ...t, key }) as Partial<Tier> & { key: number }));
  const [basis, setBasis] = useState(pricing.feeBasis);
  const add = () => setRows((r) => [...r.slice(0, -1), { key: Math.max(...r.map((x) => x.key)) + 1 }, r.at(-1)!]);
  return <Form submit="Simpan harga" onSubmit={async (v) => {
    const names = v.all('name'), max = v.all('maxRooms'), fees = v.all('monthlyFee');
    if (max.some((m, i) => i > 0 && Number(m) <= Number(max[i - 1]))) throw new ApiError(0, 'tiers', 'Batas kamar harus makin besar dari atas ke bawah');
    await api('PUT', '/platform/pricing', { tiers: names.map((name, i) => ({ name, maxRooms: i === names.length - 1 ? null : Number(max[i]), monthlyFee: Number(fees[i]) })), bookedRoomFee: v.number('bookedRoomFee'), feeBasis: basis });
    toast('Harga tersimpan'); await saved();
  }}>
    <fieldset className="field wide"><legend>Langganan per bulan, menurut jumlah kamar hotel</legend>
      <div className="tiers">{rows.map((t, i) => <div key={t.key}>
        <Field label="Golongan"><input name="name" defaultValue={t.name} maxLength={50} required /></Field>
        {i === rows.length - 1 ? <Field label="Sampai berapa kamar"><input value="Tanpa batas" disabled /></Field> : <Field label="Sampai berapa kamar"><input name="maxRooms" type="number" min={1} max={100000} defaultValue={t.maxRooms ?? undefined} required /></Field>}
        <Field label="Harga per bulan (Rp)"><MoneyInput name="monthlyFee" decimals={0} defaultValue={t.monthlyFee} required /></Field>
        {i < rows.length - 1 ? <button type="button" className="link" onClick={() => setRows(rows.filter((x) => x !== t))}>Hapus</button> : <span />}</div>)}</div>
      {rows.length < 10 && <button type="button" className="btn" onClick={add}>Tambah golongan</button>}</fieldset>
    <Field label="Biaya per kamar terbooking (Rp)"><MoneyInput name="bookedRoomFee" decimals={0} defaultValue={pricing.bookedRoomFee} required /></Field>
    <Field label="Cara menghitung" hint={basis === 'booking' ? 'Satu kamar dibooking 3 malam dihitung satu kali, di bulan booking dibuat.' : 'Satu kamar dibooking 3 malam dihitung tiga kali, menurut tanggal malamnya.'}>
      <Select options={basisText} value={basis} onChange={(e) => setBasis(e.target.value as Pricing['feeBasis'])} /></Field>
    <Note>Harga baru langsung dipakai untuk semua perkiraan tagihan, termasuk bulan yang sedang berjalan. Terakhir disimpan {dateTime(pricing.updatedAt)}.</Note>
  </Form>;
}

function Admin() {
  const { path } = useRoute();
  const state = useApi<Me>('/me');
  return <Loaded state={state}>{(me) => {
    if (!me.isPlatformAdmin) return <Gate name="BoboHost" title="Bukan akun pengelola" intro={<>Halaman ini khusus pengelola layanan. Untuk mengurus hotel, buka <a href={hotelkuUrl}>Hotelku</a>.</>}><button className="btn" onClick={() => void logout()}>Keluar</button></Gate>;
    return <Shell name="BoboHost" nav={[{ path: 'pelanggan', label: 'Pelanggan' }, { path: 'pengaturan', label: 'Pengaturan harga' }, { path: 'akun', label: 'Akun saya' }]} current={path[0] ?? 'pelanggan'} foot={<><span>{me.user.name}</span><button onClick={() => void logout()}>Keluar</button></>}>
      {path[0] === 'akun' ? <Account me={me} /> : path[0] === 'pengaturan' ? <PricingPage /> : path[1] ? <Customer key={path[1]} id={path[1]} /> : <Customers />}
    </Shell>;
  }}</Loaded>;
}
function App() {
  const token = useToken();
  return token ? <Admin key={token} /> : <Login name="BoboHost" intro="Khusus pengelola layanan BoboHost." />;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider><App /></ToastProvider></StrictMode>);
