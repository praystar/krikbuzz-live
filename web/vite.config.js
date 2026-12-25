import react from '@vitejs/plugin-react';
const target = 'http://localhost:3000';
export default {
  plugins: [react()],
  server: { proxy: { '/api': target, '/ws': { target, ws: true } } },
};
