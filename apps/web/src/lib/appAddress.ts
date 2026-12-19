/** Accept a bare host like the launcher does, but never store credentials or non-web schemes. */
export function appAddress(raw: string) {
  const value = raw.trim();
  if (!value || /[\s\\]/.test(value) || (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !/^https?:\/\//i.test(value)))
    return;
  const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const parsed = URL.parse(url);
  if (!parsed?.hostname || parsed.username || parsed.password || parsed.port === '0') return;
  return { url, port: parsed.port ? Number(parsed.port) : undefined };
}
