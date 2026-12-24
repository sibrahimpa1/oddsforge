import { Barlow, Barlow_Condensed } from "next/font/google";
import Link from "next/link";
import Providers from "./Providers";
import ResetDemo from "./ResetDemo";
import { DEMO, SOURCE } from "@/lib/api";
import "@/app/globals.css";

const body = Barlow({ variable: "--font-body", subsets: ["latin"], weight: ["400", "500", "600", "700"] });
const score = Barlow_Condensed({ variable: "--font-score", subsets: ["latin"], weight: ["500", "600", "700"] });

export default function Shell({ children }: Readonly<{ children: React.ReactNode }>) {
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
            {DEMO && <ResetDemo />}
          </footer>
        </Providers>
      </body>
    </html>
  );
}
