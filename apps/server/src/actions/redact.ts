/**
 * Hide obvious credentials before anything is stored, shown or logged. Owner: Builder G.
 *
 * Redaction must never hide what runs: an unquoted value stops at whitespace, quotes and shell operators
 * (`; & | < > ( )`, backtick, `$(`), so `TOKEN=x;echo ok` shows as `TOKEN=•••;echo ok`. A double-quoted value that
 * expands a command (`"$(…)"`) is left visible.
 */

const KEY = '(password|passwd|secret|token|api[_-]?key|authorization)';
const VALUE = String.raw`(?!Bearer\s)("(?:[^"\`$]|\$(?!\())*"|'[^']*'|(?:(?!\$\()[^\s'"\`;&|<>()])+)`;
/** `KEY=…`, `KEY: …` and JSON-style `"key": "…"`. */
const SECRET = new RegExp(`${KEY}("?\\s*[=:]\\s*)${VALUE}`, 'gi');
const BEARER = /\bBearer\s+(?:(?!\$\()[^\s"'`;&|<>()])+/gi;
/** A whole argument that is one `key=value` (or `--key=value`): the value is the rest of the argument. */
const WHOLE = new RegExp(`^(-{0,2}[\\w-]*${KEY}\\s*[=:]\\s*)(?!Bearer\\s)(.+)$`, 'is');

export const redact = (text: string) => text.replace(BEARER, 'Bearer •••').replace(SECRET, '$1$2•••');

/**
 * Redact one argv element before it is quoted for display. A shell script (`sh -c <script>`) is redacted like any
 * text, so its other commands stay visible; any other `key=value` argument hides its whole value.
 */
export const redactArg = (arg: string, script = false) =>
  script ? redact(arg) : redact(arg.replace(WHOLE, (_match, prefix: string) => `${prefix}•••`));
