import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, useApi } from '../api.ts';
import { dateShort, dateTime, monthName, number } from '../format.ts';
import { Account, Gate, Login, logout, useToken, type Me } from '../session.tsx';
import { Badge, CopyBox, Dialog, Empty, Field, Form, go, Loaded, Note, Page, Section, Shell, ToastProvider, useAction, useRoute } from '../ui.tsx';
import '../style.css';

interface Month { month: string; count: number }
interface Org { id: string; name: string; createdAt: string; suspendedAt: string | null; propertyCount: number; roomCount: number; bookedRooms: Month[] }
interface OrgDetail extends Org {
  owners: { name: string; email: string }[]; invitations: { id: string; email: string; expiresAt: string }[];
  properties: { id: string; name: string; city: string | null; createdAt: string; roomCount: number; bookedRooms: Month[] }[];
}
interface Invitation { email: string; token: string; expiresAt: string }

const hotelkuUrl: string = import.meta.env.VITE_HOTELKU_URL ?? location.origin.replace('//admin.', '//hotelku.');
const day = (iso: string) => dateShort(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(iso)));
const thisMonth = (o: { bookedRooms: Month[] }) => o.bookedRooms.at(-1)?.count ?? 0;
const Status = ({ org }: { org: Org }) => (org.suspendedAt ? <Badge tone="cancelled">Nonaktif</Badge> : org.propertyCount === 0 ? <Badge tone="no_show">Belum ada hotel</Badge> : <Badge tone="checked_in">Aktif</Badge>);

function InviteResult({ invitation, onClose }: { invitation: Invitation; onClose: () => void }) {
  return <Dialog title="Undangan pemilik" onClose={onClose}>
    <p>Kirim tautan ini ke <b>{invitation.email}</b>. Berlaku sampai {dateTime(invitation.expiresAt)} dan hanya bisa dipakai sekali.</p>
    <CopyBox text={`${hotelkuUrl}/#/undangan/${invitation.token}`} />
    <Note>Tautan tidak bisa ditampilkan lagi setelah kotak ini ditutup. Kalau hilang, buat undangan baru.</Note>
    <div className="form-foot"><button className="btn primary" onClick={onClose}>Selesai</button></div>
  </Dialog>;
}

function Months({ rows }: { rows: Month[] }) {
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
          <dl><div><dt>Pelanggan aktif</dt><dd>{number(orgs.filter((o) => !o.suspendedAt).length)}</dd></div><div><dt>Hotel</dt><dd>{number(sum((o) => o.propertyCount))}</dd></div><div><dt>Kamar</dt><dd>{number(sum((o) => o.roomCount))}</dd></div></dl>
        </div>
        <Section title="Daftar pelanggan" count={shown.length} actions={<input type="search" aria-label="Cari pelanggan" placeholder="Cari nama" value={search} onChange={(e) => setSearch(e.target.value)} />}>
          {shown.length ? <div className="scroll"><table><thead><tr><th>Nama</th><th>Status</th><th className="num">Hotel</th><th className="num">Kamar</th><th className="num">Terbooking bulan ini</th><th>Bergabung</th></tr></thead>
            <tbody>{shown.map((o) => <tr key={o.id} className="click" onClick={() => go(`pelanggan/${o.id}`)}><td><a href={`#/pelanggan/${o.id}`}>{o.name}</a></td><td><Status org={o} /></td><td className="num">{o.propertyCount}</td><td className="num">{number(o.roomCount)}</td><td className="num">{number(thisMonth(o))}</td><td>{day(o.createdAt)}</td></tr>)}</tbody></table></div>
            : <Empty>{orgs.length ? 'Tidak ada nama yang cocok.' : 'Belum ada pelanggan. Tambahkan yang pertama, lalu kirim tautan undangannya ke pemilik hotel.'}</Empty>}
          <p className="fine">Kamar terbooking dihitung sekali per kamar per booking, menurut bulan booking dibuat (WIB). Booking batal tidak dihitung.</p>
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

function Admin() {
  const { path } = useRoute();
  const state = useApi<Me>('/me');
  return <Loaded state={state}>{(me) => {
    if (!me.isPlatformAdmin) return <Gate name="BoboHost" title="Bukan akun pengelola" intro={<>Halaman ini khusus pengelola layanan. Untuk mengurus hotel, buka <a href={hotelkuUrl}>Hotelku</a>.</>}><button className="btn" onClick={() => void logout()}>Keluar</button></Gate>;
    return <Shell name="BoboHost" nav={[{ path: 'pelanggan', label: 'Pelanggan' }, { path: 'akun', label: 'Akun saya' }]} current={path[0] ?? 'pelanggan'} foot={<><span>{me.user.name}</span><button onClick={() => void logout()}>Keluar</button></>}>
      {path[0] === 'akun' ? <Account me={me} /> : path[1] ? <Customer key={path[1]} id={path[1]} /> : <Customers />}
    </Shell>;
  }}</Loaded>;
}
function App() {
  const token = useToken();
  return token ? <Admin key={token} /> : <Login name="BoboHost" intro="Khusus pengelola layanan BoboHost." />;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider><App /></ToastProvider></StrictMode>);
