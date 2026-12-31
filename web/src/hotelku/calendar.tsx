import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { addDays, dateShort, dates, dayMonth, daysBetween, isWeekend, statusText, weekday } from '../format.ts';
import { Dialog, Empty, Form, go, Loaded, Page, Section, useToast } from '../ui.tsx';
import { useHotel, type RoomType, type StayRow } from './hotel.ts';
import { StayTable } from './today.tsx';

interface Occupancy { roomId: string; from: string; to: string; blockReason: string | null; reservationId: string | null; status: string | null; guestName: string | null }
interface Calendar { rooms: { id: string; number: string; roomTypeId: string }[]; occupancies: Occupancy[]; unassigned: StayRow[] }
const DAYS = 14;

export function DateNav({ from, setFrom, today, step = DAYS }: { from: string; setFrom: (d: string) => void; today: string; step?: number }) {
  return <div className="date-nav"><button className="btn" aria-label="Lebih awal" onClick={() => setFrom(addDays(from, -step))}>‹</button>
    <input type="date" aria-label="Mulai tanggal" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
    <button className="btn" aria-label="Lebih akhir" onClick={() => setFrom(addDays(from, step))}>›</button><button className="btn" onClick={() => setFrom(today)}>Hari ini</button></div>;
}
export function CalendarPage() {
  const { base, hotel, can } = useHotel();
  const toast = useToast();
  const [from, setFrom] = useState(addDays(hotel.today, -1));
  const to = addDays(from, DAYS);
  const state = useApi<Calendar>(`${base}/calendar`, { from, to });
  const types = useApi<RoomType[]>(`${base}/room-types`);
  const [block, setBlock] = useState<Occupancy & { number: string }>();
  const days = dates(from, DAYS);
  /** Tiap hari dua kolom: batang mulai siang hari datang dan berakhir siang hari pulang. */
  const bar = (o: Occupancy) => {
    const a = daysBetween(from, o.from) * 2 + 2, b = daysBetween(from, o.to) * 2 + 2;
    return { gridColumn: `${Math.max(1, a)} / ${Math.min(DAYS * 2 + 1, b)}` };
  };
  return <Page title="Kalender" sub="Klik tanggal kosong untuk membuat reservasi di kamar itu" actions={<DateNav from={from} setFrom={setFrom} today={addDays(hotel.today, -1)} />}>
    <Loaded state={state}>{(c) => <>
      {c.unassigned.length > 0 && <Section title="Belum dapat nomor kamar" count={c.unassigned.length}><StayTable rows={c.unassigned} /></Section>}
      {!c.rooms.length ? <Empty>Belum ada kamar. {can('property:write') && <a href="#/pengaturan/tipe-kamar">Tambah kamar di Pengaturan</a>}</Empty> : <div className="scroll cal">
        <div className="cal-row cal-head"><span>Kamar</span><div>{days.map((d, i) => <span key={d} className={d === hotel.today ? 'now' : isWeekend(d) ? 'we' : ''} style={{ gridColumn: `${i * 2 + 1} / span 2` }}><small>{weekday(d)}</small>{dayMonth(d)}</span>)}</div></div>
        {(types.data ?? []).filter((t) => c.rooms.some((r) => r.roomTypeId === t.id)).map((t) => <div key={t.id}><h3>{t.name}</h3>
          {c.rooms.filter((r) => r.roomTypeId === t.id).map((r) => <div key={r.id} className="cal-row"><span><b>{r.number}</b></span><div>
            {days.map((d, i) => (can('reservations:write') && d >= hotel.today && t.active
              ? <a key={d} className={d === hotel.today ? 'cell now' : isWeekend(d) ? 'cell we' : 'cell'} style={{ gridColumn: `${i * 2 + 1} / span 2` }} aria-label={`Reservasi baru, kamar ${r.number}, ${dayMonth(d)}`} href={`#/reservasi/baru?arrival=${d}&room=${r.id}`} />
              : <span key={d} className={d === hotel.today ? 'cell now' : isWeekend(d) ? 'cell we' : 'cell'} style={{ gridColumn: `${i * 2 + 1} / span 2` }} />))}
            {c.occupancies.filter((o) => o.roomId === r.id && daysBetween(from, o.to) * 2 + 2 > 1).map((o) => <button key={`${o.from}${o.reservationId}`} className={`bar ${o.status ?? 'blocked'}`} style={bar(o)}
              title={`${o.guestName ?? o.blockReason} (${dayMonth(o.from)} – ${dayMonth(o.to)}${o.status ? `, ${statusText[o.status]}` : ''})`}
              onClick={() => (o.reservationId ? go(`reservasi/${o.reservationId}`) : setBlock({ ...o, number: r.number }))}>{o.guestName ?? o.blockReason}</button>)}
          </div></div>)}</div>)}
      </div>}
      <p className="legend"><i className="confirmed" /> Akan datang <i className="checked_in" /> Menginap <i className="checked_out" /> Sudah pulang <i className="blocked" /> Ditutup</p>
    </>}</Loaded>
    {block && <Dialog title={`Kamar ${block.number} ditutup`} onClose={() => setBlock(undefined)}><p>{block.blockReason}</p><p className="muted">{dateShort(block.from)} sampai {dateShort(block.to)}. Lihat dan buka kembali di halaman <a href="#/kamar">Kamar</a>.</p>
      {can('rooms:block') && <Form submit="Buka kembali kamar" onSubmit={async () => {
        const all = await api<{ id: string; roomId: string; from: string }[]>('GET', `${base}/room-blocks`, undefined, { query: { from: block.from, to: addDays(block.from, 1) } });
        const found = all.find((b) => b.roomId === block.roomId && b.from === block.from);
        if (found) await api('DELETE', `${base}/room-blocks/${found.id}`);
        setBlock(undefined); toast('Kamar bisa dijual lagi'); void state.reload();
      }} />}</Dialog>}
  </Page>;
}
