import { z } from 'zod';
import { audit, type Ctx, type Route } from '../context.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { hotelFacilities, hotelKeys, roomFacilities, roomKeys } from '../facilities.ts';
import { id, text } from '../schemas.ts';

export const categories = ['pantai', 'gunung', 'sawah', 'kota', 'warisan'] as const;
// Foto tersimpan di database dan disk server terbatas, jadi dibatasi per berkas, per kelompok, dan per hotel.
export const photoLimits = { image: 600_000, thumb: 120_000, hotel: 20, roomType: 10, total: 25_000_000 };
const input = z.object({
  slug: z.string().min(3).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Pakai huruf kecil, angka, dan tanda hubung').describe('Alamat halaman hotel di situs'),
  published: z.boolean(), category: z.enum(categories),
  area: text().nullish(), summary: text(120).nullish(), description: text(5000).nullish(), houseRules: text(2000).nullish(),
  freeCancelDays: z.number().int().min(0).max(60).nullable().describe('Batal gratis sampai sekian hari sebelum datang; null = tamu tidak bisa membatalkan sendiri'),
});

/** Hal yang harus dilengkapi sebelum hotel boleh tampil di situs. */
async function missing(ctx: Ctx, l: { summary?: string | null; description?: string | null }): Promise<string[]> {
  const has = async (sql: string) => !!(await ctx.tx.one(`select 1 as ok where exists (${sql})`));
  return [
    ctx.property.currency !== 'IDR' && 'Mata uang hotel harus rupiah',
    !ctx.property.city && 'Kota (di tab Hotel)', !ctx.property.address && 'Alamat (di tab Hotel)', !ctx.property.phone && 'Telepon (di tab Hotel)',
    !l.summary && 'Kalimat singkat', !l.description && 'Deskripsi',
    !(await has('select 1 from listing_photos where room_type_id is null')) && 'Minimal satu foto hotel (di menu Foto dan fasilitas)',
    !(await has('select 1 from rate_plans p join room_types t on t.id = p.room_type_id join rooms r on r.room_type_id = t.id where p.active and t.active and r.active')) && 'Tipe kamar yang punya nomor kamar dan paket harga',
  ].filter((x) => x !== false);
}
export const photoList = (ctx: Ctx) => ctx.tx.many('select id, room_type_id from listing_photos order by position, created_at, id');

