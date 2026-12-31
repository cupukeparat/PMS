import { useState, type ReactNode } from 'react';
import { api, useApi } from '../api.ts';
import { dateTime, mealText, roleText } from '../format.ts';
import { Badge, Check, CopyBox, Dialog, Empty, Field, Form, Loaded, MoneyInput, Note, Page, Section, Select, useToast, type Values } from '../ui.tsx';
import { ListingTab } from './listing.tsx';
import { useHotel, type HotelData, type RatePlan, type Room, type RoomType, type Tax } from './hotel.ts';

const tabs: [string, string][] = [['', 'Hotel'], ['tipe-kamar', 'Tipe kamar'], ['nomor-kamar', 'Nomor kamar'], ['paket-harga', 'Paket harga'], ['pajak', 'Pajak dan service'], ['situs-pesan', 'Situs pesan'], ['staf', 'Staf'], ['riwayat', 'Riwayat']];
const Off = ({ active }: { active: boolean }) => (active ? null : <Badge tone="checked_out">Nonaktif</Badge>);

export function SettingsPage({ tab }: { tab: string }) {
  const body: Record<string, () => ReactNode> = { '': () => <HotelTab />, 'tipe-kamar': () => <Types />, 'nomor-kamar': () => <Rooms />, 'paket-harga': () => <Plans />, pajak: () => <Taxes />, 'situs-pesan': () => <ListingTab />, staf: () => <Staff />, riwayat: () => <Log /> };
  return <Page title="Pengaturan"><div className="tabs">{tabs.map(([k, t]) => <a key={k} href={`#/pengaturan${k && `/${k}`}`} aria-current={k === tab ? 'page' : undefined}>{t}</a>)}</div>{(body[tab] ?? body['']!)()}</Page>;
}

const zones = { 'Asia/Jakarta': 'WIB (Jakarta)', 'Asia/Makassar': 'WITA (Makassar, Bali)', 'Asia/Jayapura': 'WIT (Jayapura)' };
/** Isian yang sama untuk hotel baru dan pengaturan hotel. */
export function HotelFields({ h }: { h?: HotelData }) {
  const options = h && !(h.timezone in zones) ? { ...zones, [h.timezone]: h.timezone } : zones;
  return <><Field label="Nama hotel" wide><input name="name" defaultValue={h?.name} maxLength={200} required /></Field>
    <Field label="Alamat" wide><input name="address" defaultValue={h?.address ?? ''} maxLength={500} /></Field><Field label="Kota"><input name="city" defaultValue={h?.city ?? ''} maxLength={200} /></Field><Field label="Telepon"><input name="phone" type="tel" defaultValue={h?.phone ?? ''} maxLength={50} /></Field>
    <Field label="Email hotel"><input name="email" type="email" defaultValue={h?.email ?? ''} /></Field><Field label="Zona waktu"><Select name="timezone" options={options} defaultValue={h?.timezone} /></Field>
    <Field label="Jam check-in"><input name="checkInTime" type="time" defaultValue={h?.checkInTime.slice(0, 5) ?? '14:00'} required /></Field><Field label="Jam check-out"><input name="checkOutTime" type="time" defaultValue={h?.checkOutTime.slice(0, 5) ?? '12:00'} required /></Field>
    <Check name="pricesIncludeTax" label="Harga kamar sudah termasuk pajak dan service" hint="Berlaku untuk reservasi baru. Tanpa centang, pajak ditambahkan di atas harga." defaultChecked={h?.pricesIncludeTax} /></>;
}
export const hotelValues = (v: Values) => ({ name: v.text('name'), address: v.nullable('address'), city: v.nullable('city'), phone: v.nullable('phone'), email: v.nullable('email'), timezone: v.text('timezone'), checkInTime: v.text('checkInTime'), checkOutTime: v.text('checkOutTime'), pricesIncludeTax: v.checked('pricesIncludeTax') });

function HotelTab() {
  const { hotel, base, reloadHotel } = useHotel();
  const toast = useToast();
  return <Section title="Data hotel"><Form submit="Simpan" onSubmit={async (v) => { await api('PATCH', base, hotelValues(v)); toast('Tersimpan'); reloadHotel(); }}><HotelFields h={hotel} /></Form><p className="fine">Mata uang: {hotel.currency}. Tidak bisa diubah setelah hotel dibuat.</p></Section>;
}

