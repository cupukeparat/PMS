import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Dua situs dari satu kode: --mode admin (pengelola SaaS) dan --mode hotelku (pemilik dan staf hotel).
export default defineConfig(({ mode }) => {
  if (mode !== 'admin' && mode !== 'hotelku') throw new Error('Pakai --mode admin atau --mode hotelku');
  return {
    root: mode,
    envDir: import.meta.dirname,
    plugins: [react()],
    server: { proxy: { '/v1': 'http://localhost:3000' } },
    preview: {
      proxy: { '/v1': 'http://localhost:3000' },
      // Sama dengan deploy/web.conf, supaya pelanggaran CSP ketahuan sebelum dipasang.
      headers: { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" },
    },
    build: { outDir: `../dist/${mode}`, emptyOutDir: true, assetsInlineLimit: 0 },
  };
});
