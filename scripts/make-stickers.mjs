// 贴纸：一套模切贴纸样子的小插图，代替界面里的图标。
// 这里是唯一的来源：每张贴纸的画法写在下面，运行后生成界面用的 apps/web/src/stickers.ts，
// 给了第二个参数的话再把每张存成单独的 SVG 文件（设计系统里的素材就是这么来的）。
//   node scripts/make-stickers.mjs [输出 SVG 的文件夹]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const T = "#ff6b4a"; // 番茄
const S = "#ffc53d"; // 太阳
const M = "#3ecf8e"; // 薄荷
const B = "#4aa8ff"; // 天空
const G = "#9b7bff"; // 葡萄
const P = "#ff8fb1"; // 桃子
const K = "#171717"; // 墨
const W = "#ffffff"; // 纸
const N = "#d4d4d4"; // 灰
const L = "#bfe0ff"; // 浅蓝

const none = 'fill="none"';
const bold = 'stroke-width="2.5"';

/** 每张贴纸：编号、叫什么、歪几度、画法（32×32 的格子里）。 */
const STICKERS = [
  ["spark", "生成", -8, `<path d="M16 3C17 10 22 15 29 16 22 17 17 22 16 29 15 22 10 17 3 16 10 15 15 10 16 3Z" fill="${S}"/><path d="M25.500 3l1 2.500 2.500 1-2.500 1-1 2.500-1-2.500-2.500-1 2.500-1z" fill="${W}"/>`],
  ["clapper", "导演", 6, `<rect x="5" y="13" width="22" height="14" rx="2.5" fill="${G}"/><g transform="rotate(-12 5 12)"><rect x="5" y="7" width="22" height="5" rx="1.500" fill="${W}"/><path d="M11 7l-2 5M17 7l-2 5M23 7l-2 5" ${none}/></g>`],
  ["nodes", "画布", -5, `<path d="M14 10C21 10 11 22 18 22" ${none}/><rect x="3" y="6" width="11" height="8" rx="2.500" fill="${B}"/><rect x="18" y="18" width="11" height="8" rx="2.500" fill="${M}"/>`],
  ["frames", "分镜", 5, `<rect x="3" y="7" width="26" height="18" rx="3" fill="${W}"/><rect x="6" y="11" width="5.500" height="10" rx="1" fill="${T}"/><rect x="13.250" y="11" width="5.500" height="10" rx="1" fill="${S}"/><rect x="20.500" y="11" width="5.500" height="10" rx="1" fill="${B}"/>`],
  ["scissors", "剪辑", -7, `<path d="M11.500 20L24 5M20.500 20L8 5" ${none}/><circle cx="9" cy="23" r="4" fill="${T}"/><circle cx="23" cy="23" r="4" fill="${T}"/>`],
  ["box", "资产", 4, `<path d="M4 11L16 5 28 11V22L16 28 4 22Z" fill="${S}"/><path d="M4 11L16 17 28 11M16 17V28" ${none}/>`],
  ["play", "播放", -4, `<circle cx="16" cy="16" r="12" fill="${M}"/><path d="M13 10.500L22 16 13 21.500Z" fill="${W}"/>`],
  ["plus", "新建", 6, `<circle cx="16" cy="16" r="12" fill="${S}"/><path d="M16 10v12M10 16h12" ${none} ${bold}/>`],
  ["check", "完成", -6, `<circle cx="16" cy="16" r="12" fill="${M}"/><path d="M10 16.500l4.200 4.200L22.500 12" ${none} ${bold}/>`],
  ["cross", "失败", 5, `<circle cx="16" cy="16" r="12" fill="${T}"/><path d="M11.500 11.500l9 9M20.500 11.500l-9 9" ${none} ${bold}/>`],
  ["search", "查找", -8, `<path d="M20 20L27 27" ${none} stroke-width="3.500"/><circle cx="14" cy="14" r="8.500" fill="${L}"/>`],
  ["lock", "锁住", 5, `<path d="M11 14V10.500a5 5 0 0 1 10 0V14" ${none}/><rect x="7" y="14" width="18" height="13" rx="3" fill="${S}"/><circle cx="16" cy="20.500" r="1.600" fill="${K}"/>`],
  ["eye", "看得见", -4, `<path d="M3 16C7 9 12 7 16 7 20 7 25 9 29 16 25 23 20 25 16 25 12 25 7 23 3 16Z" fill="${W}"/><circle cx="16" cy="16" r="5" fill="${B}"/><circle cx="16" cy="16" r="1.800" fill="${K}"/>`],
  ["mute", "静音", 6, `<path d="M5 13h5l7-6v18l-7-6H5z" fill="${G}"/><path d="M21.500 13l6 6M27.500 13l-6 6" ${none} ${bold}/>`],
  ["sound", "有声音", -5, `<path d="M5 13h5l7-6v18l-7-6H5z" fill="${G}"/><path d="M21.500 12.500a5 5 0 0 1 0 7M24.500 9.500a9 9 0 0 1 0 13" ${none}/>`],
  ["power", "停用", 4, `<circle cx="16" cy="16" r="12" fill="${N}"/><path d="M16 8v8" ${none} ${bold}/><path d="M11 11.500a7 7 0 1 0 10 0" ${none} stroke-width="2"/>`],
  ["trash", "删掉", -6, `<path d="M8 11h16l-1.500 15a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2z" fill="${T}"/><path d="M6 11h20M13 11V7.500h6V11M13.500 15.500v8M18.500 15.500v8" ${none}/>`],
  ["image", "图片", 5, `<rect x="4" y="6" width="24" height="20" rx="3" fill="${L}"/><circle cx="11" cy="12.500" r="2.500" fill="${S}"/><path d="M5.500 25L12 16.500 17 21.500 21 17.500 26.500 25Z" fill="${M}"/>`],
  ["film", "视频", -5, `<rect x="4" y="8" width="17" height="16" rx="3" fill="${T}"/><path d="M21 14L28 10V22L21 18Z" fill="${W}"/>`],
  ["note", "声音", 7, `<path d="M12 23V8l12-3v15" ${none}/><circle cx="9.500" cy="23" r="3.500" fill="${G}"/><circle cx="21.500" cy="20" r="3.500" fill="${G}"/>`],
  ["text", "文字", -4, `<rect x="5" y="5" width="22" height="22" rx="4" fill="${S}"/><path d="M11 11.500h10M16 11.500v10.500" ${none} ${bold}/>`],
  ["coin", "花费", 6, `<circle cx="16" cy="16" r="12" fill="${S}"/><path d="M12 10l4 6 4-6M16 16v7M12.500 17.500h7M12.500 20.500h7" ${none}/>`],
  ["hourglass", "等你", -5, `<path d="M10.500 5c0 6 5.500 7 5.500 11 0 4-5.500 5-5.500 11h11c0-6-5.500-7-5.500-11 0-4 5.500-5 5.500-11z" fill="${S}"/><path d="M9 5h14M9 27h14" ${none} ${bold}/>`],
  ["warning", "当心", 4, `<path d="M16 4.500L29 26.500H3Z" fill="${S}"/><path d="M16 12v7" ${none} ${bold}/><circle cx="16" cy="22.700" r="1.300" fill="${K}"/>`],
  ["folder", "项目", -6, `<path d="M3 9a2 2 0 0 1 2-2h7l3 3h12a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="${S}"/>`],
  ["upload", "导入", 5, `<path d="M16 4L25 13H19.500V21H12.500V13H7Z" fill="${B}"/><path d="M6 26.500h20" ${none} ${bold}/>`],
  ["download", "下载", -5, `<path d="M16 22L7 13H12.500V4.500H19.500V13H25Z" fill="${M}"/><path d="M6 26.500h20" ${none} ${bold}/>`],
  ["wand", "助手", 7, `<path d="M6 26L19 13" ${none} stroke-width="3.500"/><path d="M22 3l1.600 5.400 5.400 1.600-5.400 1.600-1.600 5.400-1.600-5.400-5.400-1.600 5.400-1.600z" fill="${S}"/>`],
  ["gear", "设置", -4, `<path d="M16 3v4M16 25v4M3 16h4M25 16h4M6.800 6.800l2.800 2.800M22.400 22.400l2.800 2.800M6.800 25.200l2.800-2.800M22.400 9.600l2.800-2.800" ${none} stroke-width="3.500"/><circle cx="16" cy="16" r="9" fill="${N}"/><circle cx="16" cy="16" r="3.500" fill="${W}"/>`],
  ["list", "任务", 5, `<rect x="5" y="4" width="22" height="24" rx="3" fill="${W}"/><path d="M14 11h8M14 16h8M14 21h8" ${none}/><circle cx="10" cy="11" r="1.400" fill="${M}" stroke="none"/><circle cx="10" cy="16" r="1.400" fill="${S}" stroke="none"/><circle cx="10" cy="21" r="1.400" fill="${T}" stroke="none"/>`],
  ["mic", "配音", -6, `<path d="M8 15a8 8 0 0 0 16 0M16 23v5M12 28h8" ${none}/><rect x="12" y="4" width="8" height="14" rx="4" fill="${T}"/>`],
  ["palette", "调色", 4, `<path d="M16 4C9 4 4 9 4 15.500 4 22 9 27 15 27c2 0 3-1.500 2.500-3.200-.600-2 1-3.300 3-3.300H23c3 0 5-2.200 5-5.300C28 8.800 23 4 16 4z" fill="${W}"/><circle cx="10.500" cy="14" r="2" fill="${T}"/><circle cx="15" cy="9.500" r="2" fill="${S}"/><circle cx="21" cy="10.500" r="2" fill="${M}"/><circle cx="23.500" cy="15.500" r="1.800" fill="${B}"/>`],
  ["sliders", "混音", -5, `<rect x="4" y="5" width="24" height="22" rx="3" fill="${W}"/><path d="M10 9v14M16 9v14M22 9v14" ${none}/><rect x="7.500" y="12" width="5" height="4" rx="1" fill="${T}"/><rect x="13.500" y="17" width="5" height="4" rx="1" fill="${S}"/><rect x="19.500" y="10" width="5" height="4" rx="1" fill="${B}"/>`],
  ["cube", "3D", 6, `<path d="M16 4L27 10V22L16 28 5 22V10Z" fill="${G}"/><path d="M5 10L16 16 27 10M16 16V28" ${none}/>`],
  ["plug", "扩展", -7, `<path d="M13 12V6M19 12V6M16 23v5" ${none} ${bold}/><path d="M10 12h12v5a6 6 0 0 1-12 0z" fill="${M}"/>`],
  ["caption", "字幕", 4, `<rect x="3" y="7" width="26" height="18" rx="3" fill="${P}"/><path d="M8 14h6M17 14h7M8 19h10M21 19h3" ${none} stroke="${W}" stroke-width="2.400"/>`],
  ["empty", "空的", -3, `<path d="M4 20l4-11h16l4 11v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="${W}"/><path d="M4 20h7.500a4.500 4.500 0 0 0 9 0H28" ${none}/>`],
];

