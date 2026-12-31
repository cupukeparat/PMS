import { useState } from 'react';
import { api, errorText, useApi } from '../api.ts';
import { Badge, Field, Form, Loaded, Note, Page, Section, useAction, useToast } from '../ui.tsx';
import { useHotel } from './hotel.ts';

interface Photo { id: string; roomTypeId: string | null }
interface Group { title: string; items: Record<string, string> }
interface Chosen { facilities: string[]; other: string[] }
interface Limits { image: number; thumb: number; hotel: number; roomType: number; total: number }
interface Data { choices: { hotel: Group[]; room: Group[] }; limits: Limits; usedBytes: number; hotel: Chosen; roomTypes: (Chosen & { id: string; name: string })[]; photos: Photo[] }

/**
 * Perkecil di peramban sampai muat di batas server: unggahan ringan, disk hemat, dan lokasi di dalam berkas foto ikut terbuang.
 * WebP lebih kecil; peramban yang tidak bisa membuatnya memakai JPEG.
 */
async function shrink(file: File, side: number, limit: number): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} tidak bisa dibaca. Pakai foto JPEG, PNG, atau WebP.`); });
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d')!;
  try {
    for (let size = side; size >= side / 4; size *= 0.8) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.8, 0.65]) {
        const webp = canvas.toDataURL('image/webp', quality), url = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', quality);
        const data = url.split(',')[1]!;
        if (data.length * 0.75 <= limit) return data;
      }
    }
  } finally { bitmap.close(); }
  throw new Error(`${file.name} terlalu besar. Coba foto lain.`);
}

function Photos({ title, hint, photos, max, limits, roomTypeId, reload }: { title: string; hint: string; photos: Photo[]; max: number; limits: Limits; roomTypeId: string | null; reload: () => Promise<void> }) {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const { busy, run } = useAction();
  const [progress, setProgress] = useState('');
  const upload = async (files: File[]) => {
    try {
      for (const [i, f] of files.entries()) {
        setProgress(`Mengunggah ${i + 1} dari ${files.length}…`);
        await api('POST', `${base}/listing/photos`, { roomTypeId, image: await shrink(f, 1600, limits.image), thumb: await shrink(f, 640, limits.thumb) });
      }
      toast(files.length > 1 ? `${files.length} foto ditambahkan` : 'Foto ditambahkan');
    } catch (e) { toast(e instanceof Error && e.name === 'Error' && !('status' in e) ? e.message : errorText(e), true); }
    setProgress(''); await reload();
  };
  return <Section title={title} actions={<span className="muted">{photos.length} dari {max} foto</span>}><p className="muted">{hint}</p><ul className="photos">
    {photos.map((p, i) => <li key={p.id}><img src={`/v1/public/photos/${hotel.id}/${p.id}?size=thumb`} alt={`${title} ${i + 1}`} loading="lazy" />
      <div>{i === 0 ? <Badge tone="confirmed">Utama</Badge> : <button type="button" className="link" disabled={busy} onClick={() => run(async () => { await api('POST', `${base}/listing/photos/${p.id}/first`); await reload(); })}>Jadikan utama</button>}
        <button type="button" className="link" disabled={busy} onClick={() => run(async () => { await api('DELETE', `${base}/listing/photos/${p.id}`); await reload(); }, 'Foto dihapus')}>Hapus</button></div></li>)}
    {photos.length < max && <li><label className="photo-add"><input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!!progress} onChange={(e) => { const files = [...e.target.files ?? []]; e.target.value = ''; if (files.length) void upload(files); }} />{progress || 'Tambah foto'}</label></li>}
  </ul></Section>;
}

function Facilities({ title, groups, value, path, reload }: { title: string; groups: Group[]; value: Chosen; path: string; reload: () => Promise<void> }) {
  const { base } = useHotel();
  const toast = useToast();
  return <Section title={title} actions={<span className="muted">{value.facilities.length + value.other.length} tersimpan</span>}>
    <Form submit="Simpan fasilitas" onSubmit={async (v) => {
      await api('PUT', `${base}/${path}`, { facilities: v.all('facility'), other: (v.text('other') ?? '').split('\n').map((x) => x.trim()).filter(Boolean) });
      toast('Fasilitas tersimpan'); await reload();
    }}>
      <div className="field wide">{groups.map((g) => <fieldset key={g.title} className="field facility-group"><legend>{g.title}</legend><div className="facility-list">{Object.entries(g.items).map(([k, t]) => <label key={k} className="check"><input type="checkbox" name="facility" value={k} defaultChecked={value.facilities.includes(k)} /><span>{t}</span></label>)}</div></fieldset>)}</div>
      <Field label="Fasilitas lain" hint="Yang belum ada di daftar. Tulis satu fasilitas per baris, paling banyak 60 huruf" wide><textarea name="other" rows={3} defaultValue={value.other.join('\n')} placeholder={'Misalnya:\nKolam pemancingan'} /></Field>
    </Form></Section>;
}

/** Foto dan fasilitas hotel serta tiap tipe kamar; semuanya tampil di situs pesan. */
export function PhotosPage({ tab }: { tab: string }) {
  const { base } = useHotel();
  const state = useApi<Data>(`${base}/facilities`);
  return <Page title="Foto dan fasilitas" sub="Dilihat calon tamu di situs pesan. Pilih hotel atau tipe kamar, lalu isi foto dan fasilitasnya."><Loaded state={state}>{(d) => {
    const type = d.roomTypes.find((t) => t.id === tab), count = (id: string | null) => d.photos.filter((p) => p.roomTypeId === id).length;
    const mine = d.photos.filter((p) => p.roomTypeId === (type?.id ?? null)), common = { photos: mine, limits: d.limits, roomTypeId: type?.id ?? null, reload: state.reload };
    return <><div className="tabs">{[{ id: '', name: 'Hotel' }, ...d.roomTypes].map((t) => <a key={t.id} href={`#/foto-fasilitas${t.id && `/${t.id}`}`} aria-current={t.id === (type?.id ?? '') ? 'page' : undefined}>{t.name}<span className="count">{count(t.id || null)}</span></a>)}</div>
      {!d.roomTypes.length && <Note>Buat <a href="#/pengaturan/tipe-kamar">tipe kamar</a> dulu supaya foto dan fasilitas kamar bisa diisi.</Note>}
      {type ? <div key={type.id}><Photos title={`Foto ${type.name}`} hint="Kasur, kamar mandi, dan pemandangan dari kamar. Foto utama tampil di pilihan kamar." max={d.limits.roomType} {...common} />
        <Facilities title={`Fasilitas ${type.name}`} groups={d.choices.room} value={type} path={`facilities/${type.id}`} reload={state.reload} /></div>
        : <div key="hotel"><Photos title="Foto hotel" hint="Bangunan, lobi, kolam, dan sekitar hotel. Foto utama tampil di hasil pencarian." max={d.limits.hotel} {...common} />
          <Facilities title="Fasilitas hotel" groups={d.choices.hotel} value={d.hotel} path="facilities" reload={state.reload} /></div>}
      <p className="fine">Foto diperkecil otomatis. Tempat foto terpakai {(d.usedBytes / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 })} dari {d.limits.total / 1e6} MB.</p></>;
  }}</Loaded></Page>;
}
