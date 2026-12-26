import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  build: {
    // pdfjs-dist kha lon; tach chunk rieng, chi tai khi quan tri nap sach PDF.
    chunkSizeWarningLimit: 1200,
  },
});
