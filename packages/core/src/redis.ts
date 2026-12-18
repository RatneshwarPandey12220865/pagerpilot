import { Redis } from "ioredis";
import { env } from "./config";

let shared: Redis | null = null;

/** Lazily connected so importing core never opens sockets (tests, CLIs). */
export function redis(): Redis {
  shared ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  return shared;
}

/** Subscribers need their own connection. */
export function createRedisConnection(): Redis {
  return new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
}

export const incidentChannel = (incidentId: string) => `incident:${incidentId}:events`;
export const INCIDENTS_CHANNEL = "incidents:changed";
