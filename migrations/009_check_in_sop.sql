-- SOP check-in tiap hotel. null = memakai SOP bawaan di src/check-in-sop.ts.
alter table properties add column check_in_sop jsonb;

-- Catatan check-in per kamar: identitas tamu yang menempati, titipan kartu, dan langkah yang dikerjakan.
create table check_in_records (
  reservation_room_id uuid primary key,
  property_id uuid not null references properties,
  guest_name text, id_type text, id_number text, -- pemegang kartu; bisa berbeda dari pemesan
  card_held boolean not null default false,
  card_returned_at timestamptz,
  card_returned_by uuid references users on delete set null,
  steps jsonb not null default '[]', -- salinan langkah saat itu: [{text, required, done}]
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  foreign key (property_id, reservation_room_id) references reservation_rooms (property_id, id),
  check ((guest_name is null) = (id_number is null) and (id_type is null) = (id_number is null)),
  check (not card_held or id_number is not null),
  check (card_returned_at is null or card_held)
);
create index on check_in_records (property_id) where card_held and card_returned_at is null;
alter table check_in_records enable row level security;
alter table check_in_records force row level security;
create policy tenant on check_in_records using (property_id = app_uuid('app.property_id')) with check (property_id = app_uuid('app.property_id'));
