-- PMS inti (tahap 1).
-- Setiap tabel milik hotel punya property_id, RLS aktif, dan foreign key gabungan
-- (property_id, ...) supaya data satu hotel tidak bisa menunjuk data hotel lain.
-- Uang disimpan sebagai bilangan bulat satuan terkecil mata uang (IDR: rupiah, USD: sen).

create extension if not exists btree_gist;

create function app_uuid(name text) returns uuid language sql stable as
$$ select nullif(current_setting(name, true), '')::uuid $$;

-- ---------- Identitas ----------
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  name text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);
create table sessions (
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index on sessions (user_id);

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);
create table properties (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  name text not null,
  address text, city text, phone text, email text,
  timezone text not null default 'Asia/Jakarta',
  currency char(3) not null default 'IDR',
  currency_decimals smallint not null default 0 check (currency_decimals between 0 and 3),
  prices_include_tax boolean not null default false,
  check_in_time time not null default '14:00',
  check_out_time time not null default '12:00',
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
-- property_id null = berlaku untuk semua hotel dalam organisasi (khusus owner)
create table memberships (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  property_id uuid,
  user_id uuid not null references users on delete cascade,
  role text not null check (role in ('owner','manager','receptionist','finance','housekeeping')),
  created_at timestamptz not null default now(),
  foreign key (org_id, property_id) references properties (org_id, id),
  unique nulls not distinct (org_id, property_id, user_id),
  check ((role = 'owner') = (property_id is null))
);
create index on memberships (user_id);
create table invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  property_id uuid,
  email text not null check (email = lower(email)),
  role text not null check (role in ('owner','manager','receptionist','finance','housekeeping')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (org_id, property_id) references properties (org_id, id),
  check ((role = 'owner') = (property_id is null))
);

-- ---------- Pajak, kamar, harga ----------
create table taxes (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  name text not null,
  rate_bp integer not null check (rate_bp between 0 and 10000), -- 1000 = 10%
  compound boolean not null default false, -- true: dihitung dari harga + pungutan sebelumnya
  applies_to text[] not null default '{room,extra}' check (applies_to <@ '{room,extra}'::text[]),
  position integer not null default 0,
  active boolean not null default true,
  unique (property_id, id)
);
create table room_types (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  code text not null,
  name text not null,
  description text,
  base_occupancy smallint not null default 2 check (base_occupancy >= 1),
  max_adults smallint not null default 2 check (max_adults >= 1),
  max_children smallint not null default 0 check (max_children >= 0),
  channel_buffer smallint not null default 0 check (channel_buffer >= 0), -- stok cadangan, tidak dijual ke channel
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (property_id, id),
  unique (property_id, code)
);
create table rooms (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  room_type_id uuid not null,
  number text not null,
  floor text,
  housekeeping_status text not null default 'clean' check (housekeeping_status in ('clean','dirty','inspected')),
  active boolean not null default true,
  unique (property_id, id),
  unique (property_id, number),
  foreign key (property_id, room_type_id) references room_types (property_id, id)
);
create index on rooms (room_type_id);
create table rate_plans (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  room_type_id uuid not null,
  code text not null,
  name text not null,
  meal_plan text not null default 'room_only' check (meal_plan in ('room_only','breakfast','half_board','full_board','all_inclusive')),
  base_price bigint not null check (base_price >= 0),
  extra_adult_price bigint not null default 0 check (extra_adult_price >= 0),
  extra_child_price bigint not null default 0 check (extra_child_price >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (property_id, id),
  unique (property_id, code),
  unique (property_id, room_type_id, id),
  foreign key (property_id, room_type_id) references room_types (property_id, id)
);
-- Hanya tanggal yang berbeda dari bawaan paket harga; null = ikut bawaan
create table rate_days (
  property_id uuid not null references properties,
  rate_plan_id uuid not null,
  date date not null,
  price bigint check (price >= 0),
  min_stay smallint check (min_stay >= 1),
  max_stay smallint check (max_stay >= 1),
  closed_to_arrival boolean not null default false,
  closed_to_departure boolean not null default false,
  stop_sell boolean not null default false,
  primary key (rate_plan_id, date),
  foreign key (property_id, rate_plan_id) references rate_plans (property_id, id)
);

-- ---------- Tamu dan reservasi ----------
create table guests (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  name text not null,
  email text, phone text, nationality text, id_type text, id_number text, notes text,
  created_at timestamptz not null default now(),
  unique (property_id, id)
);
create index on guests (property_id, lower(name));
create table reservations (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  code text not null,
  guest_id uuid not null,
  source text not null check (source in ('direct','walk_in','phone','website','ota')),
  channel_name text,
  external_ref text,
  notes text,
  overbooked boolean not null default false,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  unique (property_id, id),
  unique (property_id, code),
  foreign key (property_id, guest_id) references guests (property_id, id)
);
create unique index on reservations (property_id, channel_name, external_ref) where external_ref is not null;
create index on reservations (guest_id);
create table reservation_rooms (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  reservation_id uuid not null,
  room_type_id uuid not null,  -- tipe yang dipesan
  rate_plan_id uuid not null,
  status text not null default 'confirmed' check (status in ('confirmed','checked_in','checked_out','cancelled','no_show')),
  arrival date not null,
  departure date not null check (departure > arrival),
  adults smallint not null check (adults >= 1),
  children smallint not null default 0 check (children >= 0),
  price_includes_tax boolean not null,
  checked_in_at timestamptz,
  checked_out_at timestamptz,
  unique (property_id, id),
  foreign key (property_id, reservation_id) references reservations (property_id, id),
  foreign key (property_id, room_type_id) references room_types (property_id, id),
  foreign key (property_id, room_type_id, rate_plan_id) references rate_plans (property_id, room_type_id, id)
);
create index on reservation_rooms (reservation_id);
create index on reservation_rooms (property_id, arrival);
create index on reservation_rooms (property_id, departure);
-- Satu baris per malam. Stok terjual = jumlah malam yang belum dilepas (released = false).
create table reservation_nights (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  reservation_room_id uuid not null,
  room_type_id uuid not null, -- tipe yang benar-benar dipakai (bisa berbeda setelah pindah kamar)
  date date not null,
  price bigint not null check (price >= 0),
  released boolean not null default false,
  unique (reservation_room_id, date),
  unique (property_id, id),
  foreign key (property_id, reservation_room_id) references reservation_rooms (property_id, id),
  foreign key (property_id, room_type_id) references room_types (property_id, id)
);
create index on reservation_nights (room_type_id, date) where not released;
-- Pemakaian kamar fisik: tamu menginap atau kamar rusak.
-- Exclusion constraint: satu kamar tidak mungkin dipakai dua kali pada malam yang sama.
create table room_occupancies (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  room_id uuid not null,
  period daterange not null check (not isempty(period) and lower(period) is not null and upper(period) is not null),
  reservation_room_id uuid,
  block_reason text,
  check ((reservation_room_id is null) = (block_reason is not null)),
  foreign key (property_id, room_id) references rooms (property_id, id),
  foreign key (property_id, reservation_room_id) references reservation_rooms (property_id, id),
  constraint room_not_double_used exclude using gist (room_id with =, period with &&)
);
create index on room_occupancies (reservation_room_id);

-- ---------- Tagihan ----------
create table folio_entries (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  reservation_id uuid not null,
  kind text not null check (kind in ('charge','payment','refund')),
  category text not null, -- charge: room, fnb, ...; payment/refund: cara bayar
  description text not null,
  business_date date not null,
  net_amount bigint not null,           -- sebelum pajak dan service
  amount bigint not null check (amount > 0 or (kind = 'charge' and amount >= 0)), -- total
  is_deposit boolean not null default false,
  reservation_night_id uuid,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references users on delete set null,
  void_reason text,
  unique (property_id, id),
  unique (reservation_night_id), -- satu malam hanya ditagih sekali, juga bila tagihannya sudah dibatalkan
  foreign key (property_id, reservation_id) references reservations (property_id, id),
  foreign key (property_id, reservation_night_id) references reservation_nights (property_id, id)
);
create index on folio_entries (reservation_id);
create index on folio_entries (property_id, business_date);
create table folio_entry_taxes (
  property_id uuid not null references properties,
  entry_id uuid not null,
  tax_id uuid not null,
  name text not null,
  rate_bp integer not null,
  amount bigint not null,
  primary key (entry_id, tax_id),
  foreign key (property_id, entry_id) references folio_entries (property_id, id),
  foreign key (property_id, tax_id) references taxes (property_id, id)
);
create table invoice_counters (
  property_id uuid not null references properties,
  year integer not null,
  last_number integer not null,
  primary key (property_id, year)
);
create table invoices (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  reservation_id uuid not null,
  number text not null,
  issued_at timestamptz not null default now(),
  issued_by uuid references users on delete set null,
  snapshot jsonb not null,
  voided_at timestamptz,
  void_reason text,
  unique (property_id, number),
  foreign key (property_id, reservation_id) references reservations (property_id, id)
);
create unique index one_active_invoice on invoices (reservation_id) where voided_at is null;

-- ---------- Pendukung ----------
create table idempotency_keys (
  property_id uuid not null references properties,
  scope text not null,
  key text not null,
  request_hash text not null,
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (property_id, scope, key)
);
create table audit_log (
  id bigint generated always as identity primary key,
  property_id uuid not null references properties,
  user_id uuid references users on delete set null,
  action text not null,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on audit_log (property_id, id desc);

-- ---------- Row Level Security ----------
do $$
declare t text;
begin
  foreach t in array array['taxes','room_types','rooms','rate_plans','rate_days','guests','reservations',
    'reservation_rooms','reservation_nights','room_occupancies','folio_entries','folio_entry_taxes',
    'invoice_counters','invoices','idempotency_keys','audit_log']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (property_id = app_uuid(''app.property_id'')) with check (property_id = app_uuid(''app.property_id''))', t);
  end loop;
  foreach t in array array['organizations','properties','memberships','invitations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
  end loop;
end $$;

-- app.org_id hanya diisi server setelah keanggotaan pengguna terbukti.
create policy tenant on memberships
  using (user_id = app_uuid('app.user_id') or org_id = app_uuid('app.org_id'))
  with check (org_id = app_uuid('app.org_id'));
create policy tenant on organizations
  using (id = app_uuid('app.org_id') or exists (
    select 1 from memberships m where m.org_id = organizations.id and m.user_id = app_uuid('app.user_id')))
  with check (id = app_uuid('app.org_id'));
create policy tenant on properties
  using (id = app_uuid('app.property_id') or exists (
    select 1 from memberships m where m.org_id = properties.org_id and m.user_id = app_uuid('app.user_id')
      and (m.property_id is null or m.property_id = properties.id)))
  with check (org_id = app_uuid('app.org_id'));
create policy tenant on invitations
  using (org_id = app_uuid('app.org_id') or token_hash = nullif(current_setting('app.invite_hash', true), ''))
  with check (org_id = app_uuid('app.org_id'));
