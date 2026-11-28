"""Modern-stack project templates for the AI IDE (merged into runtime.sandbox.TEMPLATES).

Versions are pinned to majors known to work on the E2B base image (Node 20, Python 3.11). Each template ships a
.lumia/AGENTS.md (project memory: stack, commands, conventions) that the agent reads every turn and keeps up to date.
"""
from __future__ import annotations

from typing import Dict

_GITIGNORE = "node_modules/\n.next/\ndist/\n.env\n.env.local\n*.log\n"

# ── Vite 6 + React 19 + TypeScript + Tailwind v4 ─────────────────────────────

VITE_REACT_TS: Dict[str, str] = {
    ".lumia/AGENTS.md": """# Project notes (agent memory: keep this file current)

## Stack
Vite 6 · React 19 · TypeScript (strict) · Tailwind CSS v4 (`@tailwindcss/vite`, no postcss/tailwind config) ·
React Router 7 · TanStack Query 5 · Zustand 5 · lucide-react

## Commands
- install: `npm install`
- dev server: `npm run dev` (0.0.0.0:5173, already configured with allowedHosts)
- typecheck + build: `npm run build`

## Conventions
- Styling only with Tailwind utility classes; theme tokens live in `src/index.css` (`@theme`). Dark mode = `.dark` class on <html>.
- Reusable UI in `src/components/ui/`, pages in `src/pages/`, global state in `src/store/`, server data via TanStack Query.
- Keep files under ~250 lines; split components.

## Decisions / TODO
- (none yet)
""",
    ".gitignore": _GITIGNORE,
    "package.json": """{
  "name": "app",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "preview": "vite preview --host 0.0.0.0 --port 4173"
  },
  "dependencies": {
    "@tanstack/react-query": "^5.60.0",
    "lucide-react": "^0.460.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.0.0",
    "zustand": "^5.0.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.0",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.6.0",
    "vite": "^6.0.0"
  }
}
""",
    "index.html": """<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
""",
    "vite.config.ts": """import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // host/allowedHosts make the dev server reachable through the sandbox preview URL
  server: { host: "0.0.0.0", port: 5173, allowedHosts: true },
});
""",
    "tsconfig.json": """{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "isolatedModules": true,
    "resolveJsonModule": true,
    "allowImportingTsExtensions": true
  },
  "include": ["src", "vite.config.ts"]
}
""",
    "src/vite-env.d.ts": '/// <reference types="vite/client" />\n',
    "src/index.css": """@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --font-sans: "Inter", ui-sans-serif, system-ui, sans-serif;
  --color-brand-50: #eef2ff;
  --color-brand-500: #6366f1;
  --color-brand-600: #4f46e5;
  --color-brand-700: #4338ca;
}

html { color-scheme: light dark; }
body { @apply bg-white text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100; }
""",
    "src/main.tsx": """import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import "./index.css";

const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
""",
    "src/App.tsx": """import { Link, Route, Routes } from "react-router-dom";
import { Moon, Sparkles, Sun } from "lucide-react";
import Home from "./pages/Home";
import { useTheme } from "./store/theme";
import { Button } from "./components/ui/Button";

export default function App() {
  const { dark, toggle } = useTheme();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200/70 bg-white/80 backdrop-blur dark:border-slate-800 dark:bg-slate-950/80">
        <nav className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <Sparkles className="size-5 text-brand-600" /> App
          </Link>
          <Button variant="ghost" onClick={toggle} aria-label="Toggle theme">
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </Button>
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-10">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="*" element={<p className="text-slate-500">Page not found.</p>} />
        </Routes>
      </main>
    </div>
  );
}
""",
    "src/pages/Home.tsx": """import { Card } from "../components/ui/Card";
import { Button } from "../components/ui/Button";

export default function Home() {
  return (
    <section className="space-y-8">
      <div className="space-y-3">
        <h1 className="text-4xl font-bold tracking-tight">Hello, Lumia</h1>
        <p className="max-w-xl text-slate-600 dark:text-slate-400">
          Vite, React 19, TypeScript and Tailwind v4 are ready. Describe what to build and replace this page.
        </p>
        <Button>Get started</Button>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {["Fast", "Typed", "Beautiful"].map((t) => (
          <Card key={t} title={t}>Ship quickly with a modern, type-safe stack.</Card>
        ))}
      </div>
    </section>
  );
}
""",
    "src/lib/cn.ts": """/** Join class names, skipping falsy values. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
""",
    "src/store/theme.ts": """import { create } from "zustand";
import { persist } from "zustand/middleware";

type ThemeState = { dark: boolean; toggle: () => void };

export const useTheme = create<ThemeState>()(
  persist(
    (set, get) => ({
      dark: false,
      toggle: () => {
        const dark = !get().dark;
        document.documentElement.classList.toggle("dark", dark);
        set({ dark });
      },
    }),
    {
      name: "theme",
      onRehydrateStorage: () => (state) => document.documentElement.classList.toggle("dark", !!state?.dark),
    },
  ),
);
""",
    "src/components/ui/Button.tsx": """import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" };

const variants = {
  primary: "bg-brand-600 text-white hover:bg-brand-700 shadow-sm",
  ghost: "hover:bg-slate-100 dark:hover:bg-slate-800",
  outline: "border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900",
};

export function Button({ variant = "primary", className, ...props }: Props) {
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-50",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}
""",
    "src/components/ui/Card.tsx": """import type { ReactNode } from "react";

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
      <h3 className="mb-1 font-semibold">{title}</h3>
      <p className="text-sm text-slate-600 dark:text-slate-400">{children}</p>
    </div>
  );
}
""",
}

