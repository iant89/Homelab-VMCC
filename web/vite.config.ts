import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.VMCC_API ?? 'http://127.0.0.1:4000';
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    port: 5173,
    fs: { allow: ['..'] },
    proxy: { '/api': target, '/ws': { target, ws: true } },
  },
});
