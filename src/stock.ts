import type { Tx } from './db.ts';

export interface StockDay { roomTypeId: string; date: string; total: number; sold: number; blocked: number; available: number }

/**
 * Kunci tipe kamar sebelum memeriksa lalu mengubah stok. Dua booking untuk tipe yang sama
 * jadi bergiliran, sehingga kamar terakhir tidak terjual dua kali. Urutan id mencegah deadlock.
 */
export async function lockRoomTypes(tx: Tx, ids: Iterable<string>): Promise<void> {
  await tx.many('select id from room_types where id = any($1) order by id for no key update', [[...new Set(ids)]]);
}

/** Stok selalu dihitung dari data sumber, jadi tidak ada angka salinan yang bisa melenceng. Bisa negatif bila overbooking. */
export function getStock(tx: Tx, roomTypeIds: string[] | null, from: string, to: string): Promise<StockDay[]> {
  return tx.many<StockDay>(
    `with r as (select room_type_id, count(*)::int n from rooms where active group by 1),
          s as (select room_type_id, date, count(*)::int n from reservation_nights
                where not released and date >= $2 and date < $3 group by 1, 2),
          b as (select rm.room_type_id, d::date as date, count(*)::int n
                from room_occupancies o join rooms rm on rm.id = o.room_id and rm.active
                cross join lateral generate_series(greatest(lower(o.period), $2::date), least(upper(o.period), $3::date) - 1, interval '1 day') d
                where o.block_reason is not null and o.period && daterange($2, $3) group by 1, 2)
     select t.id as room_type_id, d::date as date, coalesce(r.n, 0) as total, coalesce(s.n, 0) as sold, coalesce(b.n, 0) as blocked,
            coalesce(r.n, 0) - coalesce(s.n, 0) - coalesce(b.n, 0) as available
     from room_types t cross join generate_series($2::date, $3::date - 1, interval '1 day') d
     left join r on r.room_type_id = t.id
     left join s on s.room_type_id = t.id and s.date = d::date
     left join b on b.room_type_id = t.id and b.date = d::date
     where ($1::uuid[] is null or t.id = any($1)) order by t.id, d`, [roomTypeIds, from, to]);
}
