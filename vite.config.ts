import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['@solana/web3.js', 'react', 'react-dom'] },
  define: { 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development'), global: 'globalThis' },
});
