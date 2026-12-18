"use client";

import { BookOpen, LayoutDashboard, LogOut, ScrollText, Settings, Siren } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "@/components/logo";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

const nav = [
  { href: "/incidents", label: "Incidents", icon: Siren },
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/runbooks", label: "Runbooks", icon: BookOpen },
  { href: "/audit", label: "Audit log", icon: ScrollText },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { me, logout } = useAuth();
  const [killSwitch, setKillSwitch] = useState(false);

  useEffect(() => {
    const load = () =>
      api<{ settings: { killSwitch: boolean } }>("/settings")
        .then((r) => setKillSwitch(r.settings.killSwitch))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [pathname]);

  return (
    <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r border-ink-800 bg-ink-900">
      <div className="px-4 py-4">
        <Logo href="/incidents" />
      </div>
      {killSwitch && (
        <Link href="/settings" className="mx-3 mb-3 rounded-md bg-red-600 px-3 py-2 text-xs font-semibold text-white">
          KILL SWITCH ON
          <span className="block font-normal opacity-90">Agent actions are blocked</span>
        </Link>
      )}
      <nav className="flex-1 space-y-0.5 px-2">
        {nav.map((item) => {
          const active = pathname === item.href || pathname.startsWith(item.href + "/");
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn("flex items-center gap-2.5 rounded-md px-3 py-2 text-sm", active ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:bg-ink-850 hover:text-ink-200")}
            >
              <item.icon className={cn("h-4 w-4", active && "text-signal-400")} />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-ink-800 px-4 py-3">
        <p className="truncate text-sm text-ink-200">{me?.name}</p>
        <p className="font-mono text-[11px] uppercase text-ink-500">{me?.role}</p>
        <button
          onClick={() => {
            logout();
            router.replace("/login");
          }}
          className="mt-2 flex items-center gap-2 text-xs text-ink-400 hover:text-ink-100"
        >
          <LogOut className="h-3.5 w-3.5" /> Sign out
        </button>
      </div>
    </aside>
  );
}
