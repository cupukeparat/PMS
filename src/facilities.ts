// Daftar fasilitas yang bisa dicentang hotel. Kunci tersimpan di database: boleh menambah, jangan mengganti nama kunci.
export type Group = { title: string; items: Record<string, string> };

export const hotelFacilities: Group[] = [
  { title: 'Umum', items: { wifi: 'Wi-Fi di area umum', parkir: 'Parkir', parkir_bus: 'Parkir bus', spklu: 'Pengisian mobil listrik', lift: 'Lift', genset: 'Listrik cadangan (genset)', musala: 'Musala', atm: 'ATM', minimarket: 'Minimarket atau toko', taman: 'Taman', area_merokok: 'Area merokok', bebas_rokok: 'Seluruh gedung bebas rokok', difabel: 'Akses kursi roda' } },
  { title: 'Layanan', items: { resepsionis24: 'Resepsionis 24 jam', room_service: 'Layanan kamar (room service)', bersih_harian: 'Kamar dibersihkan setiap hari', titip_koper: 'Penitipan koper', laundry: 'Laundry', antar_bandara: 'Antar jemput bandara', antar_jemput: 'Antar jemput sekitar hotel', sewa_motor: 'Sewa motor', sewa_mobil: 'Sewa mobil', sewa_sepeda: 'Sepeda untuk tamu', tur: 'Bantuan tur dan tiket' } },
  { title: 'Makan dan minum', items: { sarapan: 'Sarapan', restoran: 'Restoran', kafe: 'Kafe', bar: 'Bar', makanan_halal: 'Makanan halal', dapur_bersama: 'Dapur bersama', bbq: 'Area barbeku', isi_air: 'Isi ulang air minum' } },
  { title: 'Santai dan olahraga', items: { kolam: 'Kolam renang', kolam_anak: 'Kolam renang anak', gym: 'Pusat kebugaran', spa: 'Spa', pijat: 'Pijat', sauna: 'Sauna', rooftop: 'Teras atap (rooftop)', akses_pantai: 'Akses langsung ke pantai', lapangan: 'Lapangan olahraga', karaoke: 'Karaoke' } },
  { title: 'Keluarga dan acara', items: { keluarga: 'Kamar keluarga', taman_bermain: 'Tempat bermain anak', hewan: 'Boleh membawa hewan', ruang_rapat: 'Ruang rapat', ballroom: 'Aula atau ballroom', ruang_kerja: 'Ruang kerja bersama' } },
  { title: 'Keamanan', items: { satpam24: 'Penjaga keamanan 24 jam', cctv: 'CCTV di area umum', apar: 'Alat pemadam api', p3k: 'Kotak P3K' } },
];
export const roomFacilities: Group[] = [
  { title: 'Kenyamanan', items: { ac: 'AC', kipas: 'Kipas angin', jendela: 'Jendela', balkon: 'Balkon atau teras', pemandangan: 'Pemandangan bagus', kedap_suara: 'Kedap suara', tirai_gelap: 'Tirai gelap', kelambu: 'Kelambu', sofa: 'Sofa atau ruang duduk', lemari: 'Lemari pakaian', setrika: 'Setrika', bebas_rokok_kamar: 'Kamar bebas rokok', pintu_penghubung: 'Pintu ke kamar sebelah', kasur_tambahan: 'Bisa tambah kasur', boks_bayi: 'Boks bayi' } },
  { title: 'Kamar mandi', items: { mandi_dalam: 'Kamar mandi dalam', mandi_bersama: 'Kamar mandi bersama', air_panas: 'Air panas', shower: 'Shower', bathtub: 'Bathtub', kloset_duduk: 'Kloset duduk', bidet: 'Semprotan bidet', handuk: 'Handuk', alat_mandi: 'Perlengkapan mandi', pengering_rambut: 'Pengering rambut', sandal: 'Sandal kamar' } },
  { title: 'Hiburan dan kerja', items: { wifi: 'Wi-Fi di kamar', tv: 'TV', tv_kabel: 'Saluran TV kabel atau satelit', smart_tv: 'Smart TV', meja_kerja: 'Meja kerja', telepon: 'Telepon', usb: 'Colokan USB' } },
  { title: 'Makan dan minum', items: { air_minum: 'Air minum gratis', teko: 'Teko listrik', teh_kopi: 'Teh dan kopi', kulkas: 'Kulkas', minibar: 'Minibar', dapur: 'Dapur kecil', microwave: 'Microwave' } },
  { title: 'Keamanan', items: { brankas: 'Brankas', kunci_kartu: 'Kunci kartu', detektor_asap: 'Detektor asap' } },
];
const keysOf = (groups: Group[]) => new Set(groups.flatMap((g) => Object.keys(g.items)));
export const hotelKeys = keysOf(hotelFacilities), roomKeys = keysOf(roomFacilities);

/** Fasilitas terpilih, dikelompokkan dan bernama, untuk ditampilkan. Isian bebas masuk kelompok terakhir. */
export function describe(groups: Group[], chosen: string[], other: string[]): { title: string; items: { key: string | null; label: string }[] }[] {
  const has = new Set(chosen);
  return [
    ...groups.map((g) => ({ title: g.title, items: Object.entries(g.items).filter(([k]) => has.has(k)).map(([key, label]) => ({ key: key as string | null, label })) })),
    { title: 'Lainnya', items: other.map((label) => ({ key: null, label })) },
  ].filter((g) => g.items.length);
}
