import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  root:fileURLToPath(new URL('.',import.meta.url)),
  base:'/dashboard/',
  plugins:[react()],
  build:{outDir:fileURLToPath(new URL('../dist/dashboard/',import.meta.url)),emptyOutDir:true,sourcemap:false}
});
