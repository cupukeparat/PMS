import { api, useApi } from '../api.ts';
import { Badge, Check, Field, Form, Loaded, Note, Section, Select, useToast } from '../ui.tsx';
import { useHotel } from './hotel.ts';

const SITE: string = import.meta.env.VITE_PESAN_URL ?? 'https://pesan.bobohost.id';
interface Listing { slug: string; published: boolean; category: string; area: string | null; summary: string | null; description: string | null; houseRules: string | null; freeCancelDays: number | null }
interface Data { listing: Listing | null; missing: string[] }

const categories = { kota: 'Pusat kota', pantai: 'Tepi pantai', gunung: 'Udara gunung', sawah: 'Dekat sawah', warisan: 'Rumah tradisional' };
const cancel = { '': 'Tamu tidak bisa membatalkan sendiri', 0: 'Gratis sampai hari kedatangan', 1: 'Gratis sampai 1 hari sebelumnya', 2: 'Gratis sampai 2 hari sebelumnya', 3: 'Gratis sampai 3 hari sebelumnya', 7: 'Gratis sampai 7 hari sebelumnya', 14: 'Gratis sampai 14 hari sebelumnya' };
const slugOf = (name: string) => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

export function ListingTab() {
  const { base, hotel } = useHotel();
  const toast = useToast();
  const state = useApi<Data>(`${base}/listing`);
  return <Loaded state={state}>{({ listing: l, missing }) => {
    const link = l && `${SITE}/hotel/${l.slug}`;
    return <>
      <Section title="Penjualan di situs pesan" actions={l?.published ? <Badge tone="checked_in">Tampil di situs</Badge> : <Badge tone="checked_out">Belum tampil</Badge>}>
        <p>Calon tamu mencari dan memesan kamar di <a href={SITE} target="_blank" rel="noreferrer">{SITE.replace('https://', '')}</a>. Pesanan langsung masuk ke Reservasi dan mengurangi stok. Tamu membayar di hotel.</p>
        {l?.published && link && <p><a href={link} target="_blank" rel="noreferrer">Lihat halaman hotel ini</a></p>}
        {missing.length > 0 && <Note tone="warn">Perlu dilengkapi sebelum bisa tampil: {missing.join(', ')}.</Note>}
        <p>Foto dan fasilitas diisi di menu <a href="#/foto-fasilitas">Foto dan fasilitas</a>.</p>
      </Section>
      <Section title="Profil hotel">
        <Form submit="Simpan" onSubmit={async (v) => {
          const days = v.text('freeCancelDays');
          await api('PUT', `${base}/listing`, { slug: v.text('slug'), published: v.checked('published'), category: v.text('category'), area: v.nullable('area'), summary: v.nullable('summary'), description: v.nullable('description'), houseRules: v.nullable('houseRules'), freeCancelDays: days === undefined ? null : Number(days) });
          toast('Tersimpan'); await state.reload();
        }}>
          <Field label="Alamat halaman" hint={`${SITE.replace('https://', '')}/hotel/… Huruf kecil, angka, dan tanda hubung`}><input name="slug" defaultValue={l?.slug ?? slugOf(hotel.name)} pattern="[a-z0-9]+(-[a-z0-9]+)*" title="Huruf kecil, angka, dan tanda hubung" minLength={3} maxLength={60} required /></Field>
          <Field label="Jenis tempat"><Select name="category" options={categories} defaultValue={l?.category} /></Field>
          <Field label="Daerah" hint="Misalnya Prawirotaman. Kota diambil dari tab Hotel"><input name="area" defaultValue={l?.area ?? ''} maxLength={200} /></Field>
          <Field label="Pembatalan oleh tamu"><Select name="freeCancelDays" options={Object.entries(cancel).sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : Number(a) - Number(b)))} defaultValue={l ? String(l.freeCancelDays ?? '') : '1'} /></Field>
          <Field label="Kalimat singkat" hint="Tampil di bawah nama hotel, paling banyak 120 huruf" wide><input name="summary" defaultValue={l?.summary ?? ''} maxLength={120} placeholder="Misalnya Penginapan tenang dekat stasiun" /></Field>
          <Field label="Deskripsi" wide><textarea name="description" rows={5} defaultValue={l?.description ?? ''} maxLength={5000} /></Field>
          <Field label="Aturan menginap" hint="Misalnya jam tenang, hewan peliharaan, atau deposit" wide><textarea name="houseRules" rows={3} defaultValue={l?.houseRules ?? ''} maxLength={2000} /></Field>
          <Check name="published" label="Tampilkan dan jual di situs pesan" hint="Kalau dimatikan, hotel hilang dari situs. Pesanan yang sudah ada tetap berlaku." defaultChecked={l?.published} />
        </Form>
      </Section></>;
  }}</Loaded>;
}
