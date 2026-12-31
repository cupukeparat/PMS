-- Pengelola SaaS (admin.bobohost.id): melihat daftar pelanggan dan menonaktifkannya.
-- Data tamu, reservasi, dan tagihan hotel tetap tertutup oleh policy masing-masing tabel.

create table platform_admins (
  user_id uuid primary key references users on delete cascade,
  created_at timestamptz not null default now()
);
alter table platform_admins enable row level security;
alter table platform_admins force row level security;
create policy self on platform_admins
  using (user_id = app_uuid('app.platform_user_id'))
  with check (user_id = app_uuid('app.platform_user_id'));

alter table organizations add column suspended_at timestamptz;

create policy platform_read on organizations for select
  using (exists (select 1 from platform_admins a where a.user_id = app_uuid('app.platform_user_id')));
create policy platform_read on properties for select
  using (exists (select 1 from platform_admins a where a.user_id = app_uuid('app.platform_user_id')));
create policy platform_read on memberships for select
  using (exists (select 1 from platform_admins a where a.user_id = app_uuid('app.platform_user_id')));
