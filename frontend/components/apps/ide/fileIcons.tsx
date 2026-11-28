"use client";

import { getIconData, iconToHTML, iconToSVG, replaceIDs } from "@iconify/utils";
import { useSyncExternalStore } from "react";
import { basename } from "./types";

/* Real file-type icons: the VS Code icon theme (@iconify-json/vscode-icons) rendered as inline SVG.
   The ~1.7k-icon JSON is loaded lazily on first use so it stays out of the main bundle. */

type IconSet = Parameters<typeof getIconData>[0];

let iconSet: IconSet | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const cache = new Map<string, string>();

function ensureLoaded() {
  loading ??= import("@iconify-json/vscode-icons/icons.json")
    .then((m) => {
      iconSet = (m.default ?? m) as unknown as IconSet;
      listeners.forEach((l) => l());
    })
    .catch(() => {
      loading = null; // retry on the next render that asks
    });
}

function useIconsReady(): boolean {
  const ready = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      ensureLoaded();
      return () => listeners.delete(cb);
    },
    () => iconSet !== null,
    () => false,
  );
  return ready;
}

const has = (name: string) => !!iconSet && !!getIconData(iconSet, name);
const first = (...names: string[]) => names.find(has);

const FILE_NAMES: Record<string, string[]> = {
  "package.json": ["file-type-npm"],
  "package-lock.json": ["file-type-npm"],
  "yarn.lock": ["file-type-yarn"],
  "pnpm-lock.yaml": ["file-type-pnpm"],
  "tsconfig.json": ["file-type-tsconfig"],
  "jsconfig.json": ["file-type-jsconfig"],
  ".gitignore": ["file-type-git"],
  ".gitattributes": ["file-type-git"],
  ".gitmodules": ["file-type-git"],
  ".editorconfig": ["file-type-editorconfig"],
  ".prettierrc": ["file-type-prettier"],
  ".eslintrc": ["file-type-eslint"],
  ".babelrc": ["file-type-babel"],
  dockerfile: ["file-type-docker2", "file-type-docker"],
  "docker-compose.yml": ["file-type-docker2", "file-type-docker"],
  "docker-compose.yaml": ["file-type-docker2", "file-type-docker"],
  "vercel.json": ["file-type-vercel"],
  "requirements.txt": ["file-type-pip", "file-type-text"],
  "pyproject.toml": ["file-type-python"],
  makefile: ["file-type-gnu"],
  license: ["file-type-license"],
  "license.md": ["file-type-license"],
  "favicon.ico": ["file-type-favicon"],
  "robots.txt": ["file-type-robots"],
  ".env": ["file-type-dotenv"],
  "tailwind.config.js": ["file-type-tailwind"],
  "tailwind.config.ts": ["file-type-tailwind"],
  "postcss.config.js": ["file-type-postcss"],
  "postcss.config.mjs": ["file-type-postcss"],
  "webpack.config.js": ["file-type-webpack"],
};

const EXTENSIONS: Record<string, string[]> = {
  ts: ["file-type-typescript-official", "file-type-typescript"],
  tsx: ["file-type-reactts", "file-type-typescript"],
  js: ["file-type-js-official", "file-type-js"],
  mjs: ["file-type-js-official", "file-type-js"],
  cjs: ["file-type-js-official", "file-type-js"],
  jsx: ["file-type-reactjs", "file-type-js"],
  json: ["file-type-json-official", "file-type-json"],
  md: ["file-type-markdown"],
  mdx: ["file-type-mdx", "file-type-markdown"],
  css: ["file-type-css"],
  scss: ["file-type-scss"],
  sass: ["file-type-sass"],
  less: ["file-type-less"],
  html: ["file-type-html"],
  htm: ["file-type-html"],
  vue: ["file-type-vue"],
  svelte: ["file-type-svelte"],
  py: ["file-type-python"],
  go: ["file-type-go"],
  rs: ["file-type-rust"],
  java: ["file-type-java"],
  c: ["file-type-c"],
  h: ["file-type-c"],
  cpp: ["file-type-cpp"],
  cc: ["file-type-cpp"],
  cs: ["file-type-csharp"],
  rb: ["file-type-ruby"],
  php: ["file-type-php"],
  sh: ["file-type-shell"],
  bash: ["file-type-shell"],
  zsh: ["file-type-shell"],
  ps1: ["file-type-powershell"],
  bat: ["file-type-bat"],
  yml: ["file-type-yaml"],
  yaml: ["file-type-yaml"],
  toml: ["file-type-toml"],
  ini: ["file-type-ini"],
  xml: ["file-type-xml"],
  svg: ["file-type-svg"],
  sql: ["file-type-sql"],
  graphql: ["file-type-graphql"],
  csv: ["file-type-csv"],
  xlsx: ["file-type-excel"],
  docx: ["file-type-word"],
  pdf: ["file-type-pdf"],
  zip: ["file-type-zip"],
  gz: ["file-type-zip"],
  tar: ["file-type-zip"],
  png: ["file-type-image"],
  jpg: ["file-type-image"],
  jpeg: ["file-type-image"],
  gif: ["file-type-image"],
  webp: ["file-type-image"],
  ico: ["file-type-favicon", "file-type-image"],
  mp4: ["file-type-video"],
  webm: ["file-type-video"],
  mp3: ["file-type-audio"],
  wav: ["file-type-audio"],
  woff: ["file-type-font"],
  woff2: ["file-type-font"],
  ttf: ["file-type-font"],
  log: ["file-type-log"],
  txt: ["file-type-text"],
  lock: ["file-type-binary", "default-file"],
  env: ["file-type-dotenv"],
};