# ── Next.js 15 (App Router) + React 19 + TypeScript + Tailwind v4 ────────────

NEXT_MODERN: Dict[str, str] = {
    ".lumia/AGENTS.md": """# Project notes (agent memory: keep this file current)

## Stack
Next.js 15 (App Router, Turbopack-free dev) · React 19 · TypeScript (strict) · Tailwind CSS v4 (`@tailwindcss/postcss`) ·
lucide-react · Zod. Server code: route handlers in `app/api/**/route.ts` and server actions.

## Commands
- install: `npm install`
- dev server: `npm run dev` (0.0.0.0:3000)
- typecheck: `npm run typecheck`; production build: `npm run build`

## Conventions
- Server Components by default; add "use client" only for state/effects/event handlers.
- Styling: Tailwind classes; tokens in `app/globals.css` (`@theme`). Dark mode follows the OS (`prefers-color-scheme`).
- Validate all external input with Zod. Keep secrets in `.env.local` (never commit).
- Reusable UI in `components/ui/`, helpers in `lib/`.

## Decisions / TODO
- (none yet)
""",
    ".gitignore": _GITIGNORE,
    "package.json": """{
  "name": "app",
  "private": true,
  "version": "0.0.0",
  "scripts": {
    "dev": "next dev -H 0.0.0.0 -p 3000",
    "build": "next build",
    "start": "next start -H 0.0.0.0 -p 3000",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "lucide-react": "^0.460.0",
    "next": "^15.1.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "^4.0.0",
    "@types/node": "^20.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.6.0"
  }
}
""",
    "next.config.ts": """import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // allow the sandbox preview origin to load dev assets / HMR
  allowedDevOrigins: ["*.e2b.app"],
};

export default nextConfig;
""",
    "postcss.config.mjs": """const config = { plugins: { "@tailwindcss/postcss": {} } };
export default config;
""",
    "tsconfig.json": """{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": false,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "incremental": true,
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./*"] }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
""",
    "app/globals.css": """@import "tailwindcss";

@theme {
  --font-sans: ui-sans-serif, system-ui, "Segoe UI", sans-serif;
  --color-brand-500: #6366f1;
  --color-brand-600: #4f46e5;
  --color-brand-700: #4338ca;
}

:root { color-scheme: light dark; }
body { @apply bg-white text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100; }
""",
    "app/layout.tsx": """import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "App", description: "Built with Lumia IDE" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans">{children}</body>
    </html>
  );
}
""",
    "app/page.tsx": """import { Rocket } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-6">
      <Rocket className="size-10 text-brand-600" />
      <h1 className="text-5xl font-bold tracking-tight">Hello, Lumia</h1>
      <p className="max-w-xl text-lg text-slate-600 dark:text-slate-400">
        Next.js 15, React 19, TypeScript and Tailwind v4 are ready. Describe what to build and replace this page.
      </p>
      <div>
        <Button>Get started</Button>
      </div>
    </main>
  );
}
""",
    "app/api/health/route.ts": """import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({ ok: true, time: new Date().toISOString() });
}
""",
    "lib/utils.ts": """/** Join class names, skipping falsy values. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
""",
    "components/ui/button.tsx": """import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "outline" };

export function Button({ variant = "primary", className, ...props }: Props) {
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center rounded-lg px-5 py-2.5 text-sm font-medium transition",
        variant === "primary" && "bg-brand-600 text-white shadow-sm hover:bg-brand-700",
        variant === "outline" && "border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900",
        className,
      )}
      {...props}
    />
  );
}
""",
}

