import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'path';
import dts from 'vite-plugin-dts';
import { tiandituSearchProxy } from './vite.tianditu';
import { amapProxy } from './vite.amap';

export default defineConfig(({ mode }) => ({
  envPrefix: ['VITE_', 'LLM_'],
  server: {
    // 监听所有地址（双栈 ::），使 localhost 与 127.0.0.1 都能访问 dev server：
    // 默认 host='localhost' 在本机解析为 IPv6 ::1，只绑 [::1] 会导致 127.0.0.1（IPv4）连不上。
    host: true,
  },
  plugins: [
    tiandituSearchProxy(loadEnv(mode, process.cwd(), 'TIANDITU_').TIANDITU_SERVER_KEY),
    amapProxy(loadEnv(mode, process.cwd(), 'AMAP_').AMAP_SERVER_KEY),
    // 显式开关：.env 里 AMAP_ROUTE_PROVIDER=1 时 plan_drive/plan_transit 走高德代理。
    react(),
    tailwindcss(),
    dts({
      include: ['src'],
      // The demo site (homepage + examples) is not part of the npm package.
      exclude: ['src/demo'],
      outDir: 'dist/types',
      rollupTypes: false,
    }),
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  build: {
    lib: {
      entry: {
        index: resolve(__dirname, 'src/index.ts'),
        react: resolve(__dirname, 'src/react.ts'),
      },
      name: 'MapLibreGeoAgent',
      cssFileName: 'geoagent',
      formats: ['es', 'cjs'],
      fileName: (format, entryName) => {
        const ext = format === 'es' ? 'mjs' : 'cjs';
        return `${entryName}.${ext}`;
      },
    },
    rollupOptions: {
      external: ['react', 'react-dom', 'maplibre-gl', '@copilotkit/react-core/v2'],
      output: {
        globals: {
          react: 'React',
          'react-dom': 'ReactDOM',
          'maplibre-gl': 'maplibregl',
        },
        assetFileNames: (assetInfo) => {
          if (assetInfo.name === 'style.css') return 'geoagent.css';
          return assetInfo.name || '';
        },
      },
    },
    cssCodeSplit: false,
    sourcemap: true,
    minify: false,
  },
}));
