import { useEffect, useRef, useState } from 'react';
import { api, errorText, useApi } from '../api.ts';
import { dateLong, dateTime } from '../format.ts';
import { Badge, Dialog, Empty, Field, Form, Loaded, Note, Page, Select, useAction, useToast } from '../ui.tsx';
import { useHotel } from './hotel.ts';
import { Icon } from './icons.tsx';
import { shrink } from './image.ts';

interface TaskRoom {
  id: string; number: string; floor: string | null; roomTypeName: string; housekeepingStatus: string; blocked: boolean; occupied: boolean; departingToday: boolean; arrivingToday: boolean;
  state: 'todo' | 'waiting' | 'doing' | 'done' | null; assignedTo: string | null; assignedName: string | null; startedAt: string | null; finishedAt: string | null; finishedByName: string | null; openReports: number;
}
interface Person { id: string; name: string }
interface Tasks { date: string; userId: string; staff: Person[]; openReports: number; rooms: TaskRoom[] }
interface Report { id: string; roomId: string | null; place: string; category: string; note: string | null; createdAt: string; reportedByName: string | null; resolvedAt: string | null; resolvedByName: string | null; photoIds: string[] }

const REFRESH = 20; // detik
const categories: Record<string, string> = { ac: 'AC', lampu: 'Lampu, listrik', air: 'Air, kamar mandi', tv: 'TV, Wi-Fi', pintu: 'Pintu, kunci', perabot: 'Perabot', lainnya: 'Lainnya' };
const photoSize = { image: 250_000, thumb: 30_000, count: 3 };
/** Yang sedang dikerjakan dulu, lalu kamar yang ditunggu tamu. */
const urgent = (r: TaskRoom) => (r.state === 'doing' ? 0 : r.state === 'waiting' ? 3 : r.arrivingToday ? 1 : 2);
const sorted = (rooms: TaskRoom[]) => [...rooms].sort((a, b) => urgent(a) - urgent(b) || a.number.localeCompare(b.number, 'id', { numeric: true }));

/** Dibuka petugas dari HP: tombol besar, hampir tanpa ketikan, dan menyegar sendiri. */
export function HousekeepingPage({ tab }: { tab: string }) {
  const { base, can } = useHotel();
  const state = useApi<Tasks>(`${base}/housekeeping/tasks`, undefined, REFRESH);
  const [report, setReport] = useState<{ room?: TaskRoom }>();
  const manage = can('housekeeping:manage'), damage = tab === 'kerusakan';
  return <Page title="Housekeeping" sub={state.data && dateLong(state.data.date)} actions={<button className="btn" onClick={() => setReport({})}><Icon name="wrench" />Lapor kerusakan</button>}>
    <div className="tabs">{[['', 'Tugas'], ['kerusakan', 'Kerusakan']].map(([path, name]) => <a key={path} href={`#/housekeeping${path && `/${path}`}`} aria-current={damage === !!path ? 'page' : undefined}>{name}{!!path && !!state.data?.openReports && <span className="count">{state.data.openReports}</span>}</a>)}</div>
    {damage ? <Reports key={String(!!report)} manage={manage} changed={state.reload} /> : <Loaded state={state}>{(d) => (manage ? <Manager d={d} reload={state.reload} report={(room) => setReport({ room })} /> : <Mine d={d} reload={state.reload} report={(room) => setReport({ room })} />)}</Loaded>}
    {report && state.data && <ReportDialog rooms={state.data.rooms} room={report.room} onClose={() => setReport(undefined)} sent={() => { setReport(undefined); void state.reload(); }} />}
  </Page>;
}