# ── FastAPI + Pydantic v2 + SQLModel (SQLite) ────────────────────────────────

FASTAPI_MODERN: Dict[str, str] = {
    ".lumia/AGENTS.md": """# Project notes (agent memory: keep this file current)

## Stack
FastAPI · Pydantic v2 · SQLModel (SQLite file `app.db`) · uvicorn. Static front end in `static/` (Tailwind via CDN, vanilla JS).

## Commands
- install: `pip install -r requirements.txt`
- dev server: `uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload`
- tests: `pytest -q`; API docs at `/docs`

## Conventions
- Models in `app/models.py` (SQLModel), routes in `app/routes.py`, DB session dependency in `app/db.py`.
- Separate read/create/update schemas from table models. Return proper status codes (201/204/404/422).
- Every endpoint gets a test in `tests/`.

## Decisions / TODO
- (none yet)
""",
    ".gitignore": "__pycache__/\n*.pyc\n.venv/\napp.db\n.env\n",
    "requirements.txt": "fastapi>=0.115\nuvicorn[standard]>=0.30\nsqlmodel>=0.0.22\npydantic>=2.7\nhttpx>=0.27\npytest>=8\n",
    "app/__init__.py": "",
    "app/db.py": '''from collections.abc import Iterator

from sqlmodel import Session, SQLModel, create_engine

engine = create_engine("sqlite:///app.db", connect_args={"check_same_thread": False})


def init_db() -> None:
    SQLModel.metadata.create_all(engine)


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
''',
    "app/models.py": '''from typing import Optional

from sqlmodel import Field, SQLModel


class TodoBase(SQLModel):
    title: str = Field(min_length=1, max_length=200)
    done: bool = False


class Todo(TodoBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)


class TodoCreate(TodoBase):
    pass


class TodoUpdate(SQLModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    done: Optional[bool] = None
''',
    "app/routes.py": '''from fastapi import APIRouter, Depends, HTTPException, Response
from sqlmodel import Session, select

from .db import get_session
from .models import Todo, TodoCreate, TodoUpdate

router = APIRouter(prefix="/api/todos", tags=["todos"])


@router.get("", response_model=list[Todo])
def list_todos(session: Session = Depends(get_session)):
    return session.exec(select(Todo).order_by(Todo.id)).all()


@router.post("", response_model=Todo, status_code=201)
def create_todo(body: TodoCreate, session: Session = Depends(get_session)):
    todo = Todo.model_validate(body)
    session.add(todo)
    session.commit()
    session.refresh(todo)
    return todo


@router.patch("/{todo_id}", response_model=Todo)
def update_todo(todo_id: int, body: TodoUpdate, session: Session = Depends(get_session)):
    todo = session.get(Todo, todo_id)
    if todo is None:
        raise HTTPException(404, "Todo not found")
    todo.sqlmodel_update(body.model_dump(exclude_unset=True))
    session.add(todo)
    session.commit()
    session.refresh(todo)
    return todo


@router.delete("/{todo_id}", status_code=204)
def delete_todo(todo_id: int, session: Session = Depends(get_session)):
    todo = session.get(Todo, todo_id)
    if todo is None:
        raise HTTPException(404, "Todo not found")
    session.delete(todo)
    session.commit()
    return Response(status_code=204)
''',
    "app/main.py": '''from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .db import init_db
from .routes import router

STATIC = Path(__file__).resolve().parent.parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(title="App", lifespan=lifespan)
app.include_router(router)


@app.get("/health")
def health():
    return {"ok": True}


app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(STATIC / "index.html")
''',
    "static/index.html": """<!doctype html>
<html lang="en" class="h-full">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Todos</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="min-h-full bg-slate-50 text-slate-900">
  <main class="mx-auto max-w-xl px-4 py-12">
    <h1 class="mb-6 text-3xl font-bold tracking-tight">Todos</h1>
    <form id="form" class="mb-6 flex gap-2">
      <input id="title" required maxlength="200" placeholder="What needs doing?"
             class="flex-1 rounded-lg border border-slate-300 px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500" />
      <button class="rounded-lg bg-indigo-600 px-4 py-2 font-medium text-white hover:bg-indigo-700">Add</button>
    </form>
    <ul id="list" class="space-y-2"></ul>
  </main>
  <script>
    const list = document.getElementById("list");
    async function load() {
      const todos = await (await fetch("/api/todos")).json();
      list.innerHTML = "";
      for (const t of todos) {
        const li = document.createElement("li");
        li.className = "flex items-center gap-3 rounded-lg border bg-white px-3 py-2 shadow-sm";
        li.innerHTML = `<input type="checkbox" ${t.done ? "checked" : ""} class="size-4">
          <span class="flex-1 ${t.done ? "line-through text-slate-400" : ""}"></span>
          <button class="text-sm text-red-600 hover:underline">Delete</button>`;
        li.querySelector("span").textContent = t.title;
        li.querySelector("input").onchange = async (e) => { await fetch(`/api/todos/${t.id}`, {method: "PATCH", headers: {"Content-Type": "application/json"}, body: JSON.stringify({done: e.target.checked})}); load(); };
        li.querySelector("button").onclick = async () => { await fetch(`/api/todos/${t.id}`, {method: "DELETE"}); load(); };
        list.appendChild(li);
      }
    }
    document.getElementById("form").onsubmit = async (e) => {
      e.preventDefault();
      const title = document.getElementById("title");
      await fetch("/api/todos", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({title: title.value})});
      title.value = ""; load();
    };
    load();
  </script>
</body>
</html>
""",
    "tests/test_api.py": '''from fastapi.testclient import TestClient

from app.main import app


def test_todo_lifecycle():
    with TestClient(app) as client:  # the lifespan creates the tables
        created = client.post("/api/todos", json={"title": "write tests"})
        assert created.status_code == 201
        todo_id = created.json()["id"]
        assert client.patch(f"/api/todos/{todo_id}", json={"done": True}).json()["done"] is True
        assert any(t["id"] == todo_id for t in client.get("/api/todos").json())
        assert client.delete(f"/api/todos/{todo_id}").status_code == 204
        assert client.patch(f"/api/todos/{todo_id}", json={"done": True}).status_code == 404
''',
}

MODERN_TEMPLATES: Dict[str, Dict[str, str]] = {
    "vite-react-ts": VITE_REACT_TS,
    "next-modern": NEXT_MODERN,
    "fastapi-modern": FASTAPI_MODERN,
}
