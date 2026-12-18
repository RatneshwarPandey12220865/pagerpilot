import Link from "next/link";

export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2">
      <span className="flex h-6 w-6 items-center justify-center rounded bg-signal-500 font-mono text-xs font-bold text-ink-950">P</span>
      <span className="font-semibold tracking-tight text-ink-100">PagerPilot</span>
    </Link>
  );
}
