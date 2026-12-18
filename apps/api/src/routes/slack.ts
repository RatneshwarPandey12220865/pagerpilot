import { db, schema, slack } from "@pagerpilot/core";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { decideAction } from "../decisions";
import { HttpError } from "../lib";

interface BlockActionPayload {
  type: string;
  user: { id: string; username?: string; name?: string };
  actions: { action_id: string; value: string }[];
  response_url?: string;
}

async function ephemeral(responseUrl: string | undefined, text: string) {
  if (!responseUrl) return;
  await fetch(responseUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }) }).catch(
    () => undefined,
  );
}

async function handleDecision(payload: BlockActionPayload, act: { action_id: string; value: string }) {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.slackUserId, payload.user.id));
  if (!user || user.role === "viewer") {
    await ephemeral(payload.response_url, "Link your Slack account to a PagerPilot responder account (Settings, Profile) before approving fixes.");
    return;
  }
  try {
    await decideAction(act.value, act.action_id === "approve", user.email, "slack");
  } catch (err) {
    await ephemeral(payload.response_url, err instanceof Error ? err.message : "Could not record that decision.");
  }
}

/**
 * Slack interactivity: Approve / Reject buttons on proposal messages.
 * Requests are signed by Slack; the clicking Slack user must be linked to a
 * PagerPilot account with the responder role, so approvals stay attributable.
 */
export async function slackRoutes(app: FastifyInstance) {
  app.post("/interactions", { config: { rawBody: true } }, async (req, reply) => {
    const raw = typeof req.rawBody === "string" ? req.rawBody : (req.rawBody?.toString("utf8") ?? "");
    const ts = req.headers["x-slack-request-timestamp"];
    const sig = req.headers["x-slack-signature"];
    if (!slack.verifySlackSignature(raw, typeof ts === "string" ? ts : undefined, typeof sig === "string" ? sig : undefined)) {
      throw new HttpError(401, "Invalid Slack signature");
    }

    const payload = JSON.parse((req.body as { payload?: string }).payload ?? "{}") as BlockActionPayload;
    const act = payload.actions?.[0];
    if (payload.type !== "block_actions" || !act || !["approve", "reject"].includes(act.action_id)) return reply.status(200).send();

    // Acknowledge within Slack's 3 second budget; record the decision right after.
    setImmediate(() => void handleDecision(payload, act));
    return reply.status(200).send();
  });
}
