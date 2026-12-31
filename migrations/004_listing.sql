-- Situs pesan kamar (pesan.bobohost.id): profil hotel, foto, dan pesanan dari situs.
-- Hanya menambah tabel dan kolom kosong; data yang sudah ada tidak berubah dan tidak ada hotel yang langsung tampil.

alter table room_types add column beds text, add column size_m2 smallint check (size_m2 between 1 and 2000);

create table listings (
  property_id uuid primary key references properties,
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  published boolean not null default false,
  category text not null check (category in ('pantai','gunung','sawah','kota','warisan')),
  area text, summary text, description text, house_rules text,
  facilities text[] not null default '{}' check (facilities <@ '{wifi,kolam,parkir,sarapan,ac,restoran,spa,keluarga}'::text[]),
  -- Batas batal gratis, dihitung mundur dari hari kedatangan; null = tidak bisa dibatalkan sendiri oleh tamu
  free_cancel_days smallint check (free_cancel_days between 0 and 60),
  updated_at timestamptz not null default now()
);
create table listing_photos (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  room_type_id uuid, -- null = foto hotel
  content_type text not null check (content_type in ('image/jpeg','image/png','image/webp')),
  image bytea not null check (octet_length(image) <= 2000000),
  thumb bytea not null check (octet_length(thumb) <= 400000),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique (property_id, id),
  foreign key (property_id, room_type_id) references room_types (property_id, id)
);
create index on listing_photos (property_id, position);
-- Tamu tidak punya akun; tautan bukti pemesanan berisi token rahasia, yang disimpan di sini hanya hash-nya.
create table web_bookings (
  reservation_id uuid primary key,
  property_id uuid not null references properties,
  token_hash text not null unique,
  payment text not null check (payment in ('hotel')),
  total bigint not null check (total >= 0),
  -- Aturan batal disalin saat memesan, jadi perubahan aturan hotel tidak mengubah pesanan lama
  free_cancel_until date,
  created_at timestamptz not null default now(),
  foreign key (property_id, reservation_id) references reservations (property_id, id)
);
create index on web_bookings (property_id, created_at);

do $$
declare t text;
begin
  foreach t in array array['listings','listing_photos','web_bookings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (property_id = app_uuid(''app.property_id'')) with check (property_id = app_uuid(''app.property_id''))', t);
  end loop;
end $$;
-- Hanya API publik yang mengisi app.public_site; tabel lain tetap tertutup sampai satu hotel dipilih.
create policy public_read on listings for select using (published and current_setting('app.public_site', true) = 'on');
create policy guest_read on web_bookings for select using (token_hash = nullif(current_setting('app.booking_hash', true), ''));
