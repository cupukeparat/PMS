# PMS Hotel

PMS hotel multi-tenant (SaaS). Isi saat ini adalah **tahap 1, PMS inti**: hotel dan staf, kamar, harga, reservasi, tagihan tamu, invoice, dan housekeeping, beserta tampilan webnya di `web/`, ditambah API publik untuk situs pesan kamar ([bobo](https://github.com/cupukeparat/bobo)). Biaya dan pendapatan hotel dicatat di menu Keuangan. Koneksi Channex, komisi OTA otomatis, dan review belum ada.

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

## Tampilan web

Satu kode di `web/` (React, Vite) menghasilkan dua situs:

| Situs | Untuk | Coba di komputer sendiri (API sudah jalan) |
|---|---|---|
| admin.bobohost.id | Pengelola SaaS: pelanggan, undangan pemilik, pemakaian | `npm run dev:admin`, buka <http://localhost:5173> |
| hotelku.bobohost.id | Pemilik dan staf hotel | `npm run dev:hotelku`, buka <http://localhost:5174> |

```sh
cd web && npm ci
npm run build        # hasilnya web/dist/admin dan web/dist/hotelku
```

Saat mencoba di komputer sendiri, isi `VITE_HOTELKU_URL=http://localhost:5174` supaya tautan undangan dari admin mengarah ke situs yang benar.

Pengelola pertama dibuat lewat terminal server. Password sementaranya tampil sekali; perintah yang sama dengan `--reset-password` membuat password baru.

```sh
node --env-file=.env src/create-admin.ts email@contoh.com "Nama"
```

### Memasang ke server

1. `npm ci`, jalankan migrasi, lalu mulai ulang API. Isi `SECRET_KEY` sekali dengan `openssl rand -base64 32` (mengenkripsi token Fonnte; simpan salinannya di luar server). `ALLOW_SIGNUP=false` (pelanggan baru masuk lewat undangan admin) dan `TRUST_PROXY=true`.
2. Bangun `web/`, lalu pasang [`deploy/web.conf`](deploy/web.conf) di Nginx untuk kedua domain. Berkas itu hanya membuka `/v1`; `/docs` tetap tertutup.
3. Buat pengelola pertama.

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
| manager (di web: Admin) | Semua hal di satu hotel, kecuali mengatur pemilik dan manajer |
| receptionist | Reservasi, check-in/out, pembayaran, tutup kamar rusak, membagi tugas kebersihan |
| finance | Melihat reservasi; mencatat dan membatalkan tagihan, invoice; menu Keuangan |
| housekeeping | Tugas kebersihan, status kamar, dan laporan kerusakan, tanpa data tamu atau harga |
| security (Satpam) | Nama dan nomor kamar tamu yang datang dan pulang hari ini saja (`GET /gate`) |

## Susunan kode

- `migrations/`: skema database, dijalankan berurutan. Jangan ubah berkas yang sudah dipakai di produksi; tambahkan berkas baru.
- `src/modules/`: satu berkas per bagian. Integrasi Channex akan masuk sebagai submodul `src/modules/channex/`.
- `src/permissions.ts`: izin tiap peran, dipakai bersama oleh API dan tampilan web.
- `src/modules/platform.ts`: rute pengelola SaaS. Hanya membaca nama pelanggan, hotel, dan angka pemakaian; data tamu dan tagihan tidak dibuka. Harga layanan disimpan di `platform_pricing` dan dihitung oleh `src/pricing.ts`; hasilnya masih perkiraan, belum menjadi tagihan resmi.
- `src/modules/listing.ts`: profil, foto, dan fasilitas untuk situs pesan, diisi pemilik atau manajer. Foto tersimpan di database, paling banyak 25 MB per hotel (`photoLimits`).
- `src/modules/housekeeping.ts`: tugas harian, pembagian ke petugas, dan laporan kerusakan. Tugas dibaca dari keadaan kamar, tidak dibuat di awal hari; tabelnya hanya mencatat siapa mengerjakan dan kapan. Jangan menambah data tamu ke jawaban API di berkas ini.
- `src/modules/finance.ts`, `src/finance.ts`: biaya dan pendapatan di luar tagihan tamu, beserta kategorinya. Pendapatan tamu dihitung langsung dari `folio_entries` dan tidak disalin, jadi jangan dicatat dua kali. Pajak dan service tidak dihitung sebagai pendapatan.
- `src/fonnte.ts`, `src/modules/whatsapp.ts`, `src/modules/task-notice.ts`: pesan WhatsApp lewat Fonnte dengan token tiap hotel. Pesan dikirim setelah transaksi tersimpan (`after` di definisi rute). Hanya Owner yang bisa mengisi token. Token tidak pernah dikembalikan API atau ditulis ke log.
- `src/modules/access.ts`: siapa boleh mereset password siapa. Satu akun berlaku di semua hotel, jadi baca penjelasannya sebelum mengubah.
- `src/check-in-sop.ts`: SOP check-in bawaan; tiap hotel bisa menggantinya di Pengaturan. Tabel `check_in_records` menyimpan identitas tamu per kamar, titipan kartu, dan salinan langkah yang dikerjakan. Nomor identitas adalah data pribadi: jangan ditulis ke `audit_log` atau dikirim ke Housekeeping dan Satpam.
- `src/facilities.ts`: daftar fasilitas yang bisa dicentang. Menambah pilihan cukup di sini; situs pesan memakai nama yang dikirim API.
- `src/modules/public.ts`: API tanpa login untuk calon tamu (`/v1/public`). Hanya hotel yang ditayangkan yang terlihat. Harga dan stok memakai fungsi yang sama dengan reservasi staf; stok cadangan tidak dijual di sini.
- `src/context.ts`: login dan konteks hotel untuk setiap rute.

## Batasan yang diketahui

- Undangan dan reset password dikirim lewat WhatsApp bila token Fonnte diisi, atau tautannya disalin sendiri. Email belum ada.
- Lupa password: tautan dikirim ke WhatsApp akun bila token Fonnte dan nomornya terisi; bila tidak, staf meminta tautan ke Admin atau Owner. Akun yang dipakai di lebih dari satu perusahaan, dan staf yang bekerja di beberapa hotel, tidak dilayani otomatis (alasannya di `src/modules/access.ts`). Untuk pengelola SaaS, pakai `create-admin.ts --reset-password`.
- Tutup hari (`POST /night-audit`) dijalankan staf, belum otomatis. Check-out tetap menagihkan malam yang belum tertagih.
- Pesanan dari situs belum dikirim lewat email atau WhatsApp; staf melihatnya di halaman Hari ini.
- Pencarian di situs memeriksa hotel satu per satu. Cukup untuk puluhan hotel; di atas itu perlu disaring di database dulu.
- Foto disimpan di database (paling banyak 30 per hotel), jadi ikut tersalin saat backup.
- Foto kerusakan juga di database: paling banyak 3 per laporan dan 20 MB per hotel (`damageLimits`). Saat penuh, foto dari laporan yang paling lama selesai dihapus otomatis; laporannya tetap ada.
- Keuangan adalah laporan laba sederhana menurut tanggal catatan, bukan pembukuan lengkap: belum ada neraca, saldo kas, biaya berulang otomatis, atau ekspor. Foto bukti di database, paling banyak 50 MB per hotel (`receiptLimits`); saat penuh, foto baru ditolak dan tidak ada yang dihapus.
- Daftar tugas di HP petugas menyegar tiap 20 detik selama halaman terbuka. Pemberitahuan WhatsApp menunggu 30 detik di memori, jadi hilang bila server mulai ulang saat itu.
- Pembayaran hanya dicatat; belum terhubung ke payment gateway.
- Pembatasan percobaan login disimpan di memori, jadi berlaku per proses server.
