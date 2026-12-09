import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 开发时页面由 Vite 提供，接口和生成的文件转给本地服务。
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:7788", "/media": "http://127.0.0.1:7788" },
  },
});
