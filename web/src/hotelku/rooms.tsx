import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { addDays, cleanText, dateShort } from '../format.ts';
import { Badge, Dialog, Empty, Field, Form, Loaded, Note, Page, Section, useAction, useToast } from '../ui.tsx';
import { useHotel } from './hotel.ts';

export interface HkRoom { id: string; number: string; floor: string | null; roomTypeName: string; housekeepingStatus: string; blocked: boolean; occupied: boolean; departingToday: boolean; arrivingToday: boolean }
interface Block { id: string; roomId: string; roomNumber: string; from: string; to: string; reason: string }
const use = (r: HkRoom) => (r.blocked ? 'Ditutup' : r.occupied ? (r.departingToday ? 'Terisi, pulang hari ini' : 'Terisi') : 'Kosong') + (r.arrivingToday ? ', ada tamu datang' : '');
const filters: [string, (r: HkRoom) => boolean][] = [['Semua', () => true], ['Perlu dibersihkan', (r) => r.housekeepingStatus === 'dirty'], ['Ditunggu tamu', (r) => r.arrivingToday], ['Pulang hari ini', (r) => r.departingToday], ['Kosong', (r) => !r.occupied && !r.blocked]];

/** Papan kunci: satu kotak per kamar, warnanya mengikuti kebersihan. */
export function RoomsPage() {
  const { base, hotel, can } = useHotel();
  const toast = useToast();
  const { busy, run } = useAction();
  const state = useApi<HkRoom[]>(`${base}/housekeeping`, undefined, 30);
  const blocks = useApi<Block[]>(`${base}/room-blocks`, { from: hotel.today, to: addDays(hotel.today, 365) });
  const [filter, setFilter] = useState(0);
  const [picked, setPicked] = useState<HkRoom>();
  const [blocking, setBlocking] = useState<HkRoom>();
  const refresh = () => Promise.all([state.reload(), blocks.reload()]);
  return <Page title="Kamar" sub="Kebersihan dan pemakaian hari ini">
    <Loaded state={state}>{(rooms) => (rooms.length ? <>
      <div className="chips">{filters.map(([name, f], i) => <button key={name} className={i === filter ? 'chip on' : 'chip'} aria-pressed={i === filter} onClick={() => setFilter(i)}>{name} <b>{rooms.filter(f).length}</b></button>)}</div>
      <div className="rack">{rooms.filter(filters[filter]![1]).map((r) => <button key={r.id} className={`${r.blocked ? 'blocked' : r.housekeepingStatus}`} onClick={() => setPicked(r)}><b>{r.number}</b><span>{r.roomTypeName}</span><span>{use(r)}</span><em>{cleanText[r.housekeepingStatus]}</em></button>)}</div>
      {!rooms.some(filters[filter]![1]) && <Empty>Tidak ada kamar di kelompok ini.</Empty>}</> : <Empty>Belum ada kamar. {can('property:write') && <a href="#/pengaturan/tipe-kamar">Tambah di Pengaturan</a>}</Empty>)}</Loaded>
    <Loaded state={blocks}>{(list) => (list.length > 0 && <Section title="Kamar ditutup" count={list.length}><ul className="rows">{list.map((b) => <li key={b.id}><b>{b.roomNumber}</b><span>{b.reason}</span><span>{dateShort(b.from)} sampai {dateShort(b.to)}</span>
      {can('rooms:block') && <button className="link push" disabled={busy} onClick={() => run(async () => { await api('DELETE', `${base}/room-blocks/${b.id}`); await refresh(); }, `Kamar ${b.roomNumber} dibuka lagi`)}>Buka kembali</button>}</li>)}</ul></Section>)}</Loaded>
    {picked && <Dialog title={`Kamar ${picked.number}`} onClose={() => setPicked(undefined)}><p>{picked.roomTypeName}{picked.floor && `, lantai ${picked.floor}`}. {use(picked)}. <Badge tone={picked.housekeepingStatus}>{cleanText[picked.housekeepingStatus]}</Badge></p>
      <div className="stack">{can('housekeeping:write') && Object.entries(cleanText).filter(([s]) => s !== picked.housekeepingStatus).map(([s, t]) => <button key={s} className="btn" disabled={busy} onClick={() => run(async () => { await api('PUT', `${base}/rooms/${picked.id}/housekeeping-status`, { status: s }); setPicked(undefined); await state.reload(); }, `Kamar ${picked.number}: ${t.toLowerCase()}`)}>Tandai {t.toLowerCase()}</button>)}
        {can('rooms:block') && <button className="btn danger-line" onClick={() => { setBlocking(picked); setPicked(undefined); }}>Tutup kamar (rusak atau perbaikan)</button>}</div></Dialog>}
    {blocking && <Dialog title={`Tutup kamar ${blocking.number}`} onClose={() => setBlocking(undefined)}><Form submit="Tutup kamar" onSubmit={async (v) => {
      const r = await api<{ overbookedDates: string[] }>('POST', `${base}/room-blocks`, { roomId: blocking.id, from: v.text('from'), to: v.text('to'), reason: v.text('reason') });
      setBlocking(undefined); await refresh();
      if (r.overbookedDates.length) toast(`Kamar ditutup, tetapi stok kurang di ${r.overbookedDates.map(dateShort).join(', ')}. Pindahkan tamunya`, true); else toast('Kamar ditutup');
    }}><Field label="Mulai"><input type="date" name="from" defaultValue={hotel.today} required /></Field><Field label="Bisa dijual lagi mulai"><input type="date" name="to" defaultValue={addDays(hotel.today, 1)} min={addDays(hotel.today, 1)} required /></Field>
      <Field label="Alasan" wide><input name="reason" placeholder="Misalnya AC rusak" maxLength={500} required /></Field><Note>Selama ditutup, stok tipe kamar ini berkurang satu.</Note></Form></Dialog>}
  </Page>;
}
