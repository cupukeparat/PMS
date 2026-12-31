/** Ikon garis 24x24, warnanya mengikuti teks. */
const paths = {
  today: 'M3 11 12 4l9 7M5.5 9.5V20h13V9.5M10 20v-6h4v6',
  calendar: 'M4 6h16v14H4zM4 10.5h16M8.5 3.5V8M15.5 3.5V8',
  booking: 'M6 3.5h12v17H6zM9 8h6M9 12h6M9 16h3.5',
  price: 'M4 4h8l8.5 8.5-8 8L4 12zM8.3 8.3h.01',
  room: 'M3 19V6M3 16h18v3M21 16v-3a3 3 0 0 0-3-3h-7v6M7 13.3a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4z',
  photo: 'M4 5h16v14H4zM8.5 11a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM4.500 17l5-4.500 3 2.500 3-3.500 4 4',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.8-4 3.7-6 7.5-6s6.7 2 7.5 6',
  add: 'M12 5v14M5 12h14',
  arrive: 'M13 4h6v16h-6M3 12h11M10 8l4 4-4 4',
  leave: 'M11 4H5v16h6M10 12h11M17 8l4 4-4 4',
  clean: 'M12 3v8M8 11h8l1.5 9.5h-11zM10.5 15.5v5M13.5 15.5v5',
  camera: 'M4 8h3.5L9 5.500h6L16.500 8H20v11H4zM12 16.500a3.200 3.200 0 1 0 0-6.400 3.200 3.200 0 0 0 0 6.400z',
  wrench: 'M14.500 9.500 5 19M20 7.500a4.500 4.500 0 0 1-6 4.200 4.500 4.500 0 0 1 2.500-7.700l-1 3.500 2 1.500z',
  money: 'M3 6.5h18v11H3zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 9.5h.01M18 14.5h.01',
  finance: 'M4 4v16h16M8 16v-4M12 16V8M16 16v-6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z',
};
export type IconName = keyof typeof paths;
export const Icon = ({ name }: { name: IconName }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
