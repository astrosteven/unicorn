import type { Metadata } from "next";
import "./globals.css";
import "./mobile.css";
import { IS_SPAM } from "@/lib/site";
import SpamShell from "./SpamShell";
import SideHaze from "./SideHaze";

// SPAM-mode build (lib/site.ts): SPAM's title, light theme (scripts/build_spam.sh swaps in
// app/globals-spam.css) and its own nav + footer around every page.
export const metadata: Metadata = IS_SPAM
  ? { title: "SPAM", description: "SPAM — JWST medium-band catalog of the CEERS field" }
  : { title: "UNICORN", description: "UNICORN Survey — Photometric Redshift Catalogs" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        {IS_SPAM
          ? <SpamShell>{children}</SpamShell>
          : <div className="page-wrapper">{children}</div>}
        {!IS_SPAM && <SideHaze />}
      </body>
    </html>
  );
}
