import type { MetadataRoute } from "next";

/** Installable app (N-01): home screen on phones, its own window on the computer. Colours from globals.css (--bg). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Stringer",
    short_name: "Stringer",
    description: "Redaktionens bot-team",
    lang: "sv",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f7f6f3",
    theme_color: "#f7f6f3",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
