import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { dateLong, dayMonth, number, stay, statusText } from '../format.ts';
import { Badge, Dialog, Form, go, Loaded, Note, Page, Section } from '../ui.tsx';
import { Dashboard, greeting } from './dashboard.tsx';
import { useHotel, type RatePlan, type RoomType, type StayRow, type Tax } from './hotel.ts';

interface Today { date: string; rooms: { total: number; sold: number; blocked: number }; arrivals: StayRow[]; lateArrivals: StayRow[]; departures: StayRow[]; overdueDepartures: StayRow[]; inHouse: StayRow[]; newWebBookings: StayRow[]; heldCards: (StayRow & { cardName: string; idType: string })[] }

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
  return <Page title={`${greeting(hotel.timezone)}, ${hotel.name}`} sub={dateLong(state.data?.date ?? hotel.today)} actions={<>
    {can('folio:write') && <button className="btn" onClick={() => setAudit('ask')}>Tutup hari</button>}
    {can('reservations:write') && <a className="btn primary" href="#/reservasi/baru">Reservasi baru</a>}</>}>
    {can('property:write') && <Setup />}
    <Loaded state={state}>{(t) => {
      const lists = [
        { title: 'Terlambat pulang', rows: t.overdueDepartures, warn: 'Tanggal pulangnya sudah lewat. Perpanjang atau check-out.' },
        { title: 'Belum datang dari hari sebelumnya', rows: t.lateArrivals, warn: 'Check-in bila tamunya datang, atau tandai tidak datang supaya kamarnya bisa dijual lagi.' },
        { title: 'Datang hari ini', rows: t.arrivals, empty: 'Tidak ada lagi tamu yang ditunggu hari ini.' },
        { title: 'Pulang hari ini', rows: t.departures, empty: 'Tidak ada tamu yang harus pulang hari ini.' },
        { title: 'Masih menginap', rows: t.inHouse, empty: 'Belum ada tamu yang menginap melewati malam ini.' },
      ];
      return <>
        <div className="dashboard">
          <Dashboard t={t} />
        </div>
        {t.newWebBookings.length > 0 && <Section title="Pesanan baru dari situs" count={t.newWebBookings.length}><p className="muted">Masuk dalam dua hari terakhir.</p><StayTable rows={t.newWebBookings} showStatus /></Section>}
        {lists.map((l) => (l.rows.length || l.empty) && <Section key={l.title} title={l.title} count={l.rows.length}>
          {l.warn && <Note tone="warn">{l.warn}</Note>}{l.rows.length ? <StayTable rows={l.rows} /> : <p className="empty">{l.empty}</p>}</Section>)}
        {t.heldCards.length > 0 && <Section title="Kartu identitas yang dititipkan" count={t.heldCards.length}>
          {t.heldCards.some((c) => c.status === 'checked_out') && <Note tone="warn">Ada tamu yang sudah check-out tetapi kartunya masih di hotel. Hubungi tamunya.</Note>}
          <div className="scroll"><table><thead><tr><th>Kamar</th><th>Pemilik kartu</th><th>Kartu</th><th>Pulang</th><th>Status</th></tr></thead><tbody>{t.heldCards.map((c) => <tr key={c.reservationRoomId} className="click" onClick={() => go(`reservasi/${c.reservationId}`)}>
            <td><b>{c.roomNumber}</b></td><td><a href={`#/reservasi/${c.reservationId}`}>{c.cardName}</a></td><td>{c.idType}</td><td>{dayMonth(c.departure)}</td><td><Badge tone={c.status}>{statusText[c.status]}</Badge></td></tr>)}</tbody></table></div></Section>}
      </>;
    }}</Loaded>
    {audit === 'ask' && <Dialog title="Tutup hari" onClose={() => setAudit(false)}><Form submit="Tutup hari" onSubmit={async () => { setAudit(await api('POST', `${base}/night-audit`)); void state.reload(); }}>
      <p>Semua malam sebelum {dayMonth(state.data?.date ?? hotel.today)} yang belum tertagih akan masuk ke tagihan tamu yang menginap, dan kamarnya ditandai perlu dibersihkan. Aman dijalankan lebih dari sekali.</p></Form></Dialog>}
    {audit && audit !== 'ask' && <Dialog title="Hari sudah ditutup" onClose={() => setAudit(false)}><p>{audit.postedNights ? `${number(audit.postedNights)} malam ditagihkan.` : 'Tidak ada malam baru yang perlu ditagihkan.'}</p>
      {audit.lateArrivals.length > 0 && <Note tone="warn">{audit.lateArrivals.length} kamar belum datang dari hari sebelumnya. Lihat daftarnya di halaman ini.</Note>}
      <div className="form-foot"><button className="btn primary" onClick={() => setAudit(false)}>Selesai</button></div></Dialog>}
  </Page>;
}
