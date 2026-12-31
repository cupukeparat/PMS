import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { cleanText } from '../format.ts';
import { Check, Choice, Dialog, Empty, Field, Form, Loaded, Note, Section, Select, useToast } from '../ui.tsx';
import { useHotel, type CheckInSop, type Reservation, type StayRoom } from './hotel.ts';

export interface FreeRoom { id: string; number: string; roomTypeName: string; housekeepingStatus: string; sameType: boolean }
export function RoomPicker({ rooms, picked, pick, needClean }: { rooms: FreeRoom[]; picked?: string; pick: (id: string) => void; needClean: boolean }) {
  const choice = rooms.find((x) => x.id === picked);
  return <>{rooms.length ? <div className="room-pick" role="radiogroup" aria-label="Nomor kamar">{rooms.map((x) => <label key={x.id} className={x.id === picked ? 'on' : ''}><input type="radio" name="room" value={x.id} checked={x.id === picked} onChange={() => pick(x.id)} /><b>{x.number}</b><small>{x.sameType ? '' : `${x.roomTypeName}, `}{cleanText[x.housekeepingStatus]}</small></label>)}</div> : <Empty>Tidak ada kamar yang kosong untuk tanggal ini.</Empty>}
    {choice && !choice.sameType && <Note>Tipe kamarnya berbeda dari yang dipesan. Harga tidak berubah.</Note>}
    {needClean && choice?.housekeepingStatus === 'dirty' && <Check name="dirty" label="Tetap pakai walau kamarnya belum dibersihkan" />}</>;
}

const idTypes = ['KTP', 'SIM', 'Paspor', 'KITAS'];
/** Check-in mengikuti SOP hotel: identitas dan titip kartu, nomor kamar, lalu langkah yang dicentang. */
export function CheckInDialog({ rr, room, r, close, act }: { rr: string; room: StayRoom; r: Reservation; close: () => void; act: (done: string, method: string, url: string, body?: object) => Promise<void> }) {
  const { base } = useHotel();
  const rooms = useApi<FreeRoom[]>(`${rr}/assignable-rooms`), sop = useApi<CheckInSop>(`${base}/check-in-sop`);
  const current = room.assignments.at(-1);
  const [picked, setPicked] = useState<string | undefined>(current?.roomId);
  // Kamar kedua dan seterusnya biasanya ditempati orang lain, jadi identitas pemesan tidak diisikan lagi.
  const g = r.rooms.some((x) => x.checkIn) ? undefined : r.guest;
  const [type, setType] = useState(g?.idType || 'KTP');
  return <Dialog title="Check-in" onClose={close}><Loaded state={sop}>{(s) => <Loaded state={rooms}>{(list) => {
    const choice = list.find((x) => x.id === picked);
    const need = s.identityRequired || s.cardDeposit === 'required';
    return <Form submit="Check-in" disabled={!choice} onSubmit={(v) => {
      const idNumber = v.text('idNumber');
      const card = v.text('card'), phone = v.text('phone');
      return act(`Tamu check-in di kamar ${choice!.number}`, 'POST', `${rr}/check-in`, {
        ...(picked !== current?.roomId && { roomId: picked }), allowDirty: v.checked('dirty'), stepsDone: v.all('step'),
        ...(idNumber && { identity: { name: v.text('name'), idType: type, idNumber } }),
        ...(phone && phone !== r.guest.phone && { phone }),
        ...(s.cardDeposit !== 'off' && { cardHeld: s.cardDeposit === 'required' ? v.checked('card') : card === 'ya' }),
      });
    }}>
      <h3 className="sop-head">1. Identitas tamu</h3>
      <Field label="Nama sesuai kartu" wide><input name="name" defaultValue={g?.name} maxLength={200} required /></Field>
      <Field label="Jenis kartu"><Select options={[...new Set([...idTypes, type])].map((t) => [t, t])} value={type} onChange={(e) => setType(e.target.value)} /></Field>
      <Field label="Nomor identitas" hint={type === 'KTP' ? '16 angka NIK' : undefined}><input key={type} name="idNumber" defaultValue={type === g?.idType ? g.idNumber ?? '' : ''} maxLength={100} autoComplete="off" required={need}
        {...(type === 'KTP' && { inputMode: 'numeric' as const, pattern: '(\\D*\\d){16}\\D*', title: 'Nomor KTP harus 16 angka' })} /></Field>
      <Field label="Nomor HP / WhatsApp" hint={r.guest.phone ? 'Dari reservasi. Cek ke tamu, perbaiki bila salah' : 'Belum ada di reservasi. Tanyakan ke tamu'} wide>
        <input name="phone" type="tel" defaultValue={r.guest.phone ?? ''} maxLength={50} autoComplete="off" required={s.phoneRequired} /></Field>
      {s.cardDeposit === 'ask' && <Choice name="card" label="Kartu dititipkan di hotel?" options={[['ya', 'Ya, simpan kartunya'], ['tidak', 'Tidak, kartu dikembalikan ke tamu']]} />}
      {s.cardDeposit === 'required' && <label className="check"><input type="checkbox" name="card" required /><span>Kartu sudah dititipkan dan disimpan</span></label>}
      <h3 className="sop-head">2. Nomor kamar</h3>
      <RoomPicker rooms={list} picked={picked} pick={setPicked} needClean />
      {s.steps.length > 0 && <><h3 className="sop-head">3. Langkah check-in</h3>
        <div className="field wide">{s.steps.map((x) => <label key={x.id} className="check"><input type="checkbox" name="step" value={x.id} required={x.required} /><span>{x.text}{!x.required && <small>Bila perlu</small>}</span></label>)}</div></>}
    </Form>;
  }}</Loaded>}</Loaded></Dialog>;
}

