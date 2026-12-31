import { useRef, useState } from 'react';
import { api, ApiError, useApi } from '../api.ts';
import { addDays, chargeText, dateShort, dateTime, dayMonth, daysBetween, methodText, sourceText, statusText, stay } from '../format.ts';
import { Badge, Check, Choice, Dialog, Empty, Field, Form, Loaded, MoneyInput, Note, Page, Section, Select, useAction, useToast } from '../ui.tsx';
import { CheckInDialog, RoomPicker, type FreeRoom } from './check-in.tsx';
import { useHotel, type CheckInRecord, type Entry, type Folio, type Reservation, type StayRoom } from './hotel.ts';

type Open =
  | { kind: 'checkin' | 'room' | 'stay' | 'noshow' | 'checkout'; room: StayRoom }
  | { kind: 'pay' | 'refund'; amount?: number }
  | { kind: 'void'; entry: Entry }
  | { kind: 'voidInvoice'; id: string; number: string }
  | { kind: 'charge' | 'cancel' | 'guest' };

export function ReservationPage({ id }: { id: string }) {
  const { base, can, money, hotel } = useHotel();
  const toast = useToast();
  const action = useAction();
  const path = `${base}/reservations/${id}`;
  const state = useApi<Reservation>(path);
  const folio = useApi<Folio>(`${path}/folio`);
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const refresh = () => Promise.all([state.reload(), folio.reload()]);
  /** Jalankan tindakan dari dialog; kegagalan tetap tampil di dialog itu. */
  const act = async (done: string, method: string, url: string, body?: object, idempotencyKey?: string) => {
    await api(method, url, body, { idempotencyKey });
    close(); toast(done); await refresh();
  };
  const write = can('reservations:write');
  const returnCard = (x: StayRoom) => <button className="btn" disabled={action.busy} onClick={() => void action.run(async () => { await api('POST', `${base}/reservation-rooms/${x.id}/card-return`); await refresh(); }, 'Kartu identitas dikembalikan')}>Kembalikan kartu</button>;
  const locked = !!folio.data?.invoices.some((i) => !i.voidedAt);
  return <><a className="back" href="#/reservasi">Semua reservasi</a><Loaded state={state}>{(r) => {
    const confirmed = r.rooms.filter((x) => x.status === 'confirmed');
    const finished = !r.rooms.some((x) => x.status === 'confirmed' || x.status === 'checked_in');
    return <Page title={r.guest.name} sub={<><span className="code">{r.code}</span> {sourceText[r.source]}{r.channelName && ` ${r.channelName}`}{r.externalRef && `, ${r.externalRef}`}, dibuat {dateTime(r.createdAt, hotel.timezone)}</>}
      actions={write && confirmed.length > 0 && <button className="btn danger-line" onClick={() => setOpen({ kind: 'cancel' })}>Batalkan reservasi</button>}>
      {r.overbooked && <Note tone="warn">Reservasi ini pernah disimpan melebihi stok kamar (overbooking).</Note>}
      <Section title="Kamar" count={r.rooms.length}><div className="stays">{r.rooms.map((x) => {
        const current = x.assignments.at(-1);
        const nights = x.nights.filter((n) => !n.released);
        return <article key={x.id}><div className={current ? 'key' : 'key none'}>{current?.number ?? (x.status === 'confirmed' ? '?' : '–')}</div>
          <div><h3>{x.roomTypeName}</h3><p>{stay(x)}, {daysBetween(x.arrival, x.departure)} malam. {x.adults} dewasa{x.children > 0 && `, ${x.children} anak`}. {x.ratePlanName}.</p>
            {nights.length > 0 && <details><summary>Harga per malam</summary><ul className="nights">{nights.map((n) => <li key={n.date}><span>{dayMonth(n.date)}</span>{money(n.price)}</li>)}</ul></details>}
            {x.assignments.length > 1 && <p className="muted">Pindah kamar: {x.assignments.map((a) => a.number).join(' ke ')}</p>}
            {x.checkIn && <CheckInFacts k={x.checkIn} />}</div>
          <Badge tone={x.status}>{statusText[x.status]}</Badge>
          {write && x.checkIn?.cardHeld && !x.checkIn.cardReturnedAt && x.status === 'checked_out' && <div className="actions">{returnCard(x)}</div>}
          {write && (x.status === 'confirmed' || x.status === 'checked_in') && <div className="actions">
            {x.status === 'confirmed' && x.arrival <= hotel.today && x.departure > hotel.today && <button className="btn primary" onClick={() => setOpen({ kind: 'checkin', room: x })}>Check-in</button>}
            {x.status === 'checked_in' && <button className="btn primary" onClick={() => setOpen({ kind: 'checkout', room: x })}>Check-out</button>}
            {x.checkIn?.cardHeld && !x.checkIn.cardReturnedAt && returnCard(x)}
            <button className="btn" onClick={() => setOpen({ kind: 'room', room: x })}>{current ? 'Pindah kamar' : 'Pilih kamar'}</button>
            <button className="btn" onClick={() => setOpen({ kind: 'stay', room: x })}>Ubah tanggal</button>
            {x.status === 'confirmed' && x.arrival <= hotel.today && <button className="btn" onClick={() => setOpen({ kind: 'noshow', room: x })}>Tidak datang</button>}</div>}
        </article>;
      })}</div></Section>

      <Loaded state={folio}>{(f) => <Section title="Tagihan" actions={can('folio:write') && <>
        {!locked && <><button className="btn primary" onClick={() => setOpen({ kind: 'pay' })}>Terima pembayaran</button><button className="btn" onClick={() => setOpen({ kind: 'charge' })}>Tambah biaya</button>
          {f.totalPayments > f.totalRefunds && <button className="btn" onClick={() => setOpen({ kind: 'refund' })}>Kembalikan uang</button>}</>}
        {finished && !locked && f.entries.some((e) => !e.voidedAt) && <IssueInvoice path={path} done={refresh} />}</>}>
        {f.invoices.map((i) => <p key={i.id} className="invoice-line"><a href={`#/invoice/${i.id}`}>{i.number}</a> terbit {dateTime(i.issuedAt, hotel.timezone)} {i.voidedAt ? <Badge tone="cancelled">Dibatalkan: {i.voidReason}</Badge> : can('folio:void') && <button className="link" onClick={() => setOpen({ kind: 'voidInvoice', id: i.id, number: i.number })}>Batalkan invoice</button>}</p>)}
        {locked && <Note>Tagihan terkunci karena invoice sudah terbit.</Note>}
        {f.entries.length ? <div className="scroll"><table><thead><tr><th>Tanggal</th><th>Keterangan</th><th className="num">Tagihan</th><th className="num">Pembayaran</th><th /></tr></thead><tbody>{f.entries.map((e) => <tr key={e.id} className={e.voidedAt ? 'voided' : ''}>
          <td>{dayMonth(e.businessDate)}</td><td>{e.description}{e.kind !== 'charge' && <span className="muted">, {methodText[e.category] ?? e.category}</span>}{e.taxes.length > 0 && <small className="muted block">{money(e.netAmount)}{e.taxes.map((t) => ` + ${t.name} ${money(t.amount)}`)}</small>}{e.voidedAt && <small className="block">Dibatalkan: {e.voidReason}</small>}</td>
          <td className="num">{e.kind === 'charge' && money(e.amount)}</td><td className="num">{e.kind === 'payment' ? money(e.amount) : e.kind === 'refund' && money(-e.amount)}</td>
          <td>{!e.voidedAt && !locked && can('folio:void') && <button className="link" onClick={() => setOpen({ kind: 'void', entry: e })}>Batalkan</button>}</td></tr>)}</tbody></table></div> : <Empty>Belum ada tagihan atau pembayaran.</Empty>}
        <dl className="totals"><div><dt>Tagihan tercatat</dt><dd>{money(f.totalCharges)}</dd></div><div><dt>Sudah dibayar</dt><dd>{money(f.totalPayments - f.totalRefunds)}</dd></div>
          {f.pendingRoomCharges > 0 && <div><dt>Malam yang belum ditagihkan</dt><dd>{money(f.pendingRoomCharges)}</dd></div>}
          <div className="big"><dt>{f.estimatedFinalBalance < 0 ? 'Lebih bayar' : 'Sisa yang harus dibayar'}</dt><dd>{money(Math.abs(f.estimatedFinalBalance))}</dd></div></dl>
      </Section>}</Loaded>

      <Section title="Data tamu" actions={write && <button className="btn" onClick={() => setOpen({ kind: 'guest' })}>Ubah</button>}><dl className="facts">
        {([['Telepon', r.guest.phone], ['Email', r.guest.email], ['Kewarganegaraan', r.guest.nationality], ['Identitas', [r.guest.idType, r.guest.idNumber].filter(Boolean).join(' ')], ['Catatan tamu', r.guest.notes], ['Catatan reservasi', r.notes]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || '-'}</dd></div>)}</dl></Section>

      {open && <Dialogs open={open} close={close} act={act} r={r} folio={folio.data} openPay={(amount) => setOpen(amount > 0 ? { kind: 'pay', amount } : { kind: 'refund', amount: -amount })} />}
    </Page>;
  }}</Loaded></>;
}
function CheckInFacts({ k }: { k: CheckInRecord }) {
  const { hotel } = useHotel();
  const skipped = k.steps.filter((s) => !s.done);
  return <>{k.idNumber && <p>{k.guestName}, {k.idType} <span className="code">{k.idNumber}</span></p>}
    {k.cardHeld && <p>{k.cardReturnedAt ? <span className="muted">Kartu dikembalikan {dateTime(k.cardReturnedAt, hotel.timezone)}</span> : <Badge tone="confirmed">Kartu {k.idType} dititipkan di hotel</Badge>}</p>}
    <details><summary>Check-in {dateTime(k.at, hotel.timezone)}{k.by && ` oleh ${k.by}`}</summary>{k.steps.length > 0 && <ul className="sop-done">{k.steps.map((s, i) => <li key={i} className={s.done ? '' : 'muted'}>{s.done ? '✓' : '–'} {s.text}</li>)}</ul>}{skipped.length > 0 && <p className="muted">{skipped.length} langkah tidak dicentang.</p>}</details></>;
}
function IssueInvoice({ path, done }: { path: string; done: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  return <><button className="btn" onClick={() => setOpen(true)}>Terbitkan invoice</button>{open && <Dialog title="Terbitkan invoice?" onClose={() => setOpen(false)}>
    <Form submit="Terbitkan" onSubmit={async () => { await api('POST', `${path}/invoice`); setOpen(false); await done(); }}><p>Setelah terbit, tagihan terkunci. Untuk mengubahnya, invoice harus dibatalkan dan nomornya tidak dipakai lagi.</p></Form></Dialog>}</>;
}

function Dialogs({ open, close, act, r, folio, openPay }: {
  open: Open; close: () => void; act: (done: string, method: string, url: string, body?: object, key?: string) => Promise<void>; r: Reservation; folio?: Folio; openPay: (amount: number) => void;
}) {
  const { base, hotel, can, money } = useHotel();
  const key = useRef(crypto.randomUUID());
  const [due, setDue] = useState<number>();
  const path = `${base}/reservations/${r.id}`;
  const override = can('reservations:override');
  const d = hotel.currencyDecimals;
  const rr = 'room' in open ? `${base}/reservation-rooms/${open.room.id}` : '';
  switch (open.kind) {
    case 'checkin': return <CheckInDialog rr={rr} room={open.room} r={r} close={close} act={act} />;
    case 'room': return <RoomDialog rr={rr} room={open.room} close={close} act={act} />;
    case 'stay': {
      const inHouse = open.room.status === 'checked_in';
      return <Dialog title="Ubah tanggal menginap" onClose={close}><Form submit="Simpan" onSubmit={(v) => act('Tanggal menginap berubah', 'PUT', `${rr}/stay`, { arrival: inHouse ? open.room.arrival : v.text('arrival'), departure: v.text('departure'), allowOverbooking: v.checked('over') })}>
        <Field label="Datang"><input type="date" name="arrival" defaultValue={open.room.arrival} disabled={inHouse} required /></Field>
        <Field label="Pulang"><input type="date" name="departure" defaultValue={open.room.departure} min={inHouse ? addDays(hotel.today, 1) : undefined} required /></Field>
        <p className="muted">Malam yang sudah dipesan tetap memakai harga lama. Malam tambahan memakai harga sekarang.</p>
        {override && <Check name="over" label="Tetap izinkan bila kamar penuh" />}</Form></Dialog>;
    }
    case 'noshow': return <Dialog title="Tamu tidak datang?" onClose={close}><Form danger submit="Tandai tidak datang" onSubmit={(v) => act('Ditandai tidak datang', 'POST', `${rr}/no-show`, { fee: v.number('fee') })}>
      <p>Kamarnya dilepas dan bisa dijual lagi.</p><Field label="Denda" hint="Kosongkan bila tidak ada" wide><MoneyInput name="fee" decimals={d} /></Field></Form></Dialog>;
    case 'checkout': {
      const holding = open.room.checkIn?.cardHeld && !open.room.checkIn.cardReturnedAt ? open.room.checkIn : undefined;
      return <Dialog title="Check-out" onClose={close}><Form submit="Check-out" onSubmit={async (v) => {
      setDue(undefined);
      try { await act('Tamu sudah check-out', 'POST', `${rr}/check-out`, { chargeUnusedNights: v.checked('unused'), allowOpenBalance: v.checked('open'), ...(holding && { cardReturned: v.text('card') === 'ya' }) }); } catch (e) {
        if (e instanceof ApiError && e.code === 'balance_not_zero') setDue(e.details.balance);
        throw e;
      }
    }}>
      <p>{r.guest.name}, {open.room.roomTypeName}{open.room.assignments.length > 0 && ` kamar ${open.room.assignments.at(-1)!.number}`}. Malam yang belum tertagih ditagihkan otomatis.</p>
      {open.room.departure > addDays(hotel.today, open.room.arrival === hotel.today ? 1 : 0) && <Check name="unused" label={`Tetap tagihkan sisa malam sampai ${dateShort(open.room.departure)}`} hint="Tamu pulang lebih awal. Tanpa centang, sisa malamnya tidak ditagih." />}
      {holding && <Choice name="card" label={`Kartu ${holding.idType} atas nama ${holding.guestName} dititipkan`} options={[['ya', 'Sudah dikembalikan ke tamu'], ['tidak', 'Belum, kartunya masih di hotel']]} />}
      {override && <Check name="open" label="Izinkan walau tagihan belum lunas" />}
      {due !== undefined && <div className="due"><span>{due > 0 ? 'Kurang bayar' : 'Lebih bayar'} <b>{money(Math.abs(due))}</b></span><button type="button" className="btn" onClick={() => openPay(due)}>{due > 0 ? 'Terima pembayaran' : 'Kembalikan uang'}</button></div>}
    </Form></Dialog>;
    }
    case 'pay': return <Dialog title="Terima pembayaran" onClose={close}><Form submit="Catat pembayaran" onSubmit={(v) => act('Pembayaran tercatat', 'POST', `${path}/payments`, { amount: v.number('amount'), method: v.text('method'), description: v.text('description'), isDeposit: v.checked('deposit') }, key.current)}>
      <Field label="Jumlah"><MoneyInput name="amount" decimals={d} defaultValue={open.amount ?? (Math.max(0, folio?.estimatedFinalBalance ?? 0) || null)} required /></Field>
      <Field label="Cara bayar"><Select name="method" options={methodText} /></Field><Field label="Keterangan" wide><input name="description" maxLength={500} /></Field><Check name="deposit" label="Ini deposit atau uang muka" /></Form></Dialog>;
    case 'refund': return <Dialog title="Kembalikan uang" onClose={close}><Form submit="Catat pengembalian" onSubmit={(v) => act('Pengembalian tercatat', 'POST', `${path}/refunds`, { amount: v.number('amount'), method: v.text('method'), description: v.text('description') }, key.current)}>
      <Field label="Jumlah"><MoneyInput name="amount" decimals={d} defaultValue={open.amount ?? (Math.max(0, -(folio?.balance ?? 0)) || null)} required /></Field>
      <Field label="Cara bayar"><Select name="method" options={methodText} /></Field><Field label="Keterangan" wide><input name="description" maxLength={500} /></Field></Form></Dialog>;
    case 'charge': return <Dialog title="Tambah biaya" onClose={close}><Form submit="Tambah ke tagihan" onSubmit={(v) => act('Biaya ditambahkan', 'POST', `${path}/charges`, { category: v.text('category'), description: v.text('description'), unitPrice: v.number('unitPrice'), quantity: v.number('quantity'), taxable: v.checked('taxable') }, key.current)}>
      <Field label="Jenis"><Select name="category" options={chargeText} /></Field><Field label="Keterangan"><input name="description" maxLength={500} required /></Field>
      <Field label="Harga satuan"><MoneyInput name="unitPrice" decimals={d} required /></Field><Field label="Jumlah"><input name="quantity" type="number" min={1} max={1000} defaultValue={1} required /></Field>
      <Check name="taxable" label="Kena pajak dan service" defaultChecked /></Form></Dialog>;
    case 'void': return <Dialog title={open.entry.kind === 'charge' ? 'Batalkan tagihan?' : 'Batalkan catatan pembayaran?'} onClose={close}><Form danger submit="Batalkan baris ini" onSubmit={(v) => act('Baris dibatalkan', 'POST', `${base}/folio-entries/${open.entry.id}/void`, { reason: v.text('reason') })}>
      <p>{open.entry.description}, {money(open.entry.amount)}. Barisnya tetap terlihat sebagai catatan.{open.entry.category === 'room' && ' Malam ini tidak akan ditagihkan lagi secara otomatis.'}</p><Field label="Alasan" wide><input name="reason" maxLength={500} required /></Field></Form></Dialog>;
    case 'voidInvoice': return <Dialog title={`Batalkan ${open.number}?`} onClose={close}><Form danger submit="Batalkan invoice" onSubmit={(v) => act('Invoice dibatalkan', 'POST', `${base}/invoices/${open.id}/void`, { reason: v.text('reason') })}>
      <p>Tagihan bisa diubah lagi. Nomor invoice ini tidak dipakai ulang.</p><Field label="Alasan" wide><input name="reason" maxLength={500} required /></Field></Form></Dialog>;
    case 'cancel': {
      const rooms = r.rooms.filter((x) => x.status === 'confirmed');
      return <Dialog title="Batalkan reservasi" onClose={close}><Form danger submit="Batalkan reservasi" onSubmit={async (v) => {
        const ids = rooms.length > 1 ? v.all('rooms') : rooms.map((x) => x.id);
        if (!ids.length) throw new ApiError(0, 'empty', 'Pilih kamar yang dibatalkan');
        await act('Reservasi dibatalkan', 'POST', `${path}/cancel`, { reason: v.text('reason'), fee: v.number('fee'), reservationRoomIds: ids });
      }}>
        {rooms.length > 1 && <fieldset className="field wide"><legend>Kamar yang dibatalkan</legend>{rooms.map((x) => <label key={x.id} className="check"><input type="checkbox" name="rooms" value={x.id} defaultChecked /><span>{x.roomTypeName}, {stay(x)}</span></label>)}</fieldset>}
        <Field label="Alasan" wide><input name="reason" maxLength={500} required /></Field><Field label="Denda" hint="Kosongkan bila tidak ada" wide><MoneyInput name="fee" decimals={d} /></Field></Form></Dialog>;
    }
    case 'guest': return <Dialog title="Data tamu" onClose={close}><Form submit="Simpan" onSubmit={(v) => act('Data tamu tersimpan', 'PATCH', path, { notes: v.nullable('reservationNotes'), guest: { name: v.text('name'), phone: v.nullable('phone'), email: v.nullable('email'), nationality: v.nullable('nationality'), idType: v.nullable('idType'), idNumber: v.nullable('idNumber'), notes: v.nullable('notes') } })}>
      <Field label="Nama" wide><input name="name" defaultValue={r.guest.name} maxLength={200} required /></Field>
      <Field label="Telepon"><input name="phone" type="tel" defaultValue={r.guest.phone ?? ''} maxLength={50} /></Field><Field label="Email"><input name="email" type="email" defaultValue={r.guest.email ?? ''} /></Field>
      <Field label="Jenis identitas"><input name="idType" list="id-types" defaultValue={r.guest.idType ?? ''} maxLength={50} /><datalist id="id-types"><option value="KTP" /><option value="SIM" /><option value="Paspor" /></datalist></Field><Field label="Nomor identitas"><input name="idNumber" defaultValue={r.guest.idNumber ?? ''} maxLength={100} /></Field>
      <Field label="Kewarganegaraan" wide><input name="nationality" defaultValue={r.guest.nationality ?? ''} maxLength={100} /></Field>
      <Field label="Catatan tamu" hint="Ikut muncul di reservasi berikutnya" wide><textarea name="notes" rows={2} defaultValue={r.guest.notes ?? ''} maxLength={2000} /></Field>
      <Field label="Catatan reservasi" wide><textarea name="reservationNotes" rows={2} defaultValue={r.notes ?? ''} maxLength={5000} /></Field></Form></Dialog>;
  }
}

function RoomDialog({ rr, room, close, act }: { rr: string; room: StayRoom; close: () => void; act: (done: string, method: string, url: string, body?: object) => Promise<void> }) {
  const { can } = useHotel();
  const state = useApi<FreeRoom[]>(`${rr}/assignable-rooms`);
  const current = room.assignments.at(-1);
  const [picked, setPicked] = useState<string | undefined>(current?.roomId);
  return <Dialog title={current ? 'Pindah kamar' : 'Pilih kamar'} onClose={close}><Loaded state={state}>{(rooms) => {
    const choice = rooms.find((x) => x.id === picked);
    return <Form submit="Simpan" disabled={!choice} onSubmit={(v) => act(`Kamar ${choice!.number} dipilih`, 'PUT', `${rr}/room`, { roomId: picked, allowDirty: v.checked('dirty'), allowOverbooking: v.checked('over') })}
      extra={room.status === 'confirmed' && current && <button type="button" className="btn" onClick={() => void act('Nomor kamar dilepas', 'PUT', `${rr}/room`, { roomId: null }).catch(() => {})}>Lepas nomor kamar</button>}>
      <RoomPicker rooms={rooms} picked={picked} pick={setPicked} needClean={room.status === 'checked_in'} />
      {can('reservations:override') && choice && !choice.sameType && <Check name="over" label="Tetap izinkan bila tipe kamar ini penuh" />}
    </Form>;
  }}</Loaded></Dialog>;
}

interface Invoice {
  number: string; reservationId: string; voidedAt: string | null; voidReason: string | null;
  snapshot: {
    property: { name: string; address: string | null; city: string | null; phone: string | null; email: string | null }; guest: { name: string; email: string | null; phone: string | null };
    reservationCode: string; date: string; totalCharges: number; totalPayments: number; totalRefunds: number; balance: number;
    entries: { date: string; kind: string; category: string; description: string; net: number; taxes: { name: string; amount: number }[]; amount: number }[];
  };
}
export function InvoicePage({ id }: { id: string }) {
  const { base, money } = useHotel();
  const state = useApi<Invoice>(`${base}/invoices/${id}`);
  return <Loaded state={state}>{(inv) => {
    const s = inv.snapshot;
    const charges = s.entries.filter((e) => e.kind === 'charge');
    const taxes = new Map<string, number>();
    for (const e of charges) for (const t of e.taxes) taxes.set(t.name, (taxes.get(t.name) ?? 0) + t.amount);
    return <><div className="no-print page-head"><a className="back" href={`#/reservasi/${inv.reservationId}`}>Kembali ke reservasi</a><button className="btn primary" onClick={() => window.print()}>Cetak atau simpan PDF</button></div>
      <article className="invoice">{inv.voidedAt && <Note tone="bad">Invoice ini sudah dibatalkan: {inv.voidReason}</Note>}
        <header><div><h1>{s.property.name}</h1><p>{[s.property.address, s.property.city].filter(Boolean).join(', ')}<br />{[s.property.phone, s.property.email].filter(Boolean).join(', ')}</p></div><div><b>Invoice</b><p>{inv.number}<br />{dateShort(s.date)}</p></div></header>
        <p>Untuk <b>{s.guest.name}</b><br />Kode reservasi {s.reservationCode}</p>
        <table><thead><tr><th>Tanggal</th><th>Keterangan</th><th className="num">Harga</th></tr></thead><tbody>{charges.map((e, i) => <tr key={i}><td>{dayMonth(e.date)}</td><td>{e.description}</td><td className="num">{money(e.net)}</td></tr>)}</tbody></table>
        <dl className="totals"><div><dt>Subtotal</dt><dd>{money(charges.reduce((n, e) => n + e.net, 0))}</dd></div>{[...taxes].map(([n, a]) => <div key={n}><dt>{n}</dt><dd>{money(a)}</dd></div>)}<div className="big"><dt>Total</dt><dd>{money(s.totalCharges)}</dd></div>
          {s.entries.filter((e) => e.kind !== 'charge').map((e, i) => <div key={i}><dt>{e.kind === 'refund' ? 'Dikembalikan' : 'Dibayar'} {dayMonth(e.date)}, {methodText[e.category]}</dt><dd>{money(e.kind === 'refund' ? -e.amount : e.amount)}</dd></div>)}<div><dt>Sisa</dt><dd>{money(s.balance)}</dd></div></dl>
      </article></>;
  }}</Loaded>;
}
