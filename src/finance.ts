// Dipakai API untuk memeriksa isian dan tampilan web untuk pilihan kategori. Kode yang sudah dipakai jangan dihapus.
export const expenseGroups = {
  'Biaya penjualan kamar': { ota_commission: 'Komisi OTA', payment_fee: 'Biaya kartu dan payment gateway', marketing: 'Pemasaran' },
  'Biaya kamar terisi': { laundry: 'Laundry', amenities: 'Perlengkapan kamar (amenities)', food: 'Sarapan dan bahan makanan', daily_worker: 'Tenaga lepas' },
  'Biaya operasional': {
    salary: 'Gaji dan tunjangan', rent: 'Sewa tempat', electricity: 'Listrik', water: 'Air', gas: 'Gas', internet: 'Internet dan telepon', maintenance: 'Perbaikan dan perawatan',
    supplies: 'Alat kebersihan dan kantor', transport: 'Transportasi', software: 'Langganan aplikasi', insurance: 'Asuransi', license: 'Izin dan pajak usaha', other: 'Lainnya',
  },
} as const;
export const expenseCategories: Record<string, string> = Object.assign({}, ...Object.values(expenseGroups));
export const incomeCategories: Record<string, string> = { venue: 'Sewa ruang dan acara', restaurant: 'Restoran, bukan tamu menginap', parking: 'Parkir', space_rent: 'Sewa lahan atau kios', commission: 'Komisi dari pihak lain', other: 'Lainnya' };
export const financeMethods = ['cash', 'bank_transfer', 'card', 'qris', 'ewallet', 'other'] as const;
/** Bukti disimpan di database dan disk server terbatas. */
export const receiptLimits = { image: 200_000, total: 50_000_000 };
