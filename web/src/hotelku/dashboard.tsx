import type { ReactNode } from 'react';
import { useApi } from '../api.ts';
import { addDays, dayMonth, number, weekday } from '../format.ts';
import { Loaded, Section } from '../ui.tsx';
import { useHotel, type RoomType, type StayRow } from './hotel.ts';
import { Icon, type IconName } from './icons.tsx';
import type { HkRoom } from './rooms.tsx';

interface Day { date: string; rooms: { total: number; sold: number; blocked: number }; arrivals: StayRow[]; lateArrivals: StayRow[]; departures: StayRow[]; overdueDepartures: StayRow[]; inHouse: StayRow[] }
interface Stock { roomTypeId: string; date: string; total: number; sold: number; blocked: number; available: number }
interface Revenue { room: number; other: number; total: number }

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
export function greeting(timeZone: string): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(new Date()));
  return hour >= 4 && hour < 11 ? 'Selamat pagi' : hour >= 11 && hour < 15 ? 'Selamat siang' : hour >= 15 && hour < 19 ? 'Selamat sore' : 'Selamat malam';
}

export const Stat = ({ icon, tone, label, value, sub }: { icon: IconName; tone: string; label: string; value: ReactNode; sub: ReactNode }) =>
  <div className="stat"><span className={`stat-icon ${tone}`}><Icon name={icon} /></span><div><span>{label}</span><strong>{value}</strong><small>{sub}</small></div></div>;

/** Lingkaran bersegmen; jeda tipis antarsegmen supaya warna tidak menyatu. */
function Ring({ parts, label, sub }: { parts: { value: number; color: string }[]; label: string; sub: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0), used = parts.filter((p) => p.value > 0), gap = used.length > 1 ? 0.8 : 0;
  let at = 0;
  return <svg className="ring" viewBox="0 0 120 120" role="img" aria-label={`${label} ${sub}`}>
    <circle cx="60" cy="60" r="48" className="track" />
    {used.map((p) => { const size = (p.value / total) * 100, start = at; at += size; return <circle key={p.color} cx="60" cy="60" r="48" pathLength="100" className={p.color} strokeDasharray={`${size - gap} ${100 - size + gap}`} strokeDashoffset={-start} transform="rotate(-90 60 60)" />; })}
    <text x="60" y="62">{label}</text><text x="60" y="78" className="ring-sub">{sub}</text></svg>;
}