const FOLDERS: Record<string, string> = {
  src: "src",
  source: "src",
  public: "public",
  static: "public",
  components: "component",
  component: "component",
  node_modules: "node",
  ".git": "git",
  ".github": "github",
  ".vscode": "vscode",
  dist: "dist",
  build: "dist",
  out: "dist",
  ".next": "next",
  docs: "docs",
  doc: "docs",
  test: "test",
  tests: "test",
  __tests__: "test",
  spec: "test",
  hooks: "hook",
  hook: "hook",
  lib: "library",
  libs: "library",
  utils: "helper",
  helpers: "helper",
  styles: "style",
  css: "css",
  assets: "images",
  images: "images",
  img: "images",
  fonts: "fonts",
  api: "api",
  app: "app",
  pages: "view",
  views: "view",
  routes: "route",
  scripts: "script",
  config: "config",
  types: "typings",
  models: "model",
  services: "services",
  middleware: "middleware",
  server: "server",
  client: "client",
  __pycache__: "temp",
  venv: "python",
  ".venv": "python",
  coverage: "coverage",
  docker: "docker",
};

/** Name of the icon for a file or folder (once the set is loaded). */
export function iconNameFor(path: string, type: "file" | "dir", open = false): string {
  const name = basename(path).toLowerCase();
  if (type === "dir") {
    const key = FOLDERS[name];
    const candidates = key
      ? open
        ? [`folder-type-${key}-opened`, `folder-type-${key}`]
        : [`folder-type-${key}`]
      : [];
    return first(...candidates) ?? (open ? "default-folder-opened" : "default-folder");
  }
  const special = FILE_NAMES[name] ?? (name.startsWith("readme") ? ["file-type-readme", "file-type-markdown"] : name.startsWith("tsconfig") ? ["file-type-tsconfig"] : name.startsWith(".env") ? ["file-type-dotenv"] : name.startsWith("vite.config") ? ["file-type-vite"] : name.startsWith("next.config") ? ["file-type-next"] : name.startsWith("eslint.config") || name.startsWith(".eslintrc") ? ["file-type-eslint"] : name.startsWith("vitest.config") ? ["file-type-vitest"] : name.startsWith("jest.config") ? ["file-type-jest"] : undefined);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  const isTest = /\.(test|spec)\.[jt]sx?$/.test(name);
  const candidates = special ?? (isTest ? [ext.startsWith("t") ? "file-type-testts" : "file-type-testjs"] : EXTENSIONS[ext]) ?? [];
  return first(...candidates) ?? "default-file";
}

function svgFor(name: string): string {
  const hit = cache.get(name);
  if (hit) return hit;
  const data = iconSet ? getIconData(iconSet, name) : null;
  if (!data) return "";
  const r = iconToSVG(data, { height: "1em", width: "1em" });
  const html = iconToHTML(replaceIDs(r.body), { ...r.attributes, "aria-hidden": "true", focusable: "false" });
  cache.set(name, html);
  return html;
}

/** A VS Code–style file or folder icon. Renders an empty box until the icon set has loaded. */
export function FileIcon({
  path,
  type,
  open,
  size = 16,
}: {
  path: string;
  type: "file" | "dir";
  open?: boolean;
  size?: number;
}) {
  const ready = useIconsReady();
  const html = ready ? svgFor(iconNameFor(path, type, open)) : "";
  return (
    <span
      aria-hidden
      className="inline-block shrink-0 leading-none [&>svg]:block"
      style={{ width: size, height: size, fontSize: size }}
      // SVG markup generated above from the bundled icon set, never from user input.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