/** Daftar dengan dialog tambah/ubah, dipakai semua data master. */
function Master<T extends { id: string }>({ title, add, path, empty, head, row, form, save, note }: {
  title: string; add: string; path: string; empty: string; head: ReactNode; note?: ReactNode;
  row: (x: T) => ReactNode; form: (x?: T) => ReactNode; save: (v: Values, x?: T) => object;
}) {
  const { base } = useHotel();
  const toast = useToast();
  const state = useApi<T[]>(`${base}/${path}`);
  const [edit, setEdit] = useState<{ item?: T }>();
  return <Section title={title} actions={<button className="btn primary" onClick={() => setEdit({})}>{add}</button>}>{note}
    <Loaded state={state}>{(list) => (list.length ? <div className="scroll"><table><thead><tr>{head}<th /></tr></thead><tbody>{list.map((x) => <tr key={x.id}>{row(x)}<td><button className="link" onClick={() => setEdit({ item: x })}>Ubah</button></td></tr>)}</tbody></table></div> : <Empty>{empty}</Empty>)}</Loaded>
    {edit && <Dialog title={edit.item ? 'Ubah' : add} onClose={() => setEdit(undefined)}><Form submit="Simpan" onSubmit={async (v) => {
      await api(edit.item ? 'PATCH' : 'POST', `${base}/${path}${edit.item ? `/${edit.item.id}` : ''}`, save(v, edit.item));
      setEdit(undefined); toast('Tersimpan'); void state.reload();
    }}>{form(edit.item)}</Form></Dialog>}</Section>;
}
const code = (value?: string) => <Field label="Kode" hint="Singkat, tanpa spasi. Misalnya DLX"><input name="code" defaultValue={value} pattern="[A-Za-z0-9_\-]+" title="Huruf, angka, - atau _" maxLength={30} required /></Field>;
const activeBox = (x?: { active: boolean }, hint?: string) => x && <Check name="active" label="Aktif" hint={hint} defaultChecked={x.active} />;

function Types() {
  return <Master<RoomType> title="Tipe kamar" add="Tambah tipe kamar" path="room-types" empty="Belum ada tipe kamar. Mulai dari sini, misalnya Standard atau Deluxe."
    head={<><th>Nama</th><th>Kode</th><th className="num">Kamar</th><th className="num">Dewasa termasuk harga</th><th className="num">Maks dewasa</th><th className="num">Maks anak</th></>}
    row={(t) => <><td><b>{t.name}</b> <Off active={t.active} /></td><td>{t.code}</td><td className="num">{t.roomCount}</td><td className="num">{t.baseOccupancy}</td><td className="num">{t.maxAdults}</td><td className="num">{t.maxChildren}</td></>}
    form={(t) => <><Field label="Nama"><input name="name" defaultValue={t?.name} maxLength={200} required /></Field>{code(t?.code)}
      <Field label="Dewasa termasuk harga dasar"><input name="baseOccupancy" type="number" min={1} max={50} defaultValue={t?.baseOccupancy ?? 2} required /></Field><Field label="Maksimal dewasa"><input name="maxAdults" type="number" min={1} max={50} defaultValue={t?.maxAdults ?? 2} required /></Field>
      <Field label="Maksimal anak"><input name="maxChildren" type="number" min={0} max={50} defaultValue={t?.maxChildren ?? 0} required /></Field><Field label="Stok cadangan" hint="Jumlah kamar yang tidak dijual di situs pesan dan OTA"><input name="channelBuffer" type="number" min={0} max={50} defaultValue={t?.channelBuffer ?? 0} required /></Field>
      <Field label="Kasur" hint="Misalnya 1 kasur besar"><input name="beds" defaultValue={t?.beds ?? ''} maxLength={200} /></Field><Field label="Luas kamar (m²)"><input name="sizeM2" type="number" min={1} max={2000} defaultValue={t?.sizeM2 ?? ''} /></Field>
      <Field label="Keterangan" hint="Kasur, luas, dan keterangan tampil di situs pesan. Foto dan fasilitasnya di menu Foto dan fasilitas" wide><textarea name="description" rows={2} defaultValue={t?.description ?? ''} maxLength={5000} /></Field>{activeBox(t, 'Tipe yang nonaktif tidak dijual lagi')}</>}
    save={(v, t) => ({ name: v.text('name'), code: v.text('code'), baseOccupancy: v.number('baseOccupancy'), maxAdults: v.number('maxAdults'), maxChildren: v.number('maxChildren'), channelBuffer: v.number('channelBuffer'), beds: v.nullable('beds'), sizeM2: v.number('sizeM2') ?? null, description: v.nullable('description'), ...(t && { active: v.checked('active') }) })} />;
}