/** Ringkasan hari ini. Semua angka dihitung dari data hotel; tidak ada yang dikarang bila datanya kosong. */
export function Dashboard({ t }: { t: Day }) {
  const { base, can, money } = useHotel();
  const stock = useApi<Stock[]>(`${base}/inventory`, { from: t.date, to: addDays(t.date, 7) });
  const types = useApi<RoomType[]>(`${base}/room-types`);
  const rooms = useApi<HkRoom[]>(`${base}/housekeeping`);
  const revenue = useApi<Revenue>(can('reports:read') ? `${base}/revenue` : null, { from: `${t.date.slice(0, 7)}-01`, to: addDays(t.date, 1) });
  const tasks = useApi<{ openReports: number }>(can('housekeeping:write') ? `${base}/housekeeping/tasks` : null);
  const staying = t.inHouse.length + t.departures.length + t.overdueDepartures.length;
  const people = [...t.inHouse, ...t.departures, ...t.overdueDepartures].reduce((s, r) => s + r.adults + r.children, 0);
  const dirty = rooms.data?.filter((r) => r.housekeepingStatus === 'dirty' && !r.blocked).length;
  const free = t.rooms.total - t.rooms.sold - t.rooms.blocked;
  const unassigned = [...t.arrivals, ...t.lateArrivals].filter((r) => !r.roomNumber).length;
  const todo: [string, number, string][] = [
    ['Terlambat pulang', t.overdueDepartures.length, '#/kalender'], ['Belum datang dari hari sebelumnya', t.lateArrivals.length, '#/kalender'],
    ['Belum dapat nomor kamar', unassigned, '#/kalender'], ['Kamar perlu dibersihkan', dirty ?? 0, can('housekeeping:write') ? '#/housekeeping' : '#/kamar'],
    ...(tasks.data ? [['Kerusakan belum diperbaiki', tasks.data.openReports, '#/housekeeping/kerusakan'] as [string, number, string]] : []),
  ];
  return <>
    <div className="stats">
      <Stat icon="arrive" tone="c1" label="Akan datang" value={number(t.arrivals.length)} sub="kamar, hari ini" />
      <Stat icon="leave" tone="c2" label="Akan pulang" value={number(t.departures.length)} sub="kamar, hari ini" />
      <Stat icon="room" tone="c3" label="Sedang menginap" value={number(staying)} sub={`kamar, ${number(people)} tamu`} />
      <Stat icon="clean" tone="c4" label="Perlu dibersihkan" value={dirty === undefined ? '–' : number(dirty)} sub="kamar" />
      {can('reports:read') ? <Stat icon="money" tone="c2" label="Pendapatan bulan ini" value={revenue.data ? <span className="fit">{money(revenue.data.total)}</span> : '–'} sub={revenue.error ? 'tidak bisa dimuat' : 'sebelum pajak, yang sudah tertagih'} />
        : <Stat icon="calendar" tone="c2" label="Kamar kosong" value={number(free)} sub="malam ini" />}
    </div>
    <div className="panels">
      <Section title="Status kamar"><Loaded state={rooms}>{(list) => {
        const kinds: [string, string, number][] = [
          ['Terisi', 's1', list.filter((r) => r.occupied && !r.blocked).length], ['Kosong, belum bersih', 's2', list.filter((r) => !r.occupied && !r.blocked && r.housekeepingStatus === 'dirty').length],
          ['Kosong, siap dipakai', 's3', list.filter((r) => !r.occupied && !r.blocked && r.housekeepingStatus !== 'dirty').length], ['Ditutup', 's4', list.filter((r) => r.blocked).length],
        ];
        return <div className="donut"><Ring parts={kinds.map(([, color, value]) => ({ color, value }))} label={number(list.length)} sub="kamar" />
          <ul>{kinds.map(([name, c, n]) => <li key={name}><i className={c} />{name}<b>{n}</b></li>)}</ul></div>;
      }}</Loaded></Section>
      <Section title="Hunian 7 hari ke depan"><Loaded state={stock}>{(rows) => {
        const days = Array.from({ length: 7 }, (_, i) => addDays(t.date, i)).map((d) => { const own = rows.filter((r) => r.date === d); return { d, sold: own.reduce((s, r) => s + r.sold, 0), total: own.reduce((s, r) => s + r.total, 0) }; });
        return <div className="columns">{days.map(({ d, sold, total }, i) => <div key={d} title={`${dayMonth(d)}: ${sold} dari ${total} kamar terjual`}>
          <b>{pct(sold, total)}%</b><div><i className={i ? '' : 'now-bar'} style={{ height: `${Math.min(100, pct(sold, total))}%` }} /></div><span>{weekday(d)}</span><small>{Number(d.slice(8))}</small></div>)}<p><i className="now-bar" />Malam ini</p></div>;
      }}</Loaded></Section>
      <Section title="Hunian malam ini"><div className="tonight"><Ring parts={[{ color: 's1', value: Math.min(t.rooms.sold, t.rooms.total) }, { color: 'rest', value: Math.max(0, t.rooms.total - t.rooms.sold) }]} label={`${pct(t.rooms.sold, t.rooms.total)}%`} sub={`${t.rooms.sold} dari ${t.rooms.total}`} />
        <p>{free < 0 ? <><b>{number(-free)}</b> kamar kurang (overbooking)</> : <><b>{number(free)}</b> kamar masih bisa dijual</>}</p></div></Section>
      <Section title="Stok per tipe kamar, malam ini"><Loaded state={stock}>{(rows) => <Loaded state={types}>{(all) => {
        const tonight = all.map((x) => ({ x, s: rows.find((r) => r.roomTypeId === x.id && r.date === t.date) })).filter(({ s }) => s && (s.total || s.sold));
        return tonight.length ? <div className="scroll"><table><thead><tr><th>Tipe</th><th className="num">Kamar</th><th className="num">Terjual</th><th className="num">Ditutup</th><th className="num">Kosong</th><th className="num">Hunian</th></tr></thead>
          <tbody>{tonight.map(({ x, s }) => <tr key={x.id}><td>{x.name}</td><td className="num">{s!.total}</td><td className="num">{s!.sold}</td><td className="num">{s!.blocked}</td><td className="num">{s!.available}</td><td className="num"><b>{pct(s!.sold, s!.total)}%</b></td></tr>)}</tbody></table></div> : <p className="empty">Belum ada kamar.</p>;
      }}</Loaded>}</Loaded></Section>
      <Section title="Perlu ditindak"><ul className="todo">{todo.map(([name, n, href]) => <li key={name} className={n ? 'on' : ''}><a href={href}>{name}</a><b>{n}</b></li>)}</ul><a className="btn primary" href="#/kalender">Buka kalender</a></Section>
    </div>
  </>;
}
