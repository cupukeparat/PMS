import { useEffect, useState } from 'react';
import { useApi } from '../api.ts';
import { statusText } from '../format.ts';
import { Empty, Loaded, Page, Select } from '../ui.tsx';
import { useHotel, type StayRow } from './hotel.ts';
import { StayTable } from './today.tsx';

const SIZE = 50;
export function Reservations() {
  const { base, can } = useHotel();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [offset, setOffset] = useState(0);
  useEffect(() => { const t = setTimeout(() => { setSearch(text.trim()); setOffset(0); }, 300); return () => clearTimeout(t); }, [text]);
  const state = useApi<StayRow[]>(`${base}/reservations`, { search, status, from, limit: SIZE, offset });
  return <Page title="Reservasi" actions={can('reservations:write') && <a className="btn primary" href="#/reservasi/baru">Reservasi baru</a>}>
    <div className="filters"><input type="search" aria-label="Cari reservasi" placeholder="Nama, telepon, kode, atau nomor OTA" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} />
      <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} options={{ '': 'Semua status', ...statusText }} />
      <label>Menginap mulai <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setOffset(0); }} /></label></div>
    <Loaded state={state}>{(rows) => <>{rows.length ? <StayTable rows={rows} showStatus /> : <Empty>{offset || search || status || from ? 'Tidak ada reservasi yang cocok.' : 'Belum ada reservasi.'}</Empty>}
      {(offset > 0 || rows.length === SIZE) && <div className="pager"><button className="btn" disabled={!offset} onClick={() => setOffset(offset - SIZE)}>Sebelumnya</button><span>{offset + 1}–{offset + rows.length}</span><button className="btn" disabled={rows.length < SIZE} onClick={() => setOffset(offset + SIZE)}>Berikutnya</button></div>}</>}</Loaded>
  </Page>;
}
