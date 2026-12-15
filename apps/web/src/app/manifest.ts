import type { MetadataRoute } from "next";

/** Installable app (N-01): home screen on phones, its own window on the computer. Colours from globals.css (--bg). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Stringer",
    short_name: "Stringer",
    description: "Notisens bot-team",
    lang: "sv",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f6f4f1",
    theme_color: "#f6f4f1",
    icons: [
      { src: "/icons/icon-192.png?v=2", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png?v=2", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png?v=2", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