interface CardProps { r: TaskRoom; d: Tasks; manage: boolean; reload: () => Promise<void>; report: (r: TaskRoom) => void }
function Card({ r, d, manage, reload, report }: CardProps) {
  const { base, hotel } = useHotel();
  const { busy, run } = useAction();
  const move = (state: string, done?: string) => run(async () => { try { await api('PUT', `${base}/housekeeping/tasks/${r.id}`, { state }); } finally { await reload(); } }, done);
  const mark = (status: string, done: string) => run(async () => { await api('PUT', `${base}/rooms/${r.id}/housekeeping-status`, { status }); await reload(); }, done);
  const assign = (userId: string) => run(async () => { await api('PUT', `${base}/housekeeping/assignments`, { assignments: [{ roomId: r.id, userId: userId || null }] }); await reload(); }, 'Tugas dibagikan');
  const time = (iso: string) => new Intl.DateTimeFormat('id-ID', { timeStyle: 'short', timeZone: hotel.timezone }).format(new Date(iso));
  const people: [string, string][] = [['', 'Belum dibagi'], ...d.staff.map((s): [string, string] => [s.id, s.name])];
  if (r.assignedTo && !d.staff.some((s) => s.id === r.assignedTo)) people.push([r.assignedTo, r.assignedName!]);
  return <li className={`task t-${r.state}`}>
    <div className="task-head"><b>{r.number}</b><span>{r.roomTypeName}{r.floor && `, lantai ${r.floor}`}</span></div>
    <div className="tags">{r.arrivingToday && r.state !== 'done' && <Badge tone="cancelled">Ditunggu tamu hari ini</Badge>}
      {r.occupied && <Badge tone="none">{r.departingToday ? 'Tamu pulang hari ini' : 'Tamu masih menginap'}</Badge>}{r.blocked && <Badge tone="none">Ditutup</Badge>}
      {r.state === 'doing' && <Badge tone="confirmed">Dikerjakan sejak {time(r.startedAt!)}</Badge>}
      {r.state === 'done' && <Badge tone={r.housekeepingStatus}>{r.housekeepingStatus === 'inspected' ? 'Siap, sudah dicek' : 'Bersih'}{r.finishedAt && `, ${time(r.finishedAt)}`}</Badge>}
      {r.openReports > 0 && <Badge tone="dirty">{r.openReports} kerusakan</Badge>}</div>
    {r.state === 'waiting' && <p className="muted">Mulai setelah tamu check-out.</p>}
    {manage && (r.state === 'done' ? <p className="muted">Oleh {r.finishedByName ?? '-'}</p> : <Select aria-label={`Petugas kamar ${r.number}`} value={r.assignedTo ?? ''} disabled={busy} options={people} onChange={(e) => void assign(e.target.value)} />)}
    <div className="task-actions">
      {r.state === 'todo' && <button className={manage ? 'btn' : 'btn primary'} disabled={busy} onClick={() => move('doing')}>{manage || r.assignedTo ? 'Mulai' : 'Ambil dan mulai'}</button>}
      {r.state === 'doing' && <button className="btn primary" disabled={busy} onClick={() => move('done', `Kamar ${r.number} selesai`)}>Selesai, sudah bersih</button>}
      {r.state === 'done' && manage && r.housekeepingStatus !== 'inspected' && <button className="btn" disabled={busy} onClick={() => mark('inspected', `Kamar ${r.number} siap`)}>Sudah dicek</button>}
    </div>
    <div className="task-links">{(r.state === 'doing' || r.state === 'done') && <button className="link" disabled={busy} onClick={() => move('todo')}>{r.state === 'doing' ? 'Batal mulai' : 'Belum bersih, ulangi'}</button>}
      <button className="link push" onClick={() => report(r)}>Lapor kerusakan</button></div>
  </li>;
}
const Cards = ({ rooms, ...rest }: { rooms: TaskRoom[] } & Omit<CardProps, 'r'>) => <ul className="tasks">{sorted(rooms).map((r) => <Card key={r.id} r={r} {...rest} />)}</ul>;

type ListProps = Omit<CardProps, 'r' | 'manage'>;
function Mine(p: ListProps) {
  const active = p.d.rooms.filter((r) => r.state && r.state !== 'done'), mine = p.d.rooms.filter((r) => r.state && r.assignedTo === p.d.userId);
  const left = mine.filter((r) => r.state !== 'done'), done = mine.filter((r) => r.state === 'done'), free = active.filter((r) => !r.assignedTo), others = active.filter((r) => r.assignedTo && r.assignedTo !== p.d.userId);
  return <>
    <Progress done={done.length} total={mine.length} />
    <h2 className="task-title">Tugas saya</h2>{left.length ? <Cards rooms={left} manage={false} {...p} /> : <Empty>{mine.length ? 'Semua tugas Anda selesai.' : free.length ? 'Belum ada kamar yang dibagikan ke Anda. Ambil dari daftar di bawah.' : 'Belum ada kamar yang perlu dibersihkan.'}</Empty>}
    {free.length > 0 && <><h2 className="task-title">Belum dibagi<span className="count">{free.length}</span></h2><Cards rooms={free} manage={false} {...p} /></>}
    {done.length > 0 && <details className="task-title"><summary>Sudah selesai ({done.length})</summary><Cards rooms={done} manage={false} {...p} /></details>}
    {others.length > 0 && <p className="fine">{others.length} kamar lain dikerjakan petugas lain.</p>}
  </>;
}
const Progress = ({ done, total }: { done: number; total: number }) => (total ? <div className="task-progress"><progress max={total} value={done} aria-label="Tugas selesai" /><b>{done} dari {total} selesai</b></div> : null);

