// Dipakai API untuk menolak dan tampilan web untuk menyembunyikan tombol.
export type Role = 'owner' | 'manager' | 'receptionist' | 'finance' | 'housekeeping' | 'security';
const permissions = {
  // Nama dan alamat hotel saja; dibutuhkan semua peran untuk membuka aplikasi.
  'property:read': ['owner', 'manager', 'receptionist', 'finance', 'housekeeping', 'security'],
  'rooms:read': ['owner', 'manager', 'receptionist', 'finance', 'housekeeping'],
  'rates:read': ['owner', 'manager', 'receptionist', 'finance'],
  // Satpam: nama tamu yang datang dan pulang hari ini beserta nomor kamarnya.
  'gate:read': ['owner', 'manager', 'receptionist', 'security'],
  'property:write': ['owner', 'manager'],
  // Pemegang akun Fonnte bisa membaca pesan terkirim, termasuk tautan undangan dan reset Owner. Jadi hanya Owner yang memilih akunnya.
  'whatsapp:token': ['owner'],
  'members:write': ['owner', 'manager'],
  'audit:read': ['owner', 'manager'],
  'reports:read': ['owner', 'manager', 'finance'],
  'rates:write': ['owner', 'manager'],
  'reservations:read': ['owner', 'manager', 'receptionist', 'finance'],
  'reservations:write': ['owner', 'manager', 'receptionist'],
  'reservations:override': ['owner', 'manager'],
  'folio:write': ['owner', 'manager', 'receptionist', 'finance'],
  'folio:void': ['owner', 'manager', 'finance'],
  'finance:read': ['owner', 'manager', 'finance'],
  'finance:write': ['owner', 'manager', 'finance'],
  'housekeeping:write': ['owner', 'manager', 'receptionist', 'housekeeping'],
  'housekeeping:manage': ['owner', 'manager', 'receptionist'],
  'rooms:block': ['owner', 'manager', 'receptionist'],
} satisfies Record<string, Role[]>;
export type Permission = keyof typeof permissions;
/** 'guest' = calon tamu di situs pesan: tidak punya izin staf apa pun. */
export const can = (role: Role | 'guest', p: Permission) => (permissions[p] as string[]).includes(role);
