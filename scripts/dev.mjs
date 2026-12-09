// 开发时同时起本地服务和前端。任意一个退出，另一个也跟着停。
import { spawn } from "node:child_process";

const run = (args) => spawn("npx", args, { stdio: "inherit", shell: process.platform === "win32" });
const children = [run(["tsx", "watch", "apps/server/src/main.ts"]), run(["vite", "apps/web"])];
const stop = () => children.forEach((child) => child.kill());
children.forEach((child) => child.on("exit", stop));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
