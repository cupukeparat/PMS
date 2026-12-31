import { createContext, useContext } from 'react';
import { can, type Permission, type Role } from '../../../src/permissions.ts';
import { money } from '../format.ts';

export interface HotelData {
  id: string; name: string; role: Role; today: string; currency: string; currencyDecimals: number; pricesIncludeTax: boolean; timezone: string;
  address: string | null; city: string | null; phone: string | null; email: string | null; checkInTime: string; checkOutTime: string;
}
export interface RoomType { id: string; code: string; name: string; description: string | null; baseOccupancy: number; maxAdults: number; maxChildren: number; channelBuffer: number; beds: string | null; sizeM2: number | null; active: boolean; roomCount: number }
export interface Room { id: string; roomTypeId: string; roomTypeName: string; number: string; floor: string | null; active: boolean }
export interface RatePlan { id: string; roomTypeId: string; code: string; name: string; mealPlan: string; basePrice: number; extraAdultPrice: number; extraChildPrice: number; active: boolean }
export interface Tax { id: string; name: string; rateBp: number; compound: boolean; appliesTo: string[]; position: number; active: boolean }
export interface StayRow {
  reservationRoomId: string; reservationId: string; code: string; guestName: string; status: string; arrival: string; departure: string; source: string; channelName: string | null;
  adults: number; children: number; roomTypeName: string; roomNumber: string | null; overbooked: boolean;
}
export interface Assignment { roomId: string; number: string; from: string; to: string }
export interface StayRoom {
  id: string; status: string; arrival: string; departure: string; adults: number; children: number; roomTypeName: string; ratePlanName: string;
  nights: { date: string; price: number; released: boolean }[]; assignments: Assignment[]; checkIn: CheckInRecord | null;
}
export interface CheckInRecord {
  guestName: string | null; idType: string | null; idNumber: string | null; cardHeld: boolean; cardReturnedAt: string | null;
  steps: { text: string; required: boolean; done: boolean }[]; by: string | null; at: string;
}
export interface CheckInSop { identityRequired: boolean; phoneRequired: boolean; cardDeposit: 'off' | 'ask' | 'required'; steps: { id: string; text: string; required: boolean }[] }
export interface Guest { id: string; name: string; email: string | null; phone: string | null; nationality: string | null; idType: string | null; idNumber: string | null; notes: string | null }
export interface Reservation { id: string; code: string; source: string; channelName: string | null; externalRef: string | null; notes: string | null; overbooked: boolean; createdAt: string; guest: Guest; rooms: StayRoom[]; balance: number }
export interface Entry { id: string; kind: 'charge' | 'payment' | 'refund'; category: string; description: string; businessDate: string; netAmount: number; amount: number; voidedAt: string | null; voidReason: string | null; taxes: { name: string; amount: number }[] }
export interface Folio { entries: Entry[]; totalCharges: number; totalPayments: number; totalRefunds: number; balance: number; pendingRoomCharges: number; estimatedFinalBalance: number; invoices: { id: string; number: string; issuedAt: string; voidedAt: string | null; voidReason: string | null }[] }

export interface HotelContext { hotel: HotelData; base: string; can: (p: Permission) => boolean; money: (n: number) => string; reloadHotel: () => void }
export const makeHotel = (hotel: HotelData, reloadHotel: () => void): HotelContext => ({
  hotel, base: `/properties/${hotel.id}`, can: (p) => can(hotel.role, p), money: (n) => money(n, hotel.currency, hotel.currencyDecimals), reloadHotel,
});
export const Hotel = createContext<HotelContext>(null as never);
export const useHotel = () => useContext(Hotel);
