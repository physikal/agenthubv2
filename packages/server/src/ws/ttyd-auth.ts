/**
 * ttyd `-c agenthub:<token>` stores its credential as base64("agenthub:<token>").
 * ttyd checks this exact value on BOTH the HTTP upgrade `Authorization: Basic`
 * header and the first WS `{"AuthToken":...}` frame (see ttyd src/protocol.c).
 */
export function ttydCredential(agentToken: string): string {
  return Buffer.from(`agenthub:${agentToken}`).toString("base64");
}
