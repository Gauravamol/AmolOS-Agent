import { randomUUID } from "node:crypto";

/** Create a new workflow correlation id. */
export function newCorrelationId(): string {
  return randomUUID();
}