function Manager(p: ListProps) {
  const { d, reload } = p;
  const { base } = useHotel();
  const toast = useToast();
  const [open, setOpen] = useState<'split' | 'add'>();
  const [person, setPerson] = useState('');
  const all = d.rooms.filter((r) => r.state), done = all.filter((r) => r.state === 'done');
  const free = all.filter((r) => r.state !== 'done' && !r.assignedTo), idle = d.rooms.filter((r) => !r.state);
  const names = new Map(d.staff.map((s) => [s.id, s.name])); for (const r of all) if (r.assignedTo) names.set(r.assignedTo, r.assignedName!);
  const picked = names.has(person) || person === 'none' ? person : '';
  const shown = all.filter((r) => !picked || (picked === 'none' ? free.includes(r) : r.assignedTo === picked)), active = shown.filter((r) => r.state !== 'done'), ready = shown.filter((r) => r.state === 'done');
  const save = async (assignments: { roomId: string; userId: string }[], text: string) => { await api('PUT', `${base}/housekeeping/assignments`, { assignments }); setOpen(undefined); toast(text); await reload(); };
  /** Kamar bernomor dekat jatuh ke orang yang sama; yang tugasnya masih sedikit mendapat lebih banyak. */
  const split = (ids: string[]) => {
    const load = new Map(ids.map((u) => [u, all.filter((r) => r.assignedTo === u && r.state !== 'done').length])), quota = new Map(ids.map((u) => [u, 0]));
    for (let i = 0; i < free.length; i++) { const u = ids.reduce((a, b) => (load.get(b)! < load.get(a)! ? b : a)); load.set(u, load.get(u)! + 1); quota.set(u, quota.get(u)! + 1); }
    const queue = ids.flatMap((u) => Array<string>(quota.get(u)!).fill(u));
    return [...free].sort((a, b) => a.number.localeCompare(b.number, 'id', { numeric: true })).map((r, i) => ({ roomId: r.id, userId: queue[i]! }));
  };
  return <>
    <Progress done={done.length} total={all.length} />
    {!d.staff.length && <Note tone="warn">Belum ada staf dengan peran Housekeeping. Owner atau Admin bisa mengundangnya di Pengaturan, tab Pengguna.</Note>}
    <div className="actions task-tools">{free.length > 0 && d.staff.length > 0 && <button className="btn primary" onClick={() => setOpen('split')}>Bagi rata {free.length} kamar</button>}
      {idle.length > 0 && d.staff.length > 0 && <button className="btn" onClick={() => setOpen('add')}>Tambah tugas kamar lain</button>}</div>
    {all.length > 0 && <div className="chips">{[['', 'Semua', all] as const, ['none', 'Belum dibagi', free] as const, ...[...names].map(([id, name]) => [id, name, all.filter((r) => r.assignedTo === id)] as const)].map(([id, name, rooms]) => <button key={id} className={id === picked ? 'chip on' : 'chip'} aria-pressed={id === picked} onClick={() => setPerson(id)}>{name} <b>{id === 'none' ? rooms.length : `${rooms.filter((r) => r.state === 'done').length}/${rooms.length}`}</b></button>)}</div>}
    {active.length ? <Cards rooms={active} manage {...p} /> : <Empty>{all.length ? 'Tidak ada tugas yang tersisa di kelompok ini.' : 'Belum ada kamar yang perlu dibersihkan hari ini.'}</Empty>}
    {ready.length > 0 && <><h2 className="task-title">Sudah selesai<span className="count">{ready.length}</span></h2><Cards rooms={ready} manage {...p} /></>}
    {open === 'split' && <Dialog title="Bagi rata" onClose={() => setOpen(undefined)}><Form submit="Bagikan" onSubmit={async (v) => { const ids = v.all('staff'); if (ids.length) await save(split(ids), `${free.length} kamar dibagikan`); }}>
      <p>{free.length} kamar yang belum dibagi akan dibagikan ke petugas yang masuk hari ini.</p><div className="field wide">{d.staff.map((s) => <label key={s.id} className="check"><input type="checkbox" name="staff" value={s.id} defaultChecked /><span>{s.name}</span></label>)}</div></Form></Dialog>}
    {open === 'add' && <Dialog title="Tambah tugas kamar lain" onClose={() => setOpen(undefined)}><Form submit="Tambah" onSubmit={(v) => save([{ roomId: v.text('room')!, userId: v.text('user')! }], 'Tugas ditambahkan')}>
      <Field label="Kamar"><Select name="room" options={idle.map((r) => [r.id, `${r.number}, ${r.roomTypeName}`])} /></Field><Field label="Petugas"><Select name="user" options={d.staff.map((s) => [s.id, s.name])} /></Field></Form></Dialog>}
  </>;
}

