import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { addDays, dates, dayMonth, isWeekend, number, weekday } from '../format.ts';
import { Dialog, Empty, Field, Form, Loaded, MoneyInput, Page, Select, useToast } from '../ui.tsx';
import { DateNav } from './calendar.tsx';
import { useHotel, type RatePlan, type RoomType } from './hotel.ts';

interface Rate { ratePlanId: string; date: string; price: number; minStay: number | null; maxStay: number | null; closedToArrival: boolean; closedToDeparture: boolean; stopSell: boolean }
interface Stock { roomTypeId: string; date: string; available: number; total: number }
const DAYS = 14;
const weekdays = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

export function RatesPage() {
  const { base, hotel, can, money } = useHotel();
  const toast = useToast();
  const [from, setFrom] = useState(hotel.today);
  const range = { from, to: addDays(from, DAYS) };
  const rates = useApi<Rate[]>(`${base}/rates`, range), stock = useApi<Stock[]>(`${base}/inventory`, range);
  const types = useApi<RoomType[]>(`${base}/room-types`), plans = useApi<RatePlan[]>(`${base}/rate-plans`);
  const [edit, setEdit] = useState<{ planId?: string; date: string }>();
  const days = dates(from, DAYS);
  const write = can('rates:write');
  const active = (plans.data ?? []).filter((p) => p.active);
  const flags = (r: Rate) => [r.stopSell && 'tutup', r.minStay && `min ${r.minStay}`, r.maxStay && `maks ${r.maxStay}`, r.closedToArrival && 'tanpa datang', r.closedToDeparture && 'tanpa pulang'].filter(Boolean).join(', ');
  const cls = (d: string) => (d === hotel.today ? 'num now' : isWeekend(d) ? 'num we' : 'num');
  return <Page title="Harga dan stok" sub={`Harga per malam dalam ${hotel.currency}, ${hotel.pricesIncludeTax ? 'sudah' : 'belum'} termasuk pajak`} actions={<><DateNav from={from} setFrom={setFrom} today={hotel.today} />{write && active.length > 0 && <button className="btn primary" onClick={() => setEdit({ date: from < hotel.today ? hotel.today : from })}>Ubah harga</button>}</>}>
    <Loaded state={types}>{(all) => <Loaded state={plans}>{() => <Loaded state={rates}>{(rs) => <Loaded state={stock}>{(st) => {
      const shown = all.filter((t) => t.active);
      const rate = new Map(rs.map((r) => [`${r.ratePlanId} ${r.date}`, r])), left = new Map(st.map((s) => [`${s.roomTypeId} ${s.date}`, s]));
      if (!shown.length || !active.length) return <Empty>Belum ada tipe kamar atau paket harga. {can('property:write') && <a href="#/pengaturan/tipe-kamar">Buat di Pengaturan</a>}</Empty>;
      return <div className="scroll"><table className="grid"><thead><tr><th>Tipe dan paket</th>{days.map((d) => <th key={d} className={cls(d)}><small>{weekday(d)}</small>{dayMonth(d)}</th>)}</tr></thead>
        {shown.map((t) => <tbody key={t.id}><tr className="type"><th>{t.name}<small>kamar kosong</small></th>{days.map((d) => { const s = left.get(`${t.id} ${d}`); return <td key={d} className={`${cls(d)} ${s && s.available <= 0 ? 'out' : ''}`}>{s?.available}</td>; })}</tr>
          {active.filter((p) => p.roomTypeId === t.id).map((p) => <tr key={p.id}><th>{p.name}</th>{days.map((d) => {
            const r = rate.get(`${p.id} ${d}`);
            if (!r) return <td key={d} className={cls(d)} />;
            const body = <>{hotel.currencyDecimals ? money(r.price) : number(r.price)}{flags(r) && <small>{flags(r)}</small>}</>;
            return <td key={d} className={`${cls(d)} ${r.stopSell ? 'closed' : ''}`}>{write && d >= hotel.today ? <button onClick={() => setEdit({ planId: p.id, date: d })}>{body}</button> : body}</td>;
          })}</tr>)}</tbody>)}</table></div>;
    }}</Loaded>}</Loaded>}</Loaded>}</Loaded>
    {edit && <Dialog title="Ubah harga dan aturan" onClose={() => setEdit(undefined)}><Form submit="Terapkan" onSubmit={async (v) => {
      const tri = (n: string) => { const x = v.text(n); return x === undefined ? undefined : x === 'ya'; };
      const lengthOf = (n: string) => { const x = v.number(n); return x === 0 ? null : x; };
      const picked = v.all('weekday').map(Number);
      const { updatedDays } = await api('PUT', `${base}/rates`, {
        ratePlanIds: v.all('plan'), from: v.text('from'), to: v.text('to'), weekdays: picked.length ? picked : undefined,
        price: v.checked('reset') ? null : v.number('price'), minStay: lengthOf('minStay'), maxStay: lengthOf('maxStay'),
        stopSell: tri('stopSell'), closedToArrival: tri('cta'), closedToDeparture: tri('ctd'),
      });
      setEdit(undefined); toast(`${updatedDays} tanggal diperbarui`); void rates.reload();
    }}>
      <fieldset className="field wide"><legend>Paket harga</legend>{active.map((p) => <label key={p.id} className="check"><input type="checkbox" name="plan" value={p.id} defaultChecked={!edit.planId || edit.planId === p.id} /><span>{types.data?.find((t) => t.id === p.roomTypeId)?.name}, {p.name}</span></label>)}</fieldset>
      <Field label="Mulai"><input type="date" name="from" defaultValue={edit.date} min={hotel.today} required /></Field><Field label="Sampai (ikut diubah)"><input type="date" name="to" defaultValue={edit.date} min={hotel.today} required /></Field>
      <fieldset className="field wide"><legend>Hanya hari tertentu (kosongkan untuk semua hari)</legend><div className="days">{weekdays.map((w, i) => <label key={w}><input type="checkbox" name="weekday" value={i + 1} /><span>{w}</span></label>)}</div></fieldset>
      <Field label="Harga per malam" hint="Kosongkan bila tidak berubah"><MoneyInput name="price" decimals={hotel.currencyDecimals} /></Field>
      <label className="check"><input type="checkbox" name="reset" /><span>Kembalikan ke harga dasar paket</span></label>
      <Field label="Minimal malam" hint="0 menghapus aturan"><input type="number" name="minStay" min={0} max={365} /></Field><Field label="Maksimal malam" hint="0 menghapus aturan"><input type="number" name="maxStay" min={0} max={365} /></Field>
      <Field label="Penjualan"><Select name="stopSell" options={{ '': 'Tidak berubah', ya: 'Tutup jual', tidak: 'Buka' }} /></Field>
      <Field label="Datang di tanggal ini"><Select name="cta" options={{ '': 'Tidak berubah', ya: 'Dilarang', tidak: 'Boleh' }} /></Field><Field label="Pulang di tanggal ini"><Select name="ctd" options={{ '': 'Tidak berubah', ya: 'Dilarang', tidak: 'Boleh' }} /></Field>
    </Form></Dialog>}
  </Page>;
}
