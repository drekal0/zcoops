"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { CubeDefs } from "@/components/ui";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/pools", label: "Pools" },
  { href: "/quizzes", label: "Quizzes" },
  { href: "/play", label: "Join game" },
  { href: "/my-pools", label: "My pools" },
  { href: "/create", label: "Create pool" },
];

function Sun() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}
function Moon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </svg>
  );
}
function Burger() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  );
}

export default function AppChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/";
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [network, setNetwork] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setTheme((document.documentElement.dataset.theme as any) === "dark" ? "dark" : "light");
    fetch("/api/overview?lite=1").then((r) => (r.ok ? r.json() : null)).then((d) => d && setNetwork(d.network)).catch(() => {});
  }, []);
  useEffect(() => setOpen(false), [pathname]);

  function toggle() {
    const t = theme === "dark" ? "light" : "dark";
    setTheme(t);
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("zc-theme", t); } catch {}
  }

  const active = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <>
      <CubeDefs />
      <header className="hdr">
        <div className="wrap">
          <Link href="/" className="wordmark" aria-label="zcoops home">
            <span className="mark" aria-hidden="true">
              <svg width="30" height="30" viewBox="0 0 32 32">
                <circle cx="12" cy="16" r="9" fill="var(--gold)" />
                <circle cx="20" cy="16" r="9" fill="none" stroke="var(--zblue)" strokeWidth="2.4" />
                <path d="M9 12.5h6l-6 7h6" fill="none" stroke="#1a1300" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="zw">zcoops</span>
          </Link>
          <nav className={`nav${open ? " open" : ""}`}>
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={active(n.href) ? "on" : ""}>{n.label}</Link>
            ))}
          </nav>
          <div className="hdr-tools">
            {network && (
              <span className="net"><i />{network}</span>
            )}
            <button className="icon-btn" onClick={toggle} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
              {theme === "dark" ? <Sun /> : <Moon />}
            </button>
            <button className="icon-btn menu-btn" onClick={() => setOpen((o) => !o)} aria-label="Menu"><Burger /></button>
          </div>
        </div>
      </header>
      <div className="wrap">{children}</div>
      <footer className="ftr">
        <div className="wrap">
          <span>zcoops · community claim pools for Zcash · shielded by default</span>
          <span className="links">
            <Link href="/pools">Pools</Link>
            <Link href="/quizzes">Quizzes</Link>
            <a href="https://zodl.com/download/" target="_blank" rel="noopener">Get a wallet ↗</a>
            <a href="https://github.com/drekal0/zcoops" target="_blank" rel="noopener">GitHub ↗</a>
          </span>
        </div>
      </footer>
    </>
  );
}