// ---------- Foto ----------
/** Digambar di canvas: aturan keamanan situs melarang alamat gambar sementara, dan fotonya hanya boleh dibaca staf yang masuk. */
export function Picture({ type, data, label }: { type: string; data?: string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!data) return;
    let live = true;
    void createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type })).then((bitmap) => {
      const canvas = ref.current;
      if (live && canvas) { canvas.width = bitmap.width; canvas.height = bitmap.height; canvas.getContext('2d')!.drawImage(bitmap, 0, 0); }
      bitmap.close();
    }, () => {});
    return () => { live = false; };
  }, [type, data]);
  return <canvas ref={ref} role="img" aria-label={label} width={4} height={3} />;
}
function StoredPhoto({ id, size, label }: { id: string; size: 'thumb' | 'full'; label: string }) {
  const { base } = useHotel();
  const { data } = useApi<{ contentType: string; data: string }>(`${base}/damage-photos/${id}`, { size });
  return <Picture type={data?.contentType ?? ''} data={data?.data} label={label} />;
}

// ---------- Kerusakan ----------
function Reports({ manage, changed }: { manage: boolean; changed: () => Promise<void> }) {
  const { base, hotel, can } = useHotel();
  const { busy, run } = useAction();
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const state = useApi<Report[]>(`${base}/damage-reports`, { status }, REFRESH);
  const [photo, setPhoto] = useState<{ id: string; label: string }>();
  const resolve = (r: Report, resolved: boolean) => run(async () => { await api('PUT', `${base}/damage-reports/${r.id}`, { resolved }); await Promise.all([state.reload(), changed()]); }, resolved ? 'Ditandai sudah diperbaiki' : 'Laporan dibuka lagi');
  return <><div className="chips task-tools">{([['open', 'Belum diperbaiki'], ['resolved', 'Sudah diperbaiki']] as const).map(([s, name]) => <button key={s} className={s === status ? 'chip on' : 'chip'} aria-pressed={s === status} onClick={() => setStatus(s)}>{name}</button>)}</div>
    <Loaded state={state}>{(list) => (list.length ? <ul className="tasks">{list.map((r) => { const label = `${r.roomId ? `Kamar ${r.place}` : r.place}, ${categories[r.category] ?? r.category}`; return <li key={r.id} className="task">
      <div className="task-head"><b className={r.roomId ? '' : 'place'}>{r.place}</b><span>{categories[r.category] ?? r.category}</span></div>
      {r.note && <p>{r.note}</p>}
      {r.photoIds.length > 0 && <div className="shots">{r.photoIds.map((id, i) => <button key={id} aria-label={`Perbesar foto ${i + 1}, ${label}`} onClick={() => setPhoto({ id, label })}><StoredPhoto id={id} size="thumb" label={`${label}, foto ${i + 1}`} /></button>)}</div>}
      <p className="fine">Dilaporkan {r.reportedByName ?? '-'}, {dateTime(r.createdAt, hotel.timezone)}{r.resolvedAt && <><br />Diperbaiki, ditandai {r.resolvedByName ?? '-'}, {dateTime(r.resolvedAt, hotel.timezone)}</>}</p>
      {manage && <div className="task-actions"><button className="btn" disabled={busy} onClick={() => resolve(r, !r.resolvedAt)}>{r.resolvedAt ? 'Buka lagi' : 'Sudah diperbaiki'}</button></div>}
      {!r.resolvedAt && r.roomId && can('rooms:block') && <div className="task-links"><a href="#/kamar">Tutup kamar di menu Kamar</a></div>}</li>; })}</ul>
      : <Empty>{status === 'open' ? 'Tidak ada kerusakan yang menunggu perbaikan.' : 'Belum ada laporan yang selesai.'}</Empty>)}</Loaded>
    {photo && <Dialog title={photo.label} onClose={() => setPhoto(undefined)}><div className="shot-full"><StoredPhoto id={photo.id} size="full" label={photo.label} /></div></Dialog>}</>;
}

