"use client";

import { Sidebar } from "@/components/sidebar";
import { useRequireAuth } from "@/lib/auth";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { me, loading } = useRequireAuth();
  if (loading || !me) return <div className="flex min-h-screen items-center justify-center text-sm text-ink-500">Loading…</div>;
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="min-w-0 flex-1 px-8 py-7">
        <div className="mx-auto max-w-7xl">{children}</div>
      </main>
    </div>
  );
}
