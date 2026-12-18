import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { env } from "@pagerpilot/core";
import { z } from "zod";
import { clip, fail, getJson, safe, text } from "../util";

const READ = { readOnlyHint: true, openWorldHint: true } as const;

function gh<T>(path: string) {
  return getJson<T>(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
}

const configured = () => Boolean(env.GITHUB_TOKEN && env.GITHUB_REPO);
const NOT_CONFIGURED = fail("GitHub is not configured (set GITHUB_TOKEN and GITHUB_REPO). Use other evidence.");
const sinceIso = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

export function createGithubServer() {
  const server = new McpServer({ name: "pagerpilot-github", version: "0.1.0" });

  server.registerTool(
    "github_recent_commits",
    {
      title: "Recent commits",
      description: "Commits on the default branch in the last N hours, optionally limited to a path (e.g. a service directory).",
      inputSchema: { hours: z.number().int().min(1).max(336).default(24), path: z.string().optional() },
      annotations: READ,
    },
    safe(async ({ hours, path }) => {
      if (!configured()) return NOT_CONFIGURED;
      const q = new URLSearchParams({ since: sinceIso(hours), per_page: "30", ...(path ? { path } : {}) });
      const commits = await gh<{ sha: string; commit: { message: string; author: { name: string; date: string } } }[]>(`/commits?${q}`);
      if (!commits.length) return text(`No commits in the last ${hours}h.`);
      return text(commits.map((c) => `${c.sha.slice(0, 7)} ${c.commit.author.date} ${c.commit.author.name}: ${c.commit.message.split("\n")[0]}`).join("\n"));
    }),
  );

  server.registerTool(
    "github_commit",
    {
      title: "Commit diff",
      description: "Files changed in one commit with truncated patches. Use after spotting a suspicious commit or deploy.",
      inputSchema: { sha: z.string().min(7) },
      annotations: READ,
    },
    safe(async ({ sha }) => {
      if (!configured()) return NOT_CONFIGURED;
      const c = await gh<{ commit: { message: string }; files: { filename: string; status: string; additions: number; deletions: number; patch?: string }[] }>(`/commits/${sha}`);
      const files = c.files.map((f) => `--- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n${(f.patch ?? "").slice(0, 1500)}`);
      return text(clip(`${c.commit.message}\n\n${files.join("\n\n")}`));
    }),
  );

  server.registerTool(
    "github_recent_deploys",
    {
      title: "Recent deploy runs",
      description: "GitHub Actions workflow runs (deploys and builds) in the last N hours with result, commit and branch. Line these up against when the incident started.",
      inputSchema: { hours: z.number().int().min(1).max(336).default(48) },
      annotations: READ,
    },
    safe(async ({ hours }) => {
      if (!configured()) return NOT_CONFIGURED;
      const r = await gh<{ workflow_runs: { name: string; head_sha: string; head_branch: string; conclusion: string | null; status: string; event: string; created_at: string; html_url: string }[] }>(
        `/actions/runs?per_page=30&created=>${sinceIso(hours)}`,
      );
      if (!r.workflow_runs.length) return text(`No workflow runs in the last ${hours}h.`);
      return text(
        r.workflow_runs.map((w) => `${w.created_at} ${w.name} [${w.conclusion ?? w.status}] ${w.event} ${w.head_branch}@${w.head_sha.slice(0, 7)} ${w.html_url}`).join("\n"),
      );
    }),
  );

  server.registerTool(
    "github_merged_prs",
    {
      title: "Recently merged pull requests",
      description: "Pull requests merged in the last N hours, with titles and authors.",
      inputSchema: { hours: z.number().int().min(1).max(336).default(48) },
      annotations: READ,
    },
    safe(async ({ hours }) => {
      if (!configured()) return NOT_CONFIGURED;
      const since = Date.now() - hours * 3_600_000;
      const prs = await gh<{ number: number; title: string; user: { login: string }; merged_at: string | null; merge_commit_sha: string | null }[]>(
        `/pulls?state=closed&sort=updated&direction=desc&per_page=50`,
      );
      const merged = prs.filter((p) => p.merged_at && Date.parse(p.merged_at) >= since);
      if (!merged.length) return text(`No PRs merged in the last ${hours}h.`);
      return text(merged.map((p) => `#${p.number} ${p.merged_at} @${p.user.login} ${p.title} (merge ${p.merge_commit_sha?.slice(0, 7)})`).join("\n"));
    }),
  );

  return server;
}
