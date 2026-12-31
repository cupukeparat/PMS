-- Menu Keuangan: biaya dan pendapatan di luar tagihan tamu. Pendapatan tamu tetap dibaca dari folio_entries, tidak disalin ke sini.
create table finance_entries (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  kind text not null check (kind in ('income','expense')),
  category text not null, -- daftarnya di src/finance.ts
  description text not null,
  party text, -- pemasok, atau yang membayar untuk pendapatan
  date date not null, -- tanggal terjadinya; menentukan bulan laporan
  amount bigint not null check (amount > 0),
  paid_on date, -- null = belum dibayar atau belum diterima
  method text check (method in ('cash','bank_transfer','card','qris','ewallet','other')),
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references users on delete set null,
  void_reason text,
  unique (property_id, id),
  check ((paid_on is null) = (method is null))
);
create index on finance_entries (property_id, date);
create table finance_receipts (
  entry_id uuid primary key,
  property_id uuid not null references properties,
  content_type text not null check (content_type in ('image/jpeg','image/png','image/webp')),
  image bytea not null check (octet_length(image) <= 200000),
  created_at timestamptz not null default now(),
  foreign key (property_id, entry_id) references finance_entries (property_id, id)
);
create index on finance_receipts (property_id);

do $$
declare t text;
begin
  foreach t in array array['finance_entries','finance_receipts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (property_id = app_uuid(''app.property_id'')) with check (property_id = app_uuid(''app.property_id''))', t);
  end loop;
end $$;
