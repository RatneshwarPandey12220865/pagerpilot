import type { FastifyReply, FastifyRequest } from "fastify";

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code = "error",
  ) {
    super(message);
  }
}

export const notFound = (what = "Resource") => new HttpError(404, `${what} not found`, "not_found");
export const badRequest = (msg: string) => new HttpError(400, msg, "bad_request");

export type Role = "admin" | "responder" | "viewer";
const RANK: Record<Role, number> = { viewer: 0, responder: 1, admin: 2 };

/** preHandler factory: the signed-in user must have at least `role`. */
export function requireRole(role: Role) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    if (RANK[req.user.role] < RANK[role]) throw new HttpError(403, `This needs the ${role} role`, "forbidden");
  };
}