/** "101-105, 201" menjadi daftar nomor; awalan huruf dan nol di depan dipertahankan (A01-A03). */
export function expandNumbers(text: string): string[] {
  const out = text.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean).flatMap((part) => {
    const m = /^(\D*)(\d+)\s*-\s*(\D*)(\d+)$/.exec(part);
    if (!m || (m[3] && m[3] !== m[1])) return [part];
    const [a, b] = [Number(m[2]), Number(m[4])];
    if (b < a || b - a >= 500) return [part];
    return Array.from({ length: b - a + 1 }, (_, i) => m[1] + String(a + i).padStart(m[2]!.length, '0'));
  });
  return [...new Set(out)];
}
function Rooms() {
  const { base } = useHotel();
  const toast = useToast();
  const state = useApi<Room[]>(`${base}/rooms`), types = useApi<RoomType[]>(`${base}/room-types`);
  const [edit, setEdit] = useState<Room | 'new'>();
  const [text, setText] = useState('');
  const numbers = expandNumbers(text);
  const usable = (types.data ?? []).filter((t) => t.active);
  const close = () => { setEdit(undefined); setText(''); };
  return <Section title="Nomor kamar" count={state.data?.length} actions={usable.length > 0 && <button className="btn primary" onClick={() => setEdit('new')}>Tambah kamar</button>}>
    {types.data && !usable.length && <Note>Buat <a href="#/pengaturan/tipe-kamar">tipe kamar</a> dulu, baru nomor kamarnya.</Note>}
    <Loaded state={state}>{(list) => (list.length ? <div className="scroll"><table><thead><tr><th>Nomor</th><th>Tipe</th><th>Lantai</th><th /></tr></thead><tbody>{list.map((r) => <tr key={r.id}><td><b>{r.number}</b> <Off active={r.active} /></td><td>{r.roomTypeName}</td><td>{r.floor ?? '-'}</td><td><button className="link" onClick={() => setEdit(r)}>Ubah</button></td></tr>)}</tbody></table></div> : <Empty>Belum ada nomor kamar.</Empty>)}</Loaded>
    {edit === 'new' && <Dialog title="Tambah kamar" onClose={close}><Form submit={numbers.length > 1 ? `Tambah ${numbers.length} kamar` : 'Tambah kamar'} disabled={!numbers.length} onSubmit={async (v) => {
      await api('POST', `${base}/rooms`, { rooms: numbers.map((number) => ({ roomTypeId: v.text('type'), number, floor: v.nullable('floor') })) });
      close(); toast(`${numbers.length} kamar ditambahkan`); void state.reload();
    }}><Field label="Tipe kamar"><Select name="type" options={usable.map((t) => [t.id, t.name])} /></Field><Field label="Lantai"><input name="floor" maxLength={20} /></Field>
      <Field label="Nomor kamar" hint="Pisahkan dengan koma, atau tulis rentang. Contoh: 101-110, 201" wide><textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} required /></Field>{numbers.length > 0 && <p className="muted">{numbers.slice(0, 30).join(', ')}{numbers.length > 30 && ', …'}</p>}</Form></Dialog>}
    {edit && edit !== 'new' && <Dialog title={`Kamar ${edit.number}`} onClose={close}><Form submit="Simpan" onSubmit={async (v) => { await api('PATCH', `${base}/rooms/${edit.id}`, { number: v.text('number'), floor: v.nullable('floor'), active: v.checked('active') }); close(); toast('Tersimpan'); void state.reload(); }}>
      <Field label="Nomor"><input name="number" defaultValue={edit.number} maxLength={20} required /></Field><Field label="Lantai"><input name="floor" defaultValue={edit.floor ?? ''} maxLength={20} /></Field>{activeBox(edit, 'Kamar yang nonaktif tidak dihitung dalam stok')}</Form></Dialog>}
  </Section>;
}