function ReportDialog({ rooms, room, onClose, sent }: { rooms: TaskRoom[]; room?: TaskRoom; onClose: () => void; sent: () => void }) {
  const { base } = useHotel();
  const toast = useToast();
  const [place, setPlace] = useState(room?.id ?? '');
  const [photos, setPhotos] = useState<{ image: string; thumb: string }[]>([]);
  const [reading, setReading] = useState(false);
  // Isi yang sama dikirim ulang dengan kunci yang sama, jadi sinyal putus tidak membuat laporan ganda.
  const last = useRef({ body: '', key: '' });
  const add = async (files: File[]) => {
    setReading(true);
    try { for (const f of files) { const p = { image: await shrink(f, 1280, photoSize.image), thumb: await shrink(f, 360, photoSize.thumb) }; setPhotos((x) => [...x, p].slice(0, photoSize.count)); } }
    catch (e) { toast(e instanceof Error ? e.message : errorText(e), true); }
    setReading(false);
  };
  const type = (data: string) => (data.startsWith('/9j/') ? 'image/jpeg' : 'image/webp');
  return <Dialog title={room ? `Kerusakan di kamar ${room.number}` : 'Lapor kerusakan'} onClose={onClose}><Form submit="Kirim laporan" disabled={reading} onSubmit={async (v) => {
    const body = { ...(place === 'umum' ? { place: v.text('place') } : { roomId: place }), category: v.text('category'), note: v.text('note'), photos };
    const text = JSON.stringify(body);
    if (last.current.body !== text) last.current = { body: text, key: crypto.randomUUID() };
    await api('POST', `${base}/damage-reports`, body, { idempotencyKey: last.current.key });
    toast('Laporan terkirim'); sent();
  }}>
    {!room && <Field label="Di mana?" wide><Select value={place} required onChange={(e) => setPlace(e.target.value)} options={[['', 'Pilih kamar'], ['umum', 'Area umum (lobi, koridor, dan lainnya)'], ...rooms.map((r): [string, string] => [r.id, `Kamar ${r.number}`])]} /></Field>}
    {place === 'umum' && <Field label="Nama tempat" wide><input name="place" maxLength={80} placeholder="Misalnya lobi" required /></Field>}
    <fieldset className="field wide"><legend>Apa yang rusak?</legend><div className="days kinds">{Object.entries(categories).map(([k, name]) => <label key={k}><input type="radio" name="category" value={k} required /><span>{name}</span></label>)}</div></fieldset>
    <div className="field wide"><span>Foto</span><div className="shots">{photos.map((p, i) => <button key={p.thumb.slice(-40) + i} type="button" aria-label={`Hapus foto ${i + 1}`} onClick={() => setPhotos(photos.filter((x) => x !== p))}><Picture type={type(p.thumb)} data={p.thumb} label={`Foto ${i + 1}`} /><small>Hapus</small></button>)}
      {photos.length < photoSize.count && <label className="photo-add"><input type="file" accept="image/*" capture="environment" disabled={reading} onChange={(e) => { const files = [...e.target.files ?? []]; e.target.value = ''; if (files.length) void add(files); }} /><span><Icon name="camera" />{reading ? 'Memproses…' : 'Ambil foto'}</span></label>}</div></div>
    <Field label="Catatan (boleh kosong)" wide><textarea name="note" rows={2} maxLength={500} /></Field>
  </Form></Dialog>;
}