/** Jenis gambar dibaca dari isinya, bukan dari keterangan pengirim. */
function imageType(b: Buffer): string | undefined {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

export function listingRoutes(route: Route): void {
  const tag = 'Situs pesan';
  const get = async (ctx: Ctx) => {
    const listing = await ctx.tx.one('select * from listings');
    return { listing: listing ?? null, photos: await photoList(ctx), missing: await missing(ctx, listing ?? {}) };
  };
  route({ method: 'GET', url: '/listing', tag, summary: 'Profil hotel di situs pesan, foto, dan yang masih perlu dilengkapi', permission: 'property:write', handler: get });
  route({ method: 'PUT', url: '/listing', tag, summary: 'Simpan profil dan nyalakan atau matikan penjualan di situs', permission: 'property:write', body: input,
    handler: async (ctx, { body }) => {
      const lacks = body.published ? await missing(ctx, body) : [];
      if (lacks.length) throw badRequest('listing_incomplete', `Lengkapi dulu: ${lacks.join(', ')}`, lacks);
      const taken = conflict('slug_taken', 'Alamat halaman ini sudah dipakai hotel lain');
      const v = [ctx.propertyId, body.slug, body.published, body.category, body.area ?? null, body.summary ?? null, body.description ?? null, body.houseRules ?? null, body.freeCancelDays];
      await ctx.tx.many(
        `insert into listings (property_id, slug, published, category, area, summary, description, house_rules, free_cancel_days)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         on conflict (property_id) do update set slug = $2, published = $3, category = $4, area = $5, summary = $6, description = $7, house_rules = $8, free_cancel_days = $9, updated_at = now()`, v,
      ).catch((e) => { throw e.constraint === 'listings_slug_key' ? taken : e; });
      await audit(ctx, 'listing.update', null, { published: body.published, slug: body.slug });
      return get(ctx);
    } });

  // ---------- Fasilitas ----------
  const other = z.array(text(60).min(1)).max(30).default([]).transform((v) => v.filter((x, i) => v.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i));
  const chosen = z.object({ facilities: z.array(z.string().max(40)).max(100).transform((v) => [...new Set(v)]), other: other.describe('Isian bebas, satu fasilitas per butir') });
  const check = (keys: Set<string>, list: string[]) => { const bad = list.filter((k) => !keys.has(k)); if (bad.length) throw badRequest('unknown_facility', `Fasilitas tidak dikenal: ${bad.join(', ')}`); };
  route({ method: 'GET', url: '/facilities', tag, summary: 'Foto dan fasilitas hotel serta tiap tipe kamar, beserta daftar pilihannya', permission: 'property:write',
    handler: async (ctx) => ({
      choices: { hotel: hotelFacilities, room: roomFacilities }, limits: photoLimits,
      usedBytes: (await ctx.tx.one('select coalesce(sum(octet_length(image) + octet_length(thumb)), 0)::int as n from listing_photos'))!.n,
      hotel: { facilities: ctx.property.facilities, other: ctx.property.facilitiesOther },
      roomTypes: await ctx.tx.many('select id, name, facilities, facilities_other as other from room_types where active order by name'),
      photos: await photoList(ctx),
    }) });
  route({ method: 'PUT', url: '/facilities', tag, summary: 'Simpan fasilitas hotel', permission: 'property:write', body: chosen,
    handler: async (ctx, { body }) => {
      check(hotelKeys, body.facilities);
      await ctx.tx.many('update properties set facilities = $2, facilities_other = $3 where id = $1 returning id', [ctx.propertyId, body.facilities, body.other]);
      await audit(ctx, 'facilities.update', null, { count: body.facilities.length + body.other.length });
      return { ok: true };
    } });
  route({ method: 'PUT', url: '/facilities/:roomTypeId', tag, summary: 'Simpan fasilitas satu tipe kamar', permission: 'property:write', params: z.object({ roomTypeId: id }), body: chosen,
    handler: async (ctx, { params, body }) => {
      check(roomKeys, body.facilities);
      const t = await ctx.tx.one('update room_types set facilities = $2, facilities_other = $3 where id = $1 returning name', [params.roomTypeId, body.facilities, body.other]);
      if (!t) throw notFound('Tipe kamar');
      await audit(ctx, 'facilities.update', params.roomTypeId, { name: t.name, count: body.facilities.length + body.other.length });
      return { ok: true };
    } });

  // ---------- Foto ----------
  const base64 = (max: number) => z.string().max(Math.ceil(max / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/).transform((s) => Buffer.from(s, 'base64'));
  route({ method: 'POST', url: '/listing/photos', tag, summary: 'Tambah foto hotel atau foto tipe kamar (JPEG, PNG, atau WebP dalam base64)', permission: 'property:write', bodyLimit: 1_100_000,
    body: z.object({ roomTypeId: id.nullish(), image: base64(photoLimits.image).describe('Paling besar 600 KB; sisi terpanjang sekitar 1600 piksel'), thumb: base64(photoLimits.thumb).describe('Versi kecil, sekitar 640 piksel') }),
    handler: async (ctx, { body }) => {
      const type = imageType(body.image);
      if (!type || imageType(body.thumb) !== type) throw badRequest('not_an_image', 'Berkas ini bukan foto JPEG, PNG, atau WebP');
      // Kunci baris hotel supaya batas jumlah foto tetap berlaku saat beberapa foto dikirim bersamaan.
      await ctx.tx.one('select id from properties where id = $1 for no key update', [ctx.propertyId]);
      const n = (await ctx.tx.one('select count(*) filter (where room_type_id is not distinct from $1)::int as n, coalesce(max(position), 0) as last, coalesce(sum(octet_length(image) + octet_length(thumb)), 0)::int as bytes from listing_photos', [body.roomTypeId ?? null]))!;
      const max = body.roomTypeId ? photoLimits.roomType : photoLimits.hotel;
      if (n.n >= max) throw conflict('too_many_photos', `Paling banyak ${max} foto ${body.roomTypeId ? 'per tipe kamar' : 'hotel'}. Hapus salah satu dulu`);
      if (n.bytes + body.image.length + body.thumb.length > photoLimits.total) throw conflict('photo_space_full', `Tempat foto hotel ini sudah penuh (${photoLimits.total / 1e6} MB). Hapus beberapa foto dulu`);
      if (body.roomTypeId && !(await ctx.tx.one('select 1 as ok from room_types where id = $1', [body.roomTypeId]))) throw notFound('Tipe kamar');
      const p = (await ctx.tx.one('insert into listing_photos (property_id, room_type_id, content_type, image, thumb, position) values ($1,$2,$3,$4,$5,$6) returning id, room_type_id',
        [ctx.propertyId, body.roomTypeId ?? null, type, body.image, body.thumb, n.last + 1]))!;
      await audit(ctx, 'listing.photo_add', p.id, {});
      return p;
    } });
  const params = z.object({ photoId: id });
  route({ method: 'POST', url: '/listing/photos/:photoId/first', tag, summary: 'Jadikan foto utama', permission: 'property:write', params,
    handler: async (ctx, { params }) => {
      if (!(await ctx.tx.one('update listing_photos set position = (select min(position) - 1 from listing_photos) where id = $1 returning id', [params.photoId]))) throw notFound('Foto');
      return { ok: true };
    } });
  route({ method: 'DELETE', url: '/listing/photos/:photoId', tag, summary: 'Hapus foto', permission: 'property:write', params,
    handler: async (ctx, { params }) => {
      const p = await ctx.tx.one('delete from listing_photos where id = $1 returning id, room_type_id', [params.photoId]);
      if (!p) throw notFound('Foto');
      const l = await ctx.tx.one('select published from listings');
      if (l?.published && !p.roomTypeId && !(await ctx.tx.one('select 1 as ok from listing_photos where room_type_id is null limit 1')))
        throw conflict('last_photo', 'Hotel yang sedang tampil di situs perlu minimal satu foto. Tambah foto baru dulu');
      await audit(ctx, 'listing.photo_remove', p.id, {});
      return { ok: true };
    } });
}
