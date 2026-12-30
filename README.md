# PMS Hotel: backend

Backend PMS hotel multi-tenant (SaaS). Isi saat ini adalah **tahap 1, PMS inti**: hotel dan staf, kamar, harga, reservasi, tagihan tamu, invoice, dan housekeeping. Koneksi Channex, biaya operasional, review, dan API untuk situs penjualan belum ada.

Teknologi: TypeScript di Node.js 22 (dijalankan langsung, tanpa build), Fastify, PostgreSQL 16.

## Menjalankan

Dengan Docker:

```sh
docker compose up --build
```

Tanpa Docker (perlu Node.js 22.18+ dan PostgreSQL 16, dengan database `pms` yang sudah dibuat):

```sh
npm ci
cp .env.example .env            # lalu sesuaikan
node --env-file=.env src/migrate.ts
npm run dev
```

Dokumentasi API interaktif: <http://localhost:3000/docs>

Urutan pertama kali: `POST /v1/auth/register`, `POST /v1/properties`, lalu tambahkan pajak, tipe kamar, nomor kamar, dan paket harga. Setelah itu reservasi bisa dibuat.

## Tes

Tes membuat database sementara `pms_test_*`, jadi perlu akses superuser PostgreSQL:

```sh
TEST_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres npm test
npm run typecheck
```

## Aturan penting

- **Isolasi hotel.** Tiap permintaan berjalan dalam satu transaksi dengan `app.property_id`, dan PostgreSQL Row Level Security menyaring semua tabel. Aplikasi menolak jalan bila role database-nya superuser atau pemilik tabel. Tabel baru wajib punya `property_id`, RLS, dan foreign key gabungan `(property_id, ...)`; `test/isolation.test.ts` memeriksanya.
- **Stok** dihitung langsung dari reservasi dan kamar rusak, tidak disimpan sebagai angka. Kode yang mengurangi stok harus memanggil `lockRoomTypes` sebelum memeriksanya.
- **Urutan kunci:** reservasi, lalu tipe kamar, lalu kamar.
- **Uang** berupa bilangan bulat satuan terkecil mata uang: IDR = rupiah, USD = sen.
- **Tagihan** tidak pernah dihapus, hanya dibatalkan (void). Setelah invoice terbit, tagihan terkunci.
- **Tanggal** mengikuti zona waktu hotel. Tanggal keberangkatan tidak dihitung sebagai malam.

## Peran

| Peran | Akses |
|---|---|
| owner | Semua hotel dalam perusahaannya |
| manager | Semua hal di satu hotel, kecuali mengatur pemilik dan manajer |
| receptionist | Reservasi, check-in/out, pembayaran, tutup kamar rusak |
| finance | Melihat reservasi; mencatat dan membatalkan tagihan, invoice |
| housekeeping | Status kamar, tanpa data tamu |

## Susunan kode

- `migrations/`: skema database, dijalankan berurutan. Jangan ubah berkas yang sudah dipakai di produksi; tambahkan berkas baru.
- `src/modules/`: satu berkas per bagian. Integrasi Channex akan masuk sebagai submodul `src/modules/channex/`.
- `src/context.ts`: login, peran, dan konteks hotel untuk setiap rute.

## Batasan yang diketahui

- Undangan staf dan lupa password belum mengirim email; token undangan dikembalikan ke pengundang untuk diteruskan.
- Tutup hari (`POST /night-audit`) dijalankan staf, belum otomatis. Check-out tetap menagihkan malam yang belum tertagih.
- Pembayaran hanya dicatat; belum terhubung ke payment gateway.
- Pembatasan percobaan login disimpan di memori, jadi berlaku per proses server.
