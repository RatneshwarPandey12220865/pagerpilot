import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

export const EMBEDDING_DIMENSIONS = 1024;

export const roleEnum = pgEnum("user_role", ["admin", "responder", "viewer"]);
export const alertSourceEnum = pgEnum("alert_source", ["alertmanager", "sentry", "generic"]);
export const alertStatusEnum = pgEnum("alert_status", ["firing", "resolved"]);
export const severityEnum = pgEnum("severity", ["critical", "high", "warning", "info"]);
export const incidentStatusEnum = pgEnum("incident_status", [
  "open",
  "investigating",
  "awaiting_approval",
  "mitigating",
  "monitoring",
  "resolved",
  "escalated",
]);
export const eventKindEnum = pgEnum("event_kind", [
  "alert",
  "alert_resolved",
  "status",
  "hypothesis",
  "tool_call",
  "finding",
  "conclusion",
  "action_proposed",
  "action_approved",
  "action_rejected",
  "action_executed",
  "action_failed",
  "action_blocked",
  "note",
  "postmortem",
]);
export const actionKindEnum = pgEnum("action_kind", ["restart_service", "rollback_deploy", "scale_service", "toggle_feature_flag"]);
export const riskEnum = pgEnum("risk", ["low", "medium", "high"]);
export const actionStatusEnum = pgEnum("action_status", [
  "proposed",
  "approved",
  "rejected",
  "executing",
  "succeeded",
  "failed",
  "expired",
  "blocked",
]);
export const autonomyEnum = pgEnum("autonomy", ["observe", "suggest", "auto_low_risk"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: roleEnum("role").notNull().default("responder"),
  slackUserId: text("slack_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const services = pgTable("services", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  description: text("description"),
  ownerTeam: text("owner_team"),
  repo: text("repo"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: serial("number").notNull(),
    title: text("title").notNull(),
    status: incidentStatusEnum("status").notNull().default("open"),
    severity: severityEnum("severity").notNull(),
    service: text("service").notNull(),
    workflowId: text("workflow_id"),
    summary: text("summary"),
    rootCause: text("root_cause"),
    confidence: real("confidence"),
    alertCount: integer("alert_count").notNull().default(1),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    mitigatedAt: timestamp("mitigated_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    llmInputTokens: integer("llm_input_tokens").notNull().default(0),
    llmOutputTokens: integer("llm_output_tokens").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("incidents_status_idx").on(t.status, t.service), index("incidents_created_idx").on(t.createdAt)],
);

export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: alertSourceEnum("source").notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: alertStatusEnum("status").notNull(),
    severity: severityEnum("severity").notNull(),
    title: text("title").notNull(),
    service: text("service").notNull(),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    annotations: jsonb("annotations").$type<Record<string, string>>().notNull().default({}),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    occurrences: integer("occurrences").notNull().default(1),
    incidentId: uuid("incident_id").references(() => incidents.id, { onDelete: "set null" }),
  },
  (t) => [index("alerts_fingerprint_idx").on(t.fingerprint, t.status), index("alerts_incident_idx").on(t.incidentId)],
);

/** The incident timeline. `parentId` links events into the investigation graph. */
export const incidentEvents = pgTable(
  "incident_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => incidents.id, { onDelete: "cascade" }),
    kind: eventKindEnum("kind").notNull(),
    actor: text("actor").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    parentId: uuid("parent_id"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("incident_events_incident_idx").on(t.incidentId, t.seq)],
);

export const actions = pgTable(
  "actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => incidents.id, { onDelete: "cascade" }),
    kind: actionKindEnum("kind").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    rationale: text("rationale").notNull(),
    risk: riskEnum("risk").notNull(),
    status: actionStatusEnum("status").notNull().default("proposed"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    result: text("result"),
    hypothesisEventId: uuid("hypothesis_event_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("actions_incident_idx").on(t.incidentId)],
);

export interface PostmortemData {
  summary: string;
  impact: string;
  rootCause: string;
  detection: string;
  resolution: string;
  timeline: { at: string; event: string }[];
  whatWentWell: string[];
  whatWentWrong: string[];
  actionItems: { title: string; owner: string; priority: "P1" | "P2" | "P3" }[];
}

export const postmortems = pgTable("postmortems", {
  id: uuid("id").primaryKey().defaultRandom(),
  incidentId: uuid("incident_id")
    .notNull()
    .unique()
    .references(() => incidents.id, { onDelete: "cascade" }),
  markdown: text("markdown").notNull(),
  data: jsonb("data").$type<PostmortemData>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Resolved incidents, embedded so the agent can recall similar past incidents. */
export const incidentMemories = pgTable(
  "incident_memories",
  {
    incidentId: uuid("incident_id")
      .primaryKey()
      .references(() => incidents.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("incident_memories_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops"))],
);

export const runbooks = pgTable(
  "runbooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    service: text("service"),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("runbooks_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops"))],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    ip: text("ip"),
  },
  (t) => [index("audit_log_at_idx").on(t.at)],
);

/** Single-row table (id = 1) for org-wide agent policy. */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  killSwitch: boolean("kill_switch").notNull().default(false),
  autonomy: autonomyEnum("autonomy").notNull().default("suggest"),
  slackChannel: text("slack_channel"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const slackMessages = pgTable(
  "slack_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actionId: uuid("action_id").references(() => actions.id, { onDelete: "cascade" }),
    incidentId: uuid("incident_id").references(() => incidents.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    ts: text("ts").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("slack_messages_action_idx").on(t.actionId), index("slack_messages_incident_idx").on(t.incidentId)],
);

export type User = typeof users.$inferSelect;
export type Incident = typeof incidents.$inferSelect;
export type Alert = typeof alerts.$inferSelect;
export type IncidentEvent = typeof incidentEvents.$inferSelect;
export type Action = typeof actions.$inferSelect;
export type Settings = typeof settings.$inferSelect;
export type Severity = (typeof severityEnum.enumValues)[number];
export type IncidentStatus = (typeof incidentStatusEnum.enumValues)[number];
export type EventKind = (typeof eventKindEnum.enumValues)[number];
export type ActionKind = (typeof actionKindEnum.enumValues)[number];
export type Risk = (typeof riskEnum.enumValues)[number];
export type Autonomy = (typeof autonomyEnum.enumValues)[number];

export const OPEN_STATUSES: IncidentStatus[] = ["open", "investigating", "awaiting_approval", "mitigating", "monitoring", "escalated"];
