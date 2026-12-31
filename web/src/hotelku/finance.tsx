import { useRef, useState } from 'react';
import { api, errorText, useApi } from '../api.ts';
import { expenseCategories, expenseGroups, financeMethods, incomeCategories, receiptLimits } from '../../../src/finance.ts';
import { chargeText, dateShort, dayMonth, methodText } from '../format.ts';
import { Badge, Dialog, Empty, Field, Form, Loaded, MoneyInput, Note, Page, Section, Select, useToast } from '../ui.tsx';
import { Stat } from './dashboard.tsx';
import { Picture } from './housekeeping.tsx';
import { useHotel } from './hotel.ts';
import { Icon } from './icons.tsx';
import { shrink } from './image.ts';

type Kind = 'income' | 'expense';
interface Line { category: string; amount: number }
interface Summary { guest: Line[]; other: Line[]; expense: Line[]; totalIncome: number; totalExpense: number; profit: number; taxes: number; unpaid: { expense: number; income: number } }
interface FinanceEntry { id: string; kind: Kind; category: string; description: string; party: string | null; date: string; amount: number; paidOn: string | null; method: string | null; voidedAt: string | null; voidReason: string | null; createdByName: string | null; hasReceipt: boolean }

const words = {
  expense: { path: 'biaya', title: 'Biaya', add: 'Catat biaya', unpaid: 'Belum dibayar', paid: 'Sudah dibayar', paidOn: 'Tanggal bayar', party: 'Dibayar ke', partyHint: 'Misalnya PLN atau nama toko', example: 'Misalnya listrik bulan Januari' },
  income: { path: 'pendapatan', title: 'Pendapatan', add: 'Catat pendapatan', unpaid: 'Belum diterima', paid: 'Sudah diterima', paidOn: 'Tanggal terima', party: 'Diterima dari', partyHint: 'Boleh kosong', example: 'Misalnya sewa ruang rapat' },
} as const;
const nameOf = (kind: Kind, c: string) => (kind === 'expense' ? expenseCategories : incomeCategories)[c] ?? c;
const guestName = (c: string) => (c === 'room' ? 'Kamar' : chargeText[c] ?? c);
const shift = (month: string, by: number) => { const d = new Date(`${month}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + by); return d.toISOString().slice(0, 7); };
const monthLong = (m: string) => new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));

export function FinancePage({ tab }: { tab: string }) {
  const { hotel, base, can } = useHotel();
  const current = hotel.today.slice(0, 7);
  const [month, setMonth] = useState(current);
  const [edit, setEdit] = useState<{ kind: Kind; entry?: FinanceEntry }>();
  const [version, setVersion] = useState(0);
  const range = { from: `${month}-01`, to: `${shift(month, 1)}-01` };
  const summary = useApi<Summary>(`${base}/finance/summary`, range);
  const kind: Kind | undefined = tab === 'biaya' ? 'expense' : tab === 'pendapatan' ? 'income' : undefined;
  const saved = () => { setEdit(undefined); setVersion((v) => v + 1); void summary.reload(); };
  return <div className="fin"><Page title="Keuangan" sub="Biaya dan pendapatan hotel, dihitung per bulan." actions={can('finance:write') && <>
    <button className="btn" onClick={() => setEdit({ kind: 'income' })}>Catat pendapatan</button><button className="btn primary" onClick={() => setEdit({ kind: 'expense' })}>Catat biaya</button></>}>
    <div className="tabs">{[['', 'Ringkasan'], ['biaya', 'Biaya'], ['pendapatan', 'Pendapatan']].map(([path, name]) => <a key={path} href={`#/keuangan${path && `/${path}`}`} aria-current={(kind ? words[kind].path : '') === path ? 'page' : undefined}>{name}</a>)}</div>
    <div className="date-nav month-nav"><button className="btn" aria-label="Bulan sebelumnya" onClick={() => setMonth(shift(month, -1))}>‹</button><b aria-live="polite">{monthLong(month)}</b>
      <button className="btn" aria-label="Bulan berikutnya" disabled={month >= current} onClick={() => setMonth(shift(month, 1))}>›</button>{month !== current && <button className="btn" onClick={() => setMonth(current)}>Bulan ini</button>}</div>
    {!kind && <Loaded state={summary}>{(s) => <Overview s={s} running={month === current} />}</Loaded>}
    {kind === 'income' && <Loaded state={summary}>{(s) => <Breakdown title="Otomatis dari tagihan tamu" lines={s.guest.map((l) => [guestName(l.category), l.amount])} empty="Belum ada tagihan tamu bulan ini." note="Sebelum pajak dan service. Angka ini mengikuti tagihan di Reservasi, jadi tidak perlu dicatat lagi." />}</Loaded>}
    {kind && <Entries key={`${kind}${version}`} kind={kind} range={range} open={(entry) => setEdit({ kind, entry })} />}
    {edit && <EntryDialog key={edit.entry?.id ?? edit.kind} {...edit} onClose={() => setEdit(undefined)} saved={saved} />}
  </Page></div>;
}

function Breakdown({ title, lines, empty, note }: { title: string; lines: [string, number][]; empty: string; note?: string }) {
  const { money } = useHotel();
  const total = lines.reduce((s, [, n]) => s + n, 0);
  return <Section title={title}>{note && <p className="muted">{note}</p>}{lines.length ? <table><tbody>{lines.map(([name, n]) => <tr key={name}><td>{name}</td><td className="num muted">{Math.round((n / total) * 100)}%</td><td className="num">{money(n)}</td></tr>)}</tbody>
    <tfoot><tr><th>Total</th><th /><th className="num">{money(total)}</th></tr></tfoot></table> : <Empty>{empty}</Empty>}</Section>;
}
function Overview({ s, running }: { s: Summary; running: boolean }) {
  const { money } = useHotel();
  const fit = (n: number) => <span className="fit">{money(n)}</span>;
  return <>
    <div className="stats"><Stat icon="arrive" tone="c1" label="Pendapatan" value={fit(s.totalIncome)} sub="sebelum pajak dan service" /><Stat icon="leave" tone="c4" label="Biaya" value={fit(s.totalExpense)} sub="termasuk yang belum dibayar" />
      <Stat icon="finance" tone="c3" label={s.profit < 0 ? 'Rugi' : 'Laba'} value={fit(Math.abs(s.profit))} sub={running ? 'sementara, bulan masih berjalan' : 'pendapatan dikurangi biaya'} />
      <Stat icon="money" tone="c2" label="Belum dibayar" value={fit(s.unpaid.expense)} sub={s.unpaid.income ? `belum diterima ${money(s.unpaid.income)}` : 'dari semua bulan'} /></div>
    {!s.expense.length && <Note>Belum ada biaya di bulan ini, jadi labanya belum menggambarkan keadaan sebenarnya.</Note>}
    <div className="fin-cols">
      <Breakdown title="Pendapatan" lines={[...s.guest.map((l): [string, number] => [`${guestName(l.category)} (tamu)`, l.amount]), ...s.other.map((l): [string, number] => [nameOf('income', l.category), l.amount])]} empty="Belum ada pendapatan bulan ini." />
      <Breakdown title="Biaya" lines={s.expense.map((l) => [nameOf('expense', l.category), l.amount])} empty="Belum ada biaya bulan ini." />
    </div>
    <p className="fine">Pajak dan service yang ditagihkan ke tamu: {money(s.taxes)}. Jumlah ini dipisahkan dan tidak dihitung sebagai pendapatan.</p>
  </>;
}

function Entries({ kind, range, open }: { kind: Kind; range: { from: string; to: string }; open: (e: FinanceEntry) => void }) {
  const { base, money, can } = useHotel();
  const [unpaid, setUnpaid] = useState(false);
  const [category, setCategory] = useState('');
  const [receipt, setReceipt] = useState<FinanceEntry>();
  const state = useApi<FinanceEntry[]>(`${base}/finance/entries`, unpaid ? { kind, unpaid: 'true' } : { kind, ...range });
  const w = words[kind];
  return <Section title={kind === 'income' ? 'Pendapatan lain' : 'Daftar biaya'}>
    <div className="filters"><div className="chips">{[false, true].map((v) => <button key={String(v)} className={v === unpaid ? 'chip on' : 'chip'} aria-pressed={v === unpaid} onClick={() => setUnpaid(v)}>{v ? `${w.unpaid}, semua bulan` : 'Bulan terpilih'}</button>)}</div>
      <Select aria-label="Kategori" value={category} onChange={(e) => setCategory(e.target.value)} options={[['', 'Semua kategori'], ...Object.entries(kind === 'expense' ? expenseCategories : incomeCategories)]} /></div>
    <Loaded state={state}>{(all) => {
      const list = all.filter((e) => !category || e.category === category);
      if (!list.length) return <Empty>{unpaid ? 'Tidak ada yang menunggu pembayaran.' : `Belum ada catatan. Mulai dengan tombol ${w.add}.`}</Empty>;
      return <div className="scroll entries"><table><thead><tr><th>Tanggal</th><th>Keterangan</th><th>Status</th><th className="num">Jumlah</th><th /></tr></thead>
        <tbody>{list.map((e) => <tr key={e.id} className={e.voidedAt ? 'voided' : ''}><td>{dateShort(e.date)}</td><td><b>{e.description}</b><small className="block">{[nameOf(kind, e.category), e.party].filter(Boolean).join(', ')}</small>{e.voidedAt && <small className="block">Dibatalkan: {e.voidReason}</small>}</td>
          <td>{e.voidedAt ? <Badge tone="none">Dibatalkan</Badge> : e.paidOn ? <><Badge tone="inspected">{w.paid}</Badge><small className="block muted">{dayMonth(e.paidOn)}, {methodText[e.method!]}</small></> : <Badge tone="dirty">{w.unpaid}</Badge>}</td>
          <td className="num"><b>{money(e.amount)}</b></td><td><div className="actions">{e.hasReceipt && <button className="link" onClick={() => setReceipt(e)}>Bukti</button>}{!e.voidedAt && can('finance:write') && <button className="link" onClick={() => open(e)}>Ubah</button>}</div></td></tr>)}</tbody>
        <tfoot><tr><th colSpan={3}>Total</th><th className="num">{money(list.reduce((s, e) => s + (e.voidedAt ? 0 : e.amount), 0))}</th><th /></tr></tfoot></table></div>;
    }}</Loaded>
    {receipt && <Dialog title={receipt.description} onClose={() => setReceipt(undefined)}><Receipt e={receipt} /></Dialog>}</Section>;
}
function Receipt({ e }: { e: FinanceEntry }) {
  const { base } = useHotel();
  const state = useApi<{ contentType: string; data: string }>(`${base}/finance/entries/${e.id}/receipt`);
  return <Loaded state={state}>{(r) => <div className="shot-full"><Picture type={r.contentType} data={r.data} label={`Bukti ${e.description}`} /></div>}</Loaded>;
}

function EntryDialog({ kind, entry, onClose, saved }: { kind: Kind; entry?: FinanceEntry; onClose: () => void; saved: () => void }) {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const w = words[kind];
  const [paid, setPaid] = useState(entry ? entry.paidOn !== null : true);
  const [receipt, setReceipt] = useState<string>();
  const [reading, setReading] = useState(false);
  const [voiding, setVoiding] = useState(false);
  // Isi yang sama dikirim ulang dengan kunci yang sama, jadi sinyal putus tidak membuat catatan ganda.
  const last = useRef({ body: '', key: '' });
  const pick = async (file: File) => {
    setReading(true);
    try { setReceipt(await shrink(file, 1600, receiptLimits.image)); } catch (e) { toast(e instanceof Error ? e.message : errorText(e), true); }
    setReading(false);
  };
  if (voiding && entry) return <Dialog title={`Batalkan ${entry.description}`} onClose={onClose}><Form danger submit="Batalkan catatan" extra={<button type="button" className="btn" onClick={() => setVoiding(false)}>Kembali</button>}
    onSubmit={async (v) => { await api('POST', `${base}/finance/entries/${entry.id}/void`, { reason: v.text('reason') }); toast('Catatan dibatalkan'); saved(); }}>
    <p>Catatan tidak lagi dihitung, tetapi tetap terlihat di daftar.</p><Field label="Alasan" wide><input name="reason" maxLength={500} required autoFocus /></Field></Form></Dialog>;
  return <Dialog title={entry ? `Ubah ${w.title.toLowerCase()}` : w.add} onClose={onClose}><Form submit="Simpan" disabled={reading} extra={entry && <button type="button" className="btn danger-line" onClick={() => setVoiding(true)}>Batalkan catatan</button>}
    onSubmit={async (v) => {
      const body = { kind, category: v.text('category'), description: v.text('description'), party: v.nullable('party'), date: v.text('date'), amount: v.number('amount'), paidOn: paid ? v.text('paidOn') : null, method: paid ? v.text('method') : null, receipt };
      const text = JSON.stringify(body);
      if (last.current.body !== text) last.current = { body: text, key: crypto.randomUUID() };
      if (entry) await api('PUT', `${base}/finance/entries/${entry.id}`, body);
      else await api('POST', `${base}/finance/entries`, body, { idempotencyKey: last.current.key });
      toast(entry ? 'Tersimpan' : `${w.title} dicatat`); saved();
    }}>
    {kind === 'income' && !entry && <Note>Kamar dan layanan yang ada di tagihan tamu sudah masuk otomatis. Catat di sini hanya pendapatan lain.</Note>}
    <Field label="Jumlah"><MoneyInput name="amount" decimals={hotel.currencyDecimals} defaultValue={entry?.amount} required /></Field>
    <Field label="Tanggal" hint="Menentukan bulan laporan"><input name="date" type="date" max={hotel.today} defaultValue={entry?.date ?? hotel.today} required /></Field>
    <Field label="Kategori" wide><select name="category" defaultValue={entry?.category ?? ''} required><option value="" disabled>Pilih kategori</option>
      {kind === 'income' ? Object.entries(incomeCategories).map(([k, t]) => <option key={k} value={k}>{t}</option>) : Object.entries(expenseGroups).map(([g, list]) => <optgroup key={g} label={g}>{Object.entries(list).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</optgroup>)}</select></Field>
    <Field label="Keterangan" wide><input name="description" maxLength={300} placeholder={w.example} defaultValue={entry?.description} required /></Field>
    <Field label={w.party} hint={w.partyHint} wide><input name="party" maxLength={200} defaultValue={entry?.party ?? ''} /></Field>
    <fieldset className="field wide"><legend>Status</legend><div className="days">{[true, false].map((p) => <label key={String(p)}><input type="radio" name="status" checked={paid === p} onChange={() => setPaid(p)} /><span>{p ? w.paid : w.unpaid}</span></label>)}</div></fieldset>
    {paid && <><Field label={w.paidOn}><input name="paidOn" type="date" max={hotel.today} defaultValue={entry?.paidOn ?? hotel.today} required /></Field>
      <Field label="Cara bayar"><Select name="method" defaultValue={entry?.method ?? 'cash'} options={financeMethods.map((m): [string, string] => [m, methodText[m]!])} /></Field></>}
    <div className="field wide"><span>Foto nota atau bukti (boleh kosong)</span><div className="shots">{receipt && <Picture type={receipt.startsWith('/9j/') ? 'image/jpeg' : 'image/webp'} data={receipt} label="Foto bukti" />}
      <label className="photo-add"><input type="file" accept="image/*" disabled={reading} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} /><span><Icon name="camera" />{reading ? 'Memproses…' : receipt || entry?.hasReceipt ? 'Ganti foto' : 'Pilih foto'}</span></label></div></div>
  </Form></Dialog>;
}