const fix = (s) => s.replace(/(\d)\.(\d)00\b/g, "$1.$2").replace(/(\d)\.(\d\d)0\b/g, "$1.$2");
const OUTLINE = `<filter id="sm-sticker" x="-25%" y="-25%" width="150%" height="150%"><feMorphology in="SourceAlpha" operator="dilate" radius="2.200" result="o"/><feFlood flood-color="${W}"/><feComposite in2="o" operator="in" result="w"/><feDropShadow in="w" dx="0" dy="1" stdDeviation="0.900" flood-color="#000" flood-opacity="0.220" result="s"/><feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
const inner = (tilt, body) => `<g filter="url(#sm-sticker)"><g transform="translate(4 4) rotate(${tilt} 16 16)" stroke="${K}" stroke-width="1.750" stroke-linejoin="round" stroke-linecap="round">${body}</g></g>`;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lines = [
  "// 这个文件是 scripts/make-stickers.mjs 生成的，不要手改。要加贴纸或者改画法，去改那个脚本。",
  "",
  "/** 白边和投影：让任何形状看起来像一张模切贴纸。 */",
  `export const STICKER_OUTLINE = ${JSON.stringify(fix(OUTLINE))};`,
  "",
  "export const STICKERS = {",
  ...STICKERS.map(([id, label, tilt, body]) => `  ${JSON.stringify(id)}: { label: ${JSON.stringify(label)}, body: ${JSON.stringify(fix(inner(tilt, body)))} },`),
  "} as const;",
  "",
  "export type StickerName = keyof typeof STICKERS;",
  "",
];
writeFileSync(join(root, "apps/web/src/stickers.ts"), lines.join("\n"));

const out = process.argv[2];
if (out) {
  mkdirSync(out, { recursive: true });
  for (const [id, label, tilt, body] of STICKERS) {
    writeFileSync(join(out, `${id}.svg`), fix(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="160" height="160" role="img" aria-label="${label}"><defs>${OUTLINE}</defs>${inner(tilt, body)}</svg>\n`));
  }
}
console.log(`${STICKERS.length} 张贴纸`);
