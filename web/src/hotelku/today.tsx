import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { dateLong, dayMonth, number, stay, statusText } from '../format.ts';
import { Badge, Dialog, Form, go, Loaded, Note, Page, Section } from '../ui.tsx';
import { useHotel, type RatePlan, type RoomType, type StayRow, type Tax } from './hotel.ts';

interface Today { date: string; rooms: { total: number; sold: number; blocked: number }; arrivals: StayRow[]; lateArrivals: StayRow[]; departures: StayRow[]; overdueDepartures: StayRow[]; inHouse: StayRow[]; newWebBookings: StayRow[] }

export function StayTable({ rows, showStatus }: { rows: StayRow[]; showStatus?: boolean }) {
  return <div className="scroll"><table><thead><tr><th>Tamu</th><th>Kamar</th><th>Menginap</th><th className="num">Orang</th>{showStatus && <th>Status</th>}<th>Kode</th></tr></thead>
    <tbody>{rows.map((r) => <tr key={r.reservationRoomId} className="click" onClick={() => go(`reservasi/${r.reservationId}`)}>
      <td><a href={`#/reservasi/${r.reservationId}`}>{r.guestName}</a>{r.overbooked && <> <Badge tone="cancelled">Overbooking</Badge></>}</td>
      <td>{r.roomNumber ? <><b>{r.roomNumber}</b> {r.roomTypeName}</> : <>{r.roomTypeName}{r.status === 'confirmed' && <span className="muted">, belum dipilih</span>}</>}</td>
      <td>{stay(r)}</td><td className="num">{r.adults + r.children}</td>{showStatus && <td><Badge tone={r.status}>{statusText[r.status]}</Badge></td>}<td className="code">{r.code}</td></tr>)}</tbody></table></div>;
}

/** Langkah menyiapkan hotel baru; hilang sendiri setelah hotel bisa menerima booking. */
function Setup() {
  const { base } = useHotel();
  const taxes = useApi<Tax[]>(`${base}/taxes`), types = useApi<RoomType[]>(`${base}/room-types`), plans = useApi<RatePlan[]>(`${base}/rate-plans`);
  if (!taxes.data || !types.data || !plans.data) return null;
  const steps = [
    { done: types.data.length > 0, tab: 'tipe-kamar', title: 'Tambah tipe kamar', text: 'Misalnya Standard dan Deluxe, beserta kapasitasnya.' },
    { done: types.data.some((t) => t.roomCount > 0), tab: 'nomor-kamar', title: 'Tambah nomor kamar', text: 'Bisa banyak sekaligus, misalnya 101 sampai 110.' },
    { done: plans.data.length > 0, tab: 'paket-harga', title: 'Tambah paket harga', text: 'Harga dasar per malam untuk tiap tipe kamar.' },
    { done: taxes.data.length > 0, tab: 'pajak', title: 'Atur pajak dan service', text: 'Lewati bila hotel tidak memungutnya.' },
  ];
  if (steps.slice(0, 3).every((s) => s.done)) return null;
  return <Section title="Siapkan hotel Anda"><ol className="steps">{steps.map((s) => <li key={s.tab} className={s.done ? 'done' : ''}><a href={`#/pengaturan/${s.tab}`}><b>{s.title}</b><span>{s.done ? 'Sudah' : s.text}</span></a></li>)}</ol></Section>;
}

export function TodayPage() {
  const { base, can, hotel } = useHotel();
  const state = useApi<Today>(`${base}/today`);
  const [audit, setAudit] = useState<false | 'ask' | { postedNights: number; lateArrivals: unknown[] }>(false);
  return <Page title="Hari ini" sub={dateLong(state.data?.date ?? hotel.today)} actions={<>
    {can('folio:write') && <button className="btn" onClick={() => setAudit('ask')}>Tutup hari</button>}
    {can('reservations:write') && <a className="btn primary" href="#/reservasi/baru">Reservasi baru</a>}</>}>
    {can('property:write') && <Setup />}
    <Loaded state={state}>{(t) => {
      const free = t.rooms.total - t.rooms.sold - t.rooms.blocked;
      const pct = t.rooms.total ? Math.round((t.rooms.sold / t.rooms.total) * 100) : 0;
      const part = (n: number) => ({ width: `${t.rooms.total ? (Math.max(0, n) / t.rooms.total) * 100 : 0}%` });
      const lists = [
        { title: 'Terlambat pulang', rows: t.overdueDepartures, warn: 'Tanggal pulangnya sudah lewat. Perpanjang atau check-out.' },
        { title: 'Belum datang dari hari sebelumnya', rows: t.lateArrivals, warn: 'Check-in bila tamunya datang, atau tandai tidak datang supaya kamarnya bisa dijual lagi.' },
        { title: 'Datang hari ini', rows: t.arrivals, empty: 'Tidak ada lagi tamu yang ditunggu hari ini.' },
        { title: 'Pulang hari ini', rows: t.departures, empty: 'Tidak ada tamu yang harus pulang hari ini.' },
        { title: 'Masih menginap', rows: t.inHouse, empty: 'Belum ada tamu yang menginap melewati malam ini.' },
      ];
      return <>
        <div className="hero">
          <div className="hero-main"><strong>{pct}%</strong><span>kamar terjual malam ini</span></div>
          <div className="meter"><div><i className="sold" style={part(t.rooms.sold)} /><i className="blocked" style={part(t.rooms.blocked)} /></div>
            <p><b>{number(t.rooms.sold)}</b> terjual <b>{number(free)}</b> {free < 0 ? 'kurang (overbooking)' : 'kosong'} <b>{number(t.rooms.blocked)}</b> ditutup <b>{number(t.rooms.total)}</b> total</p></div>
        </div>
        {t.newWebBookings.length > 0 && <Section title="Pesanan baru dari situs" count={t.newWebBookings.length}><p className="muted">Masuk dalam dua hari terakhir.</p><StayTable rows={t.newWebBookings} showStatus /></Section>}
        {lists.map((l) => (l.rows.length || l.empty) && <Section key={l.title} title={l.title} count={l.rows.length}>
          {l.warn && <Note tone="warn">{l.warn}</Note>}{l.rows.length ? <StayTable rows={l.rows} /> : <p className="empty">{l.empty}</p>}</Section>)}
      </>;
    }}</Loaded>
    {audit === 'ask' && <Dialog title="Tutup hari" onClose={() => setAudit(false)}><Form submit="Tutup hari" onSubmit={async () => { setAudit(await api('POST', `${base}/night-audit`)); void state.reload(); }}>
      <p>Semua malam sebelum {dayMonth(state.data?.date ?? hotel.today)} yang belum tertagih akan masuk ke tagihan tamu yang menginap, dan kamarnya ditandai perlu dibersihkan. Aman dijalankan lebih dari sekali.</p></Form></Dialog>}
    {audit && audit !== 'ask' && <Dialog title="Hari sudah ditutup" onClose={() => setAudit(false)}><p>{audit.postedNights ? `${number(audit.postedNights)} malam ditagihkan.` : 'Tidak ada malam baru yang perlu ditagihkan.'}</p>
      {audit.lateArrivals.length > 0 && <Note tone="warn">{audit.lateArrivals.length} kamar belum datang dari hari sebelumnya. Lihat daftarnya di halaman ini.</Note>}
      <div className="form-foot"><button className="btn primary" onClick={() => setAudit(false)}>Selesai</button></div></Dialog>}
  </Page>;
}
