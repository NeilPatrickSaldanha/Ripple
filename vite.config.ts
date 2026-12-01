import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { rippleApi } from './server/plugin.ts';

export default defineConfig({
  plugins: [react(), tailwindcss(), rippleApi()],
  server: { port: 5173, watch: { ignored: ['**/data/**', '**/output/**', '**/outbox/**', '**/imports/**'] } },
});
