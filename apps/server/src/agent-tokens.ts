/**
 * Per-host keepwatch-agent tokens. Same storage as MCP tokens (auth.ts): a mode-0600 JSON file of names and SHA-256
 * hashes, never the token itself. The token name is the host id the agent reports for.
 */
import { bearerName, credentialHash, listTokens, newCredential, tokenName, updateTokens } from './auth';

export const validAgentHost = (hostId: string) => tokenName.safeParse(hostId).success;

/** Creates a token for `hostId` and returns it (shown once). Fails when the host already has one. */
export function addAgentToken(file: string, hostId: string) {
  if (!validAgentHost(hostId))
    throw new Error('Use a host id of 1 to 64 letters, digits, dots, underscores or dashes.');
  const token = newCredential();
  updateTokens(file, (tokens) => {
    if (tokens.some(({ name }) => name === hostId)) throw new Error('That host already has an agent token.');
    return [...tokens, { name: hostId, hash: credentialHash(token) }];
  });
  return token;
}

export function revokeAgentToken(file: string, hostId: string) {
  updateTokens(file, (tokens) => {
    const kept = tokens.filter(({ name }) => name !== hostId);
    if (kept.length === tokens.length) throw new Error('No agent token for that host.');
    return kept;
  });
}

export const listAgentTokens = (file: string) => listTokens(file);

/** The host id whose token matches the `Authorization: Bearer …` header, or undefined. Constant-time per token. */
export const agentHost = (file: string | undefined, authorization: string | undefined) =>
  bearerName(file, authorization);
