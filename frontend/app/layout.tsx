import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AuthProvider } from "@/hooks/useAuth";
import { OSProvider } from "@/hooks/useOS";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Lumia OS",
  description: "An operating system where every app is an AI agent.",
};

export const viewport: Viewport = {
  colorScheme: "dark light",
  themeColor: "#050506",
};

/* Runs before first paint: resolves the theme and skips the boot screen when it
   already played this session. Kept tiny and dependency free. */
const INIT = `(function(){var d=document.documentElement;try{var s=JSON.parse(localStorage.getItem('lumia.os.v1')||'null');var p=(s&&s.prefs&&s.prefs.theme)||'auto';var t=p==='auto'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):p;d.dataset.theme=t;if(sessionStorage.getItem('lumia.booted'))d.dataset.boot='skip'}catch(e){d.dataset.theme='dark'}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} min-h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: INIT }} />
      </head>
      <body className="min-h-full">
        <AuthProvider>
          <OSProvider>{children}</OSProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