function Plans() {
  const { base, hotel, money } = useHotel();
  const types = useApi<RoomType[]>(`${base}/room-types`);
  if (types.data && !types.data.length) return <Note>Buat <a href="#/pengaturan/tipe-kamar">tipe kamar</a> dulu, baru paket harganya.</Note>;
  const typeName = (id: string) => types.data?.find((t) => t.id === id)?.name ?? '';
  const amount = (label: string, name: string, value: number | undefined, required: boolean) => <Field label={label}><MoneyInput name={name} decimals={hotel.currencyDecimals} defaultValue={value ?? (required ? null : 0)} required /></Field>;
  return <Master<RatePlan> title="Paket harga" add="Tambah paket harga" path="rate-plans" empty="Belum ada paket harga. Tanpa paket harga, kamar belum bisa dipesan."
    note={<p className="muted">Harga untuk tanggal tertentu diatur di halaman <a href="#/harga">Harga dan stok</a>. Harga {hotel.pricesIncludeTax ? 'sudah' : 'belum'} termasuk pajak.</p>}
    head={<><th>Nama</th><th>Tipe kamar</th><th>Makan</th><th className="num">Harga dasar</th><th className="num">Dewasa tambahan</th><th className="num">Anak</th></>}
    row={(p) => <><td><b>{p.name}</b> <Off active={p.active} /></td><td>{typeName(p.roomTypeId)}</td><td>{mealText[p.mealPlan]}</td><td className="num">{money(p.basePrice)}</td><td className="num">{money(p.extraAdultPrice)}</td><td className="num">{money(p.extraChildPrice)}</td></>}
    form={(p) => <>{p ? <p className="muted">Tipe kamar: {typeName(p.roomTypeId)}. Booking lama tetap memakai harga lama.</p> : <Field label="Tipe kamar" wide><Select name="roomTypeId" options={(types.data ?? []).filter((t) => t.active).map((t) => [t.id, t.name])} /></Field>}
      <Field label="Nama"><input name="name" defaultValue={p?.name} placeholder="Misalnya Dengan sarapan" maxLength={200} required /></Field>{code(p?.code)}<Field label="Makan"><Select name="mealPlan" options={mealText} defaultValue={p?.mealPlan} /></Field>
      {amount('Harga dasar per malam', 'basePrice', p?.basePrice, true)}{amount('Tambahan per dewasa', 'extraAdultPrice', p?.extraAdultPrice, false)}{amount('Tambahan per anak', 'extraChildPrice', p?.extraChildPrice, false)}{activeBox(p, 'Paket yang nonaktif tidak dijual lagi')}</>}
    save={(v, p) => ({ ...(p ? { active: v.checked('active') } : { roomTypeId: v.text('roomTypeId') }), name: v.text('name'), code: v.text('code'), mealPlan: v.text('mealPlan'), basePrice: v.number('basePrice'), extraAdultPrice: v.number('extraAdultPrice'), extraChildPrice: v.number('extraChildPrice') })} />;
}

function Taxes() {
  const percent = (bp: number) => `${(bp / 100).toLocaleString('id-ID')}%`;
  return <Master<Tax> title="Pajak dan service" add="Tambah pungutan" path="taxes" empty="Belum ada pajak atau service charge."
    note={<p className="muted">Dihitung berurutan. Contoh yang umum: service 10%, lalu pajak hotel 10% dari harga ditambah service. Pastikan tarifnya sesuai aturan daerah Anda. Tagihan yang sudah tercatat tidak berubah.</p>}
    head={<><th className="num">Urutan</th><th>Nama</th><th className="num">Tarif</th><th>Dihitung dari</th><th>Berlaku untuk</th></>}
    row={(t) => <><td className="num">{t.position}</td><td><b>{t.name}</b> <Off active={t.active} /></td><td className="num">{percent(t.rateBp)}</td><td>{t.compound ? 'Harga + pungutan sebelumnya' : 'Harga saja'}</td><td>{[t.appliesTo.includes('room') && 'Kamar', t.appliesTo.includes('extra') && 'Layanan'].filter(Boolean).join(', ') || '-'}</td></>}
    form={(t) => <><Field label="Nama"><input name="name" defaultValue={t?.name} maxLength={100} required /></Field><Field label="Tarif (%)"><input name="rate" type="number" min={0} max={100} step={0.01} defaultValue={t && t.rateBp / 100} required /></Field>
      <Field label="Urutan"><input name="position" type="number" min={0} max={1000} defaultValue={t?.position ?? 1} required /></Field><Field label="Dihitung dari"><Select name="compound" options={{ tidak: 'Harga saja', ya: 'Harga + pungutan sebelumnya' }} defaultValue={t?.compound ? 'ya' : 'tidak'} /></Field>
      <Check name="room" label="Berlaku untuk kamar" defaultChecked={t?.appliesTo.includes('room') ?? true} /><Check name="extra" label="Berlaku untuk layanan lain" defaultChecked={t?.appliesTo.includes('extra') ?? true} />{activeBox(t)}</>}
    save={(v, t) => ({ name: v.text('name'), rateBp: Math.round(v.number('rate')! * 100), position: v.number('position'), compound: v.text('compound') === 'ya', appliesTo: [...(v.checked('room') ? ['room'] : []), ...(v.checked('extra') ? ['extra'] : [])], ...(t && { active: v.checked('active') }) })} />;
}

