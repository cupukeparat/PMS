export interface Tier { name: string; maxRooms: number | null; monthlyFee: number }
export interface Pricing { tiers: Tier[]; bookedRoomFee: number; feeBasis: 'booking' | 'night' }

/** Tagihan satu hotel untuk satu bulan. Hotel yang belum punya kamar belum ditagih. */
export function hotelBill(p: Pricing, roomCount: number, usage: { bookedRooms: number; soldNights: number }) {
  const tier = roomCount ? p.tiers.find((t) => t.maxRooms === null || roomCount <= t.maxRooms) : undefined;
  const subscription = tier?.monthlyFee ?? 0;
  const usageFee = tier ? (p.feeBasis === 'night' ? usage.soldNights : usage.bookedRooms) * p.bookedRoomFee : 0;
  return { tier: tier?.name ?? null, subscription, usageFee, total: subscription + usageFee };
}
