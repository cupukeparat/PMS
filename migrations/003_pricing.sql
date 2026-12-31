-- Harga layanan untuk hotel, diatur pengelola SaaS. Selalu tepat satu baris; semua uang dalam rupiah.
create table platform_pricing (
  id boolean primary key default true check (id),
  -- [{ name, maxRooms, monthlyFee }], urut dari hotel terkecil; maxRooms null = tanpa batas (baris terakhir)
  tiers jsonb not null,
  booked_room_fee bigint not null check (booked_room_fee >= 0),
  fee_basis text not null check (fee_basis in ('booking', 'night')),
  updated_at timestamptz not null default now()
);
-- Nilai awal masih usulan. Diisi sebelum RLS aktif karena pemilik tabel pun tunduk pada RLS.
insert into platform_pricing (tiers, booked_room_fee, fee_basis) values
  ('[{"name":"Kecil","maxRooms":19,"monthlyFee":460000},{"name":"Menengah","maxRooms":50,"monthlyFee":720000},{"name":"Besar","maxRooms":null,"monthlyFee":1450000}]', 9000, 'booking');
alter table platform_pricing enable row level security;
alter table platform_pricing force row level security;
create policy platform on platform_pricing
  using (exists (select 1 from platform_admins a where a.user_id = app_uuid('app.platform_user_id')))
  with check (exists (select 1 from platform_admins a where a.user_id = app_uuid('app.platform_user_id')));
