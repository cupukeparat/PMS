import { useState } from 'react';
import { api, errorText, useApi } from '../api.ts';
import { Badge, Check, Empty, Field, Form, Loaded, Note, Section, Select, useAction, useToast } from '../ui.tsx';
import { useHotel, type RoomType } from './hotel.ts';

const SITE: string = import.meta.env.VITE_PESAN_URL ?? 'https://pesan.bobohost.id';
interface Listing { slug: string; published: boolean; category: string; area: string | null; summary: string | null; description: string | null; houseRules: string | null; facilities: string[]; freeCancelDays: number | null }
interface Photo { id: string; roomTypeId: string | null }
interface Data { listing: Listing | null; photos: Photo[]; missing: string[] }

const categories = { kota: 'Pusat kota', pantai: 'Tepi pantai', gunung: 'Udara gunung', sawah: 'Dekat sawah', warisan: 'Rumah tradisional' };
const facilities = { wifi: 'Wi-Fi', ac: 'AC', parkir: 'Parkir', sarapan: 'Sarapan', kolam: 'Kolam renang', restoran: 'Restoran', spa: 'Spa', keluarga: 'Kamar keluarga' };
const cancel = { '': 'Tamu tidak bisa membatalkan sendiri', 0: 'Gratis sampai hari kedatangan', 1: 'Gratis sampai 1 hari sebelumnya', 2: 'Gratis sampai 2 hari sebelumnya', 3: 'Gratis sampai 3 hari sebelumnya', 7: 'Gratis sampai 7 hari sebelumnya', 14: 'Gratis sampai 14 hari sebelumnya' };
const slugOf = (name: string) => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

