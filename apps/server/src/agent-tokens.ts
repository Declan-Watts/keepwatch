/**
 * Per-host keepwatch-agent tokens. Same storage as MCP tokens (auth.ts): a mode-0600 JSON file of names and SHA-256
 * hashes, never the token itself, each marked `purpose: 'agent'` so an MCP token never passes as an agent's (or the
 * reverse). The token name is the exact host id Keepwatch shows (`web-01`, `pve:qemu:122`); there is no name or IP
 * matching.
 */
import { agentHostId, bearerName, credentialHash, listTokens, newCredential, updateTokens } from './auth';

export const validAgentHost = (hostId: string) => agentHostId.safeParse(hostId).success;

/** Creates a token for `hostId` and returns it (shown once). Fails when the host already has one. */
export function addAgentToken(file: string, hostId: string) {
  if (!validAgentHost(hostId))
    throw new Error('Use a host id of 1 to 64 letters, digits, dots, colons, underscores or dashes.');
  const token = newCredential();
  updateTokens(file, (tokens) => {
    if (tokens.some(({ name }) => name === hostId)) throw new Error('That host already has an agent token.');
    return [...tokens, { name: hostId, hash: credentialHash(token), purpose: 'agent' }];
  });
  return token;
}

export function revokeAgentToken(file: string, hostId: string) {
  updateTokens(file, (tokens) => {
    const kept = tokens.filter(({ name, purpose }) => name !== hostId || purpose !== 'agent');
    if (kept.length === tokens.length) throw new Error('No agent token for that host.');
    return kept;
  });
}

export const listAgentTokens = (file: string) => listTokens(file, 'agent');

/** The host id whose agent token matches the `Authorization: Bearer …` header, or undefined. */
export const agentHost = (file: string | undefined, authorization: string | undefined) =>
  bearerName(file, authorization, 'agent');