interface Member { id: string; userId: string; name: string; email: string; role: string }
function Staff() {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const state = useApi<Member[]>(`${base}/members`);
  const [open, setOpen] = useState<{ kind: 'invite' } | { kind: 'link'; email: string; token: string; expiresAt: string } | { kind: 'role' | 'remove'; m: Member }>();
  const close = () => setOpen(undefined);
  const owner = hotel.role === 'owner';
  const editable = (m: Member) => owner || !['owner', 'manager'].includes(m.role);
  const roles = (all: boolean) => Object.entries(roleText).filter(([r]) => (r === 'owner' ? owner && all : r === 'manager' ? owner : true));
  return <Section title="Staf" count={state.data?.length} actions={<button className="btn primary" onClick={() => setOpen({ kind: 'invite' })}>Undang staf</button>}>
    <Loaded state={state}>{(list) => <div className="scroll"><table><thead><tr><th>Nama</th><th>Email</th><th>Peran</th><th /></tr></thead><tbody>{list.map((m) => <tr key={m.id}><td><b>{m.name}</b></td><td>{m.email}</td><td>{roleText[m.role]}</td><td>{editable(m) && <span className="actions">{m.role !== 'owner' && <button className="link" onClick={() => setOpen({ kind: 'role', m })}>Ubah peran</button>}<button className="link" onClick={() => setOpen({ kind: 'remove', m })}>Cabut akses</button></span>}</td></tr>)}</tbody></table></div>}</Loaded>
    <dl className="facts"><div><dt>Pemilik</dt><dd>Semua hotel dalam perusahaan</dd></div><div><dt>Manajer</dt><dd>Semua hal di hotel ini, kecuali mengatur pemilik dan manajer</dd></div><div><dt>Resepsionis</dt><dd>Reservasi, check-in dan check-out, pembayaran, tutup kamar rusak</dd></div><div><dt>Keuangan</dt><dd>Melihat reservasi, mengurus tagihan dan invoice</dd></div><div><dt>Housekeeping</dt><dd>Status kamar saja, tanpa data tamu</dd></div></dl>
    {open?.kind === 'invite' && <Dialog title="Undang staf" onClose={close}><Form submit="Buat undangan" onSubmit={async (v) => { const i = await api('POST', `${base}/invitations`, { email: v.text('email'), role: v.text('role') }); setOpen({ kind: 'link', ...i }); }}><Field label="Email"><input name="email" type="email" required /></Field><Field label="Peran"><Select name="role" options={roles(true)} defaultValue="receptionist" /></Field></Form></Dialog>}
    {open?.kind === 'link' && <Dialog title="Undangan siap dikirim" onClose={close}><p>Kirim tautan ini ke <b>{open.email}</b>. Berlaku sampai {dateTime(open.expiresAt)} dan hanya bisa dipakai sekali.</p><CopyBox text={`${location.origin}/#/undangan/${open.token}`} /><Note>Tautan tidak bisa ditampilkan lagi setelah kotak ini ditutup.</Note><div className="form-foot"><button className="btn primary" onClick={close}>Selesai</button></div></Dialog>}
    {open?.kind === 'role' && <Dialog title={`Peran ${open.m.name}`} onClose={close}><Form submit="Simpan" onSubmit={async (v) => { await api('PATCH', `${base}/members/${open.m.id}`, { role: v.text('role') }); close(); toast('Peran berubah'); void state.reload(); }}><Field label="Peran" wide><Select name="role" options={roles(false)} defaultValue={open.m.role} /></Field></Form></Dialog>}
    {open?.kind === 'remove' && <Dialog title={`Cabut akses ${open.m.name}?`} onClose={close}><Form danger submit="Cabut akses" onSubmit={async () => { await api('DELETE', `${base}/members/${open.m.id}`); close(); toast('Akses dicabut'); void state.reload(); }}><p>{open.m.role === 'owner' ? 'Pemilik ini langsung kehilangan akses ke semua hotel dalam perusahaan.' : 'Staf ini langsung tidak bisa membuka hotel ini.'}</p></Form></Dialog>}
  </Section>;
}

