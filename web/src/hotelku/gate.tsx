import { useApi } from '../api.ts';
import { dateLong } from '../format.ts';
import { Badge, Empty, Loaded, Page, Section } from '../ui.tsx';
import { useHotel } from './hotel.ts';

interface Guest { guestName: string; roomNumber: string | null; done: boolean }
/** Halaman satpam: siapa yang datang dan pulang hari ini, tanpa harga, kontak, atau tagihan. */
export function GatePage() {
  const { base, hotel } = useHotel();
  const state = useApi<{ date: string; arrivals: Guest[]; departures: Guest[] }>(`${base}/gate`, undefined, 30);
  const list = (title: string, rows: Guest[], waiting: string, done: string, empty: string) => <Section title={title} count={rows.length}>{rows.length ? <ul className="gate-list">{[...rows].sort((a, b) => Number(a.done) - Number(b.done)).map((g, i) =>
    <li key={i} className={g.done ? 'off' : undefined}><b className="gate-room">{g.roomNumber ?? '-'}</b><span>{g.guestName}{!g.roomNumber && <small>Kamar belum dipilih</small>}</span><Badge tone={g.done ? 'checked_out' : 'confirmed'}>{g.done ? done : waiting}</Badge></li>)}</ul> : <Empty>{empty}</Empty>}</Section>;
  return <Page title="Tamu hari ini" sub={dateLong(state.data?.date ?? hotel.today)}><Loaded state={state}>{(d) => <>
    {list('Datang', d.arrivals, 'Ditunggu', 'Sudah datang', 'Tidak ada tamu yang datang hari ini.')}
    {list('Pulang', d.departures, 'Belum keluar', 'Sudah keluar', 'Tidak ada tamu yang pulang hari ini.')}</>}</Loaded></Page>;
}
