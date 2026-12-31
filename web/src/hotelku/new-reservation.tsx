import { useRef, useState } from 'react';
import { api, useApi } from '../api.ts';
import { addDays, dateLong, daysBetween, mealText, restrictionText, sourceText } from '../format.ts';
import { Badge, Check, Empty, Field, Form, go, Loaded, MoneyInput, Note, Page, Section, Select, useToast } from '../ui.tsx';
import { useHotel, type Guest, type Room } from './hotel.ts';

interface Offer { ratePlanId: string; ratePlanName: string; mealPlan: string; roomTypeId: string; roomTypeName: string; available: number; restrictions: string[]; bookable: boolean; total: number }
interface Pick { offer: Offer; count: number; arrival: string; departure: string; adults: number; children: number; roomId?: string }

export function NewReservation({ query }: { query: URLSearchParams }) {
  const { base, hotel, can, money } = useHotel();
  const toast = useToast();
  const key = useRef(crypto.randomUUID());
  const start = query.get('arrival') ?? hotel.today;
  const [arrival, setArrival] = useState(start);
  const [departure, setDeparture] = useState(addDays(start, 1));
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [force, setForce] = useState(false);
  const [guest, setGuest] = useState<Guest>();
  const [search, setSearch] = useState('');
  const rooms = useApi<Room[]>(query.get('room') ? `${base}/rooms` : null);
  const wanted = rooms.data?.find((r) => r.id === query.get('room'));
  const valid = departure > arrival && daysBetween(arrival, departure) <= 365 && adults >= 1 && adults <= 50 && children >= 0 && children <= 50;
  const offers = useApi<Offer[]>(valid ? `${base}/availability` : null, { arrival, departure, adults, children });
  const found = useApi<Guest[]>(search.trim().length >= 2 && !guest ? `${base}/guests` : null, { search: search.trim() });
  const override = can('reservations:override');
  const total = picks.reduce((s, p) => s + p.offer.total * p.count, 0);
  const roomFor = (o: Offer) => (wanted && wanted.roomTypeId === o.roomTypeId && !picks.some((p) => p.roomId === wanted.id) ? wanted : undefined);
  const add = (offer: Offer) => setPicks((all) => {
    const roomId = roomFor(offer)?.id;
    const same = all.findIndex((p) => !roomId && !p.roomId && p.offer.ratePlanId === offer.ratePlanId && p.arrival === arrival && p.departure === departure && p.adults === adults && p.children === children);
    return same >= 0 ? all.map((p, i) => (i === same ? { ...p, count: p.count + 1 } : p)) : [...all, { offer, count: 1, arrival, departure, adults, children, roomId }];
  });

  return <><a className="back" href="#/reservasi">Semua reservasi</a><Page title="Reservasi baru" sub={wanted ? `Untuk kamar ${wanted.number}, ${wanted.roomTypeName}` : undefined}>
    <Section title="Tanggal dan tamu"><div className="fields">
      <Field label="Datang"><input type="date" value={arrival} min={addDays(hotel.today, -1)} onChange={(e) => { const v = e.target.value; if (!v) return; setArrival(v); if (departure <= v) setDeparture(addDays(v, 1)); }} /></Field>
      <Field label="Pulang" hint={valid ? `${daysBetween(arrival, departure)} malam` : undefined}><input type="date" value={departure} min={addDays(arrival, 1)} onChange={(e) => e.target.value && setDeparture(e.target.value)} /></Field>
      <Field label="Dewasa per kamar"><input type="number" min={1} max={50} value={adults} onChange={(e) => setAdults(Number(e.target.value))} /></Field>
      <Field label="Anak per kamar"><input type="number" min={0} max={50} value={children} onChange={(e) => setChildren(Number(e.target.value))} /></Field>
    </div></Section>
    <Section title="Pilih kamar">
      {!valid ? <Empty>Periksa lagi tanggal dan jumlah tamunya.</Empty> : <Loaded state={offers}>{(list) => (list.length ? <ul className="offers">{list.map((o) => {
        const left = o.available - picks.filter((p) => p.offer.roomTypeId === o.roomTypeId && p.arrival < departure && p.departure > arrival).reduce((s, p) => s + p.count, 0);
        const ok = left > 0 && !o.restrictions.length;
        return <li key={o.ratePlanId}><div><b>{o.roomTypeName}</b><span>{o.ratePlanName}, {mealText[o.mealPlan]?.toLowerCase()}</span></div>
          <div className="tags">{left > 0 ? <Badge tone="checked_in">{left} kosong</Badge> : <Badge tone="cancelled">Penuh</Badge>}{o.restrictions.map((r) => <Badge key={r} tone="no_show">{restrictionText[r]}</Badge>)}</div>
          <div className="price"><b>{money(o.total)}</b><span>{daysBetween(arrival, departure)} malam, termasuk pajak</span></div>
          <button className="btn" disabled={!ok && !force} onClick={() => add(o)}>{roomFor(o) ? `Pilih kamar ${wanted!.number}` : 'Pilih'}</button></li>;
      })}</ul> : <Empty>Tidak ada tipe kamar yang cukup untuk jumlah tamu ini, atau paket harganya belum dibuat.</Empty>)}</Loaded>}
      {override && <Check label="Tetap izinkan bila penuh atau dilarang aturan jual" hint="Khusus pemilik dan manajer. Reservasi yang melebihi stok ditandai overbooking." checked={force} onChange={(e) => setForce(e.target.checked)} />}
    </Section>
    {picks.length > 0 && <Section title="Data reservasi">
      <ul className="rows">{picks.map((p, i) => <li key={i}><b>{p.count} × {p.offer.roomTypeName}{p.roomId && ` (kamar ${wanted?.number})`}</b><span>{p.offer.ratePlanName}, {dateLong(p.arrival)}, {daysBetween(p.arrival, p.departure)} malam, {p.adults} dewasa{p.children > 0 && `, ${p.children} anak`}</span><span className="push">{money(p.offer.total * p.count)}</span>
        <button className="link" onClick={() => setPicks(picks.filter((_, j) => j !== i))}>Hapus</button></li>)}<li className="sum"><b>Perkiraan total</b><span className="push">{money(total)}</span></li></ul>
      <Form submit="Simpan reservasi" onSubmit={async (v) => {
        const nightlyPrice = v.number('nightlyPrice');
        const r = await api('POST', `${base}/reservations`, {
          ...(guest ? { guestId: guest.id } : { guest: { name: v.text('name'), phone: v.nullable('phone'), email: v.nullable('email') } }),
          source: v.text('source'), channelName: v.text('channelName'), externalRef: v.text('externalRef'), notes: v.text('notes'),
          rooms: picks.flatMap((p) => Array.from({ length: p.count }, () => ({ ratePlanId: p.offer.ratePlanId, arrival: p.arrival, departure: p.departure, adults: p.adults, children: p.children, roomId: p.roomId, nightlyPrice }))),
          ...(force && { allowOverbooking: true, ignoreRestrictions: true }),
        }, { idempotencyKey: key.current });
        toast(`Reservasi ${r.code} tersimpan`); go(`reservasi/${r.id}`);
      }}>
        {guest ? <div className="field wide"><span>Tamu</span><p><b>{guest.name}</b> {guest.phone ?? guest.email} <button type="button" className="link" onClick={() => setGuest(undefined)}>Ganti</button></p></div> : <>
          <Field label="Nama tamu"><input name="name" maxLength={200} required autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
          <Field label="Telepon"><input name="phone" type="tel" maxLength={50} autoComplete="off" /></Field>
          <Field label="Email"><input name="email" type="email" autoComplete="off" /></Field>
          {!!found.data?.length && <div className="field wide"><span>Pernah menginap? Pilih datanya</span><div className="chips">{found.data.slice(0, 5).map((g) => <button type="button" key={g.id} className="chip" onClick={() => setGuest(g)}>{g.name} {g.phone ?? g.email}</button>)}</div></div>}</>}
        <Source />
        {override && <Field label="Harga khusus per malam" hint={`Kosongkan untuk harga normal. ${hotel.pricesIncludeTax ? 'Sudah' : 'Belum'} termasuk pajak, berlaku untuk semua kamar di atas.`}><MoneyInput name="nightlyPrice" decimals={hotel.currencyDecimals} /></Field>}
        <Field label="Catatan" wide><textarea name="notes" rows={2} maxLength={5000} /></Field>
        {force && <Note tone="warn">Pemeriksaan stok dan aturan jual sedang diabaikan.</Note>}
      </Form>
    </Section>}
  </Page></>;
}
function Source() {
  const [source, setSource] = useState('direct');
  return <><Field label="Sumber"><Select name="source" options={sourceText} value={source} onChange={(e) => setSource(e.target.value)} /></Field>
    {source === 'ota' && <><Field label="Nama OTA"><input name="channelName" placeholder="Misalnya Traveloka" maxLength={100} required /></Field><Field label="Nomor booking OTA"><input name="externalRef" maxLength={200} /></Field></>}</>;
}
