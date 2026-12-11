/**
 * Hide obvious credentials before anything is stored, shown or logged. Owner: Builder G.
 *
 * Redaction must never hide what runs: an unquoted value stops at whitespace, quotes and shell operators
 * (`; & | < > ( )`, backtick, `$(`), so `TOKEN=x;echo ok` shows as `TOKEN=•••;echo ok`. A double-quoted value that
 * expands a command (`"$(…)"`) is left visible.
 */

const KEY = '(password|passwd|secret|token|api[_-]?key|authorization)';
const VALUE = String.raw`(?!Bearer\s)("(?:[^"\`$]|\$(?!\())*"|'[^']*'|(?:(?!\$\()[^\s'"\`;&|<>()])+)`;
/** `KEY=…` (no space after `=`: `KEY= cmd` runs cmd), `KEY: …` and JSON-style `"key": "…"`. */
const SECRET = new RegExp(`${KEY}("?\\s*(?:=|:\\s*))${VALUE}`, 'gi');
const BEARER = /\bBearer\s+(?:(?!\$\()[^\s"'`;&|<>()])+/gi;
export const redact = (text: string) => text.replace(BEARER, 'Bearer •••').replace(SECRET, '$1$2•••');
