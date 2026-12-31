-- Fasilitas lengkap untuk hotel dan tiap tipe kamar, ditambah isian bebas. Pilihan yang sah ada di src/facilities.ts.
-- Fasilitas hotel pindah dari listings supaya bisa diisi sebelum profil situs dibuat.
alter table properties
  add column facilities text[] not null default '{}' check (cardinality(facilities) <= 100),
  add column facilities_other text[] not null default '{}' check (cardinality(facilities_other) <= 30);
alter table room_types
  add column facilities text[] not null default '{}' check (cardinality(facilities) <= 100),
  add column facilities_other text[] not null default '{}' check (cardinality(facilities_other) <= 30);
update properties p set facilities = l.facilities from listings l where l.property_id = p.id;
alter table listings drop column facilities;
