-- Pengaturan WhatsApp (Fonnte) dan pengguna: peran Satpam, nomor WhatsApp staf, penonaktifan, dan tautan reset password.
alter table memberships drop constraint memberships_role_check;
alter table memberships add constraint memberships_role_check check (role in ('owner','manager','receptionist','finance','housekeeping','security'));
alter table memberships add column phone text check (phone ~ '^[1-9][0-9]{8,14}$');
-- Staf yang dinonaktifkan tidak bisa membuka hotel, tetapi peran dan riwayatnya tetap ada. Owner hanya bisa dihapus.
alter table memberships add column disabled_at timestamptz check (disabled_at is null or property_id is not null);
alter table invitations drop constraint invitations_role_check;
alter table invitations add constraint invitations_role_check check (role in ('owner','manager','receptionist','finance','housekeeping','security'));
alter table invitations add column phone text check (phone ~ '^[1-9][0-9]{8,14}$');

-- Penerima pemberitahuan terakhir, supaya kamar yang sama tidak diberitahukan dua kali ke orang yang sama.
alter table housekeeping_tasks add column notified_to uuid references users on delete set null;

create table whatsapp_settings (
  property_id uuid primary key references properties,
  token_cipher bytea not null, -- AES-256-GCM, kuncinya di SECRET_KEY server
  token_hint text not null, -- 4 karakter terakhir, untuk mengenali token
  notify_tasks boolean not null default true,
  updated_at timestamptz not null default now()
);
-- Hanya hasil pengiriman. Isi pesan tidak disimpan karena bisa memuat tautan undangan atau reset password.
create table whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties,
  kind text not null check (kind in ('test','invite','reset','task')),
  recipient text not null,
  phone text not null,
  error text, -- null = diterima Fonnte
  created_at timestamptz not null default now()
);
create index on whatsapp_messages (property_id, created_at desc);
create table password_resets (
  token_hash text primary key,
  property_id uuid not null references properties,
  user_id uuid not null references users on delete cascade,
  created_by uuid not null references users on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index on password_resets (user_id);

do $$
declare t text;
begin
  foreach t in array array['whatsapp_settings','whatsapp_messages','password_resets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (property_id = app_uuid(''app.property_id'')) with check (property_id = app_uuid(''app.property_id''))', t);
  end loop;
end $$;
-- Pemegang tautan, dan pemilik akun saat mengganti password sendiri (untuk menghapus tautan lama).
create policy holder on password_resets using (token_hash = nullif(current_setting('app.reset_hash', true), '')) with check (false);
create policy own on password_resets using (user_id = app_uuid('app.user_id')) with check (false);
