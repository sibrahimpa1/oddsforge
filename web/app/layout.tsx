import type { Metadata } from "next";
import { Barlow, Barlow_Condensed } from "next/font/google";
import Link from "next/link";
import Providers from "@/components/Providers";
import { SOURCE } from "@/lib/api";
import "./globals.css";

const body = Barlow({ variable: "--font-body", subsets: ["latin"], weight: ["400", "500", "600", "700"] });
const score = Barlow_Condensed({ variable: "--font-score", subsets: ["latin"], weight: ["500", "600", "700"] });

export const metadata: Metadata = {
  title: { default: "OddsForge", template: "%s | OddsForge" },
  description: "Match analysis for MLS and the Premier League: price every market from one model, change the assumptions, bet fake credits.",
};

export const dynamic = "force-dynamic"; // each response carries its own script nonce

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${body.variable} ${score.variable}`}>
      <body className="antialiased">
        <Providers>
          {children}
          <footer className="wrap small soft flex flex-wrap gap-x-6 gap-y-1 pb-24 pt-10">
            <span>Fake credits only</span>
            <Link className="link" href="/responsible">
              Limits and help
            </Link>
            <a className="link" href={SOURCE}>
              Source on GitHub
            </a>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
