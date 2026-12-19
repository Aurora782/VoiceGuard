import { defineConfig } from 'vite';

export default defineConfig({
  // 相对路径打包，dist 可部署到任意子目录
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173
  }
});
