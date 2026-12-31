-- Menu Housekeeping: pembagian tugas kebersihan harian dan laporan kerusakan berfoto. Hanya menambah tabel.
-- Kotor atau bersihnya kamar tetap di rooms.housekeeping_status; tabel ini mencatat siapa mengerjakan dan kapan.
create table housekeeping_tasks (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  room_id uuid not null,
  date date not null,
  assigned_to uuid references users on delete set null,
  started_at timestamptz,
  finished_at timestamptz,
  finished_by uuid references users on delete set null,
  unique (property_id, room_id, date),
  foreign key (property_id, room_id) references rooms (property_id, id)
);
create table damage_reports (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  room_id uuid,
  place text, -- untuk area umum, misalnya lobi
  category text not null check (category in ('ac','lampu','air','tv','pintu','perabot','lainnya')),
  note text,
  reported_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  resolved_by uuid references users on delete set null,
  resolved_at timestamptz,
  unique (property_id, id),
  check ((room_id is null) = (place is not null)),
  foreign key (property_id, room_id) references rooms (property_id, id)
);
create index on damage_reports (property_id, created_at desc);
create table damage_photos (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  report_id uuid not null,
  content_type text not null check (content_type in ('image/jpeg','image/png','image/webp')),
  image bytea not null check (octet_length(image) <= 400000),
  thumb bytea not null check (octet_length(thumb) <= 60000),
  created_at timestamptz not null default now(),
  foreign key (property_id, report_id) references damage_reports (property_id, id)
);
create index on damage_photos (property_id, report_id);

do $$
declare t text;
begin
  foreach t in array array['housekeeping_tasks','damage_reports','damage_photos'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (property_id = app_uuid(''app.property_id'')) with check (property_id = app_uuid(''app.property_id''))', t);
  end loop;
end $$;