const actions: Record<string, string> = {
  'property.update': 'Mengubah data hotel', 'tax.create': 'Menambah pajak', 'tax.update': 'Mengubah pajak', 'member.invite': 'Mengundang staf', 'member.update': 'Mengubah peran staf', 'member.remove': 'Mencabut akses staf',
  'room_type.create': 'Menambah tipe kamar', 'room_type.update': 'Mengubah tipe kamar', 'room.create': 'Menambah kamar', 'room.update': 'Mengubah kamar', 'room.block': 'Menutup kamar', 'room.unblock': 'Membuka kamar', 'room.housekeeping': 'Mengubah kebersihan kamar', 'housekeeping.assign': 'Membagi tugas kebersihan', 'damage.report': 'Melaporkan kerusakan', 'damage.resolve': 'Menandai kerusakan selesai', 'damage.reopen': 'Membuka lagi laporan kerusakan',
  'rate_plan.create': 'Menambah paket harga', 'rate_plan.update': 'Mengubah paket harga', 'rate.update': 'Mengubah harga per tanggal',
  'reservation.create': 'Membuat reservasi', 'reservation.update': 'Mengubah data reservasi', 'reservation.cancel': 'Membatalkan reservasi', 'reservation.no_show': 'Menandai tidak datang', 'reservation.change_stay': 'Mengubah tanggal menginap', 'reservation.assign_room': 'Memilih kamar', 'reservation.unassign_room': 'Melepas nomor kamar', 'reservation.check_in': 'Check-in', 'reservation.check_out': 'Check-out',
  'folio.charge': 'Menambah biaya', 'folio.payment': 'Mencatat pembayaran', 'folio.refund': 'Mengembalikan uang', 'folio.void': 'Membatalkan baris tagihan', 'listing.update': 'Mengubah profil situs pesan', 'facilities.update': 'Mengubah fasilitas', 'listing.photo_add': 'Menambah foto', 'listing.photo_remove': 'Menghapus foto', 'invoice.issue': 'Menerbitkan invoice', 'invoice.void': 'Membatalkan invoice', night_audit: 'Menutup hari',
};
interface LogRow { id: number; action: string; entityId: string | null; createdAt: string; userName: string | null; details: Record<string, unknown> }
function Log() {
  const { base, hotel, money } = useHotel();
  const [pages, setPages] = useState<number[]>([]);
  const state = useApi<LogRow[]>(`${base}/audit-log`, { beforeId: pages.at(-1), limit: 50 });
  const detail = ({ details: d }: LogRow) => [d.code ?? d.number ?? d.room ?? d.name ?? d.email, typeof d.amount === 'number' && money(d.amount), d.reason].filter(Boolean).join(', ');
  return <Section title="Riwayat perubahan"><Loaded state={state}>{(rows) => <>{rows.length ? <div className="scroll"><table><thead><tr><th>Waktu</th><th>Oleh</th><th>Tindakan</th><th>Rincian</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{dateTime(r.createdAt, hotel.timezone)}</td><td>{r.userName ?? (/^reservation\.(create|cancel)$/.test(r.action) ? 'Tamu (situs pesan)' : '-')}</td>
    <td>{/^(reservation|folio\.(charge|payment|refund|void)|invoice)/.test(r.action) && r.entityId ? <a href={`#/reservasi/${r.entityId}`}>{actions[r.action] ?? r.action}</a> : actions[r.action] ?? r.action}</td><td>{detail(r)}</td></tr>)}</tbody></table></div> : <Empty>Tidak ada catatan lagi.</Empty>}
    <div className="pager"><button className="btn" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>Lebih baru</button><button className="btn" disabled={rows.length < 50} onClick={() => setPages([...pages, rows.at(-1)!.id])}>Lebih lama</button></div></>}</Loaded></Section>;
}