const deposits = { ask: 'Tanyakan, staf memilih ya atau tidak', required: 'Wajib dititipkan', off: 'Tidak menerima titipan kartu' };
export function SopTab() {
  const { base } = useHotel();
  const state = useApi<CheckInSop>(`${base}/check-in-sop`);
  return <Section title="SOP check-in"><p className="muted">Langkah ini muncul saat resepsionis menekan Check-in. Perubahan berlaku untuk check-in berikutnya; catatan lama tidak berubah.</p>
    <Loaded state={state}>{(s) => <SopForm sop={s} path={`${base}/check-in-sop`} />}</Loaded></Section>;
}
function SopForm({ sop, path }: { sop: CheckInSop; path: string }) {
  const toast = useToast();
  const [steps, setSteps] = useState(sop.steps);
  const set = (i: number, change: object) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...change } : s)));
  const up = (i: number) => setSteps(steps.map((s, j) => (j === i - 1 ? steps[i]! : j === i ? steps[i - 1]! : s)));
  return <Form submit="Simpan SOP" onSubmit={async (v) => {
    await api('PUT', path, { identityRequired: v.checked('identity'), phoneRequired: v.checked('phone'), cardDeposit: v.text('deposit'), steps });
    toast('SOP tersimpan');
  }}>
    <Check name="identity" label="Nomor identitas wajib dicatat" defaultChecked={sop.identityRequired} />
    <Check name="phone" label="Nomor HP tamu wajib ada" defaultChecked={sop.phoneRequired} />
    <Field label="Titip kartu identitas" hint="Kartu yang dititipkan ditanyakan lagi saat check-out" wide><Select name="deposit" options={deposits} defaultValue={sop.cardDeposit} /></Field>
    <fieldset className="field wide"><legend>Langkah yang dicentang resepsionis</legend>
      <ol className="sop-edit">{steps.map((s, i) => <li key={s.id}>
        <input aria-label={`Langkah ${i + 1}`} value={s.text} maxLength={300} required onChange={(e) => set(i, { text: e.target.value })} />
        <Check label="Wajib" checked={s.required} onChange={(e) => set(i, { required: e.target.checked })} />
        <button type="button" className="link" disabled={i === 0} onClick={() => up(i)}>Naikkan</button>
        <button type="button" className="link" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Hapus</button></li>)}</ol>
      {steps.length < 30 && <button type="button" className="btn" onClick={() => setSteps([...steps, { id: crypto.randomUUID(), text: '', required: false }])}>Tambah langkah</button>}
    </fieldset>
  </Form>;
}
