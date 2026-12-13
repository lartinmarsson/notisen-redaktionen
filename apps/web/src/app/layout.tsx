import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/providers";
import { ServiceWorkerSetup } from "@/components/pwa/service-worker-setup";
import "./globals.css";

export const metadata: Metadata = {
  title: "Redaktionen",
  description: "Redaktionens bot-team",
  // N-01: installed on the home screen (iOS reads these; the manifest is app/manifest.ts).
  appleWebApp: { capable: true, title: "Stringer", statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f6f3" },
    { media: "(prefers-color-scheme: dark)", color: "#141413" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body>
        <Providers>
          <ServiceWorkerSetup />
          {children}
        </Providers>
      </body>
    </html>
  );
}
