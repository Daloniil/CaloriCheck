import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png', 'apple-touch-icon-v3.png', 'icon-192.png', 'icon-512.png'],
      manifest: {
        name: 'CaloriCheck — AI Дневник Калорий',
        short_name: 'CaloriCheck',
        description: 'Голосовой трекер калорий и тренировок на локальной нейросети',
        theme_color: '#090b0f',
        background_color: '#090b0f',
        display: 'standalone',
        orientation: 'portrait-primary',
        start_url: '/',
        shortcuts: [
          {
            name: 'Голосовая запись',
            short_name: 'Голос',
            description: 'Мгновенно продиктовать приём пищи или тренировку',
            url: '/?voice=1',
            icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
          },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8088',
        changeOrigin: true,
      },
    },
  },
});
