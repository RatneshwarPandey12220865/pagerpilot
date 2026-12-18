import { env } from "./config";
import { hmacSha256Hex, safeEqual } from "./crypto";

export const slackEnabled = () => Boolean(env.SLACK_BOT_TOKEN);

async function slackApi<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as T & { ok: boolean; error?: string };
  if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error}`);
  return json;
}

export async function postMessage(channel: string, text: string, blocks?: unknown[]) {
  return slackApi<{ ts: string; channel: string }>("chat.postMessage", { channel, text, blocks, unfurl_links: false });
}

export async function updateMessage(channel: string, ts: string, text: string, blocks?: unknown[]) {
  return slackApi<{ ts: string }>("chat.update", { channel, ts, text, blocks });
}

/** https://api.slack.com/authentication/verifying-requests-from-slack */
export function verifySlackSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined, now = Date.now()): boolean {
  if (!env.SLACK_SIGNING_SECRET || !timestamp || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false; // replay window
  const expected = `v0=${hmacSha256Hex(env.SLACK_SIGNING_SECRET, `v0:${timestamp}:${rawBody}`)}`;
  return safeEqual(expected, signature);
}

const mrkdwn = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });

export function approvalBlocks(opts: { incidentUrl: string; incidentTitle: string; actionId: string; summary: string; rationale: string; risk: string }) {
  return [
    mrkdwn(`:rotating_light: *<${opts.incidentUrl}|${opts.incidentTitle}>*`),
    mrkdwn(`*Proposed fix:* ${opts.summary}\n*Risk:* ${opts.risk}\n>${opts.rationale.replace(/\n/g, "\n>")}`),
    {
      type: "actions",
      block_id: `action:${opts.actionId}`,
      elements: [
        { type: "button", style: "primary", text: { type: "plain_text", text: "Approve" }, action_id: "approve", value: opts.actionId },
        { type: "button", style: "danger", text: { type: "plain_text", text: "Reject" }, action_id: "reject", value: opts.actionId },
      ],
    },
  ];
}

export function decidedBlocks(opts: { incidentUrl: string; incidentTitle: string; summary: string; decision: string; by: string }) {
  return [mrkdwn(`*<${opts.incidentUrl}|${opts.incidentTitle}>*`), mrkdwn(`*Proposed fix:* ${opts.summary}\n${opts.decision} by ${opts.by}`)];
}
