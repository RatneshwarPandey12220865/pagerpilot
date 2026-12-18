import { GitPullRequest, ScrollText, ShieldCheck, Workflow } from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";

const steps = [
  { icon: Workflow, title: "Alerts become incidents", body: "Alertmanager, Sentry and generic webhooks are deduplicated and grouped by service, so one fault pages once." },
  { icon: ScrollText, title: "The agent investigates", body: "It forms hypotheses and tests them against Prometheus, Loki, Sentry and GitHub through MCP servers, showing its work live." },
  { icon: ShieldCheck, title: "You approve the fix", body: "Remediation runs only after a human clicks Approve, in the app or in Slack. A kill switch stops everything at once." },
  { icon: GitPullRequest, title: "It writes the postmortem", body: "Once the alerts resolve it drafts a blameless postmortem and remembers the incident for next time." },
];

export default function Landing() {
  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <Logo />
        <div className="flex gap-2">
          <Link href="/login">
            <Button variant="ghost">Sign in</Button>
          </Link>
          <Link href="/register">
            <Button>Get started</Button>
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 pb-24 pt-16">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-signal-400">AI on-call engineer</p>
        <h1 className="mt-4 max-w-3xl text-4xl font-semibold leading-tight text-ink-100 md:text-5xl">
          The first responder that has already read the dashboards when you open your laptop.
        </h1>
        <p className="mt-5 max-w-2xl text-lg text-ink-400">
          PagerPilot picks up alerts, investigates them the way a senior SRE would, and proposes the fix. Nothing changes in production until a person approves it.
        </p>
        <div className="mt-14 grid gap-px overflow-hidden rounded-lg border border-ink-800 bg-ink-800 md:grid-cols-2">
          {steps.map((s, i) => (
            <div key={s.title} className="bg-ink-900 p-6">
              <div className="flex items-center gap-3">
                <span className="font-mono text-xs text-ink-500">0{i + 1}</span>
                <s.icon className="h-4 w-4 text-signal-400" />
                <h2 className="font-medium text-ink-100">{s.title}</h2>
              </div>
              <p className="mt-2 text-sm text-ink-400">{s.body}</p>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
