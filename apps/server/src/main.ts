import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "./app";

const root = resolve(import.meta.dirname, "../../..");
const dataDir = process.env.SUPER_MEDIA_DATA ?? join(homedir(), ".super-media");
const webDir = join(root, "apps/web/dist");
const port = Number(process.env.PORT ?? 7788);

const { server } = createApp({
  dataDir,
  skillsDir: join(root, "skills"),
  webDir: existsSync(join(webDir, "index.html")) ? webDir : undefined,
});

// 只监听本机地址。这个程序没有登录，开放到局域网或公网等于把密钥和作品交给别人。
server.listen(port, "127.0.0.1", () => {
  console.log(`super-media 已启动：http://localhost:${port}`);
  console.log(`数据保存在：${dataDir}`);
});