/** Perkecil di peramban: unggahan ringan, dan lokasi di dalam berkas foto ikut terbuang. */
async function shrink(file: File, side: number, quality: number): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} tidak bisa dibaca. Pakai foto JPEG, PNG, atau WebP.`); });
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  return canvas.toDataURL('image/jpeg', quality).split(',')[1]!;
}

function Photos({ title, hint, photos, roomTypeId, reload }: { title: string; hint: string; photos: Photo[]; roomTypeId: string | null; reload: () => Promise<void> }) {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const { busy, run } = useAction();
  const [progress, setProgress] = useState('');
  const upload = async (files: File[]) => {
    try {
      for (const [i, f] of files.entries()) {
        setProgress(`Mengunggah ${i + 1} dari ${files.length}…`);
        await api('POST', `${base}/listing/photos`, { roomTypeId, image: await shrink(f, 1600, 0.82), thumb: await shrink(f, 720, 0.75) });
      }
      toast(files.length > 1 ? `${files.length} foto ditambahkan` : 'Foto ditambahkan');
    } catch (e) { toast(e instanceof Error && e.name === 'Error' && !('status' in e) ? e.message : errorText(e), true); }
    setProgress(''); await reload();
  };
  return <div className="photo-group"><h3>{title}</h3><p className="muted">{hint}</p><ul className="photos">
    {photos.map((p, i) => <li key={p.id}><img src={`/v1/public/photos/${hotel.id}/${p.id}?size=thumb`} alt={`${title}, foto ${i + 1}`} loading="lazy" />
      <div>{i === 0 ? <Badge tone="confirmed">Utama</Badge> : <button type="button" className="link" disabled={busy} onClick={() => run(async () => { await api('POST', `${base}/listing/photos/${p.id}/first`); await reload(); })}>Jadikan utama</button>}
        <button type="button" className="link" disabled={busy} onClick={() => run(async () => { await api('DELETE', `${base}/listing/photos/${p.id}`); await reload(); }, 'Foto dihapus')}>Hapus</button></div></li>)}
    <li><label className="photo-add"><input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!!progress} onChange={(e) => { const files = [...e.target.files ?? []]; e.target.value = ''; if (files.length) void upload(files); }} />{progress || 'Tambah foto'}</label></li>
  </ul></div>;
}

export function ListingTab() {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const state = useApi<Data>(`${base}/listing`), types = useApi<RoomType[]>(`${base}/room-types`);
  return <Loaded state={state}>{({ listing: l, photos, missing }) => {
    const link = l && `${SITE}/hotel/${l.slug}`;
    return <>
      <Section title="Penjualan di situs pesan" actions={l?.published ? <Badge tone="checked_in">Tampil di situs</Badge> : <Badge tone="checked_out">Belum tampil</Badge>}>
        <p>Calon tamu mencari dan memesan kamar di <a href={SITE} target="_blank" rel="noreferrer">{SITE.replace('https://', '')}</a>. Pesanan langsung masuk ke Reservasi dan mengurangi stok. Tamu membayar di hotel.</p>
        {l?.published && link && <p><a href={link} target="_blank" rel="noreferrer">Lihat halaman hotel ini</a></p>}
        {missing.length > 0 && <Note tone="warn">Perlu dilengkapi sebelum bisa tampil: {missing.join(', ')}.</Note>}
      </Section>
      <Section title="Foto" count={photos.length}>
        <Photos title="Hotel" hint="Bangunan, lobi, kolam, dan sekitar hotel. Foto utama tampil di hasil pencarian." photos={photos.filter((p) => !p.roomTypeId)} roomTypeId={null} reload={state.reload} />
        {types.data?.filter((t) => t.active).map((t) => <Photos key={t.id} title={t.name} hint="Foto tipe kamar ini." photos={photos.filter((p) => p.roomTypeId === t.id)} roomTypeId={t.id} reload={state.reload} />)}
      </Section>
      <Section title="Profil hotel">
        <Form submit="Simpan" onSubmit={async (v) => {
          const days = v.text('freeCancelDays');
          await api('PUT', `${base}/listing`, { slug: v.text('slug'), published: v.checked('published'), category: v.text('category'), area: v.nullable('area'), summary: v.nullable('summary'), description: v.nullable('description'), houseRules: v.nullable('houseRules'), facilities: v.all('facility'), freeCancelDays: days === undefined ? null : Number(days) });
          toast('Tersimpan'); await state.reload();
        }}>
          <Field label="Alamat halaman" hint={`${SITE.replace('https://', '')}/hotel/… Huruf kecil, angka, dan tanda hubung`}><input name="slug" defaultValue={l?.slug ?? slugOf(hotel.name)} pattern="[a-z0-9]+(-[a-z0-9]+)*" title="Huruf kecil, angka, dan tanda hubung" minLength={3} maxLength={60} required /></Field>
          <Field label="Jenis tempat"><Select name="category" options={categories} defaultValue={l?.category} /></Field>
          <Field label="Daerah" hint="Misalnya Prawirotaman. Kota diambil dari tab Hotel"><input name="area" defaultValue={l?.area ?? ''} maxLength={200} /></Field>
          <Field label="Pembatalan oleh tamu"><Select name="freeCancelDays" options={Object.entries(cancel).sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : Number(a) - Number(b)))} defaultValue={l ? String(l.freeCancelDays ?? '') : '1'} /></Field>
          <Field label="Kalimat singkat" hint="Tampil di bawah nama hotel, paling banyak 120 huruf" wide><input name="summary" defaultValue={l?.summary ?? ''} maxLength={120} placeholder="Misalnya Penginapan tenang dekat stasiun" /></Field>
          <Field label="Deskripsi" wide><textarea name="description" rows={5} defaultValue={l?.description ?? ''} maxLength={5000} /></Field>
          <Field label="Aturan menginap" hint="Misalnya jam tenang, hewan peliharaan, atau deposit" wide><textarea name="houseRules" rows={3} defaultValue={l?.houseRules ?? ''} maxLength={2000} /></Field>
          <fieldset className="field wide"><legend>Fasilitas</legend><div className="facility-list">{Object.entries(facilities).map(([k, t]) => <label key={k} className="check"><input type="checkbox" name="facility" value={k} defaultChecked={l?.facilities.includes(k)} /><span>{t}</span></label>)}</div></fieldset>
          <Check name="published" label="Tampilkan dan jual di situs pesan" hint="Kalau dimatikan, hotel hilang dari situs. Pesanan yang sudah ada tetap berlaku." defaultChecked={l?.published} />
        </Form>
        {!photos.length && <Empty>Tambah minimal satu foto hotel sebelum menyalakan penjualan.</Empty>}
      </Section></>;
  }}</Loaded>;
}
