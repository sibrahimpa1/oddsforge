import localFont from "next/font/local";
import Providers from "./Providers";
import Side from "./Side";
import "@/app/globals.css";

// Outfit, SIL Open Font License, see fonts/outfit-LICENSE.txt
const outfit = localFont({ src: "../fonts/outfit.woff2", variable: "--font-outfit", weight: "100 900", display: "swap" });

export default function Shell({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={outfit.variable}>
      <body>
        <a href="#main" className="btn sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50">
          Skip to content
        </a>
        <Providers>
          <div className="app">
            <Side />
            <div className="min-w-0">{children}</div>
          </div>
        </Providers>
      </body>
    </html>
  );
}
