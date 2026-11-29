import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const { ROBOFLOW_API_KEY: apiKey = '' } = loadEnv(mode, '.', '');

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api/rooms': {
          target: 'https://outline.roboflow.com',
          changeOrigin: true,
          rewrite: () => `/room-segmentation-frntt/1?api_key=${apiKey}`,
        },
        '/api/doors': {
          target: 'https://detect.roboflow.com',
          changeOrigin: true,
          rewrite: () => `/door-detection-model/2?api_key=${apiKey}`,
        },
      },
    },
  };
});
