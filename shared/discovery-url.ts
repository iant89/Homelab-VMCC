/** Validate an explicit browser URL. This does not authorize server-side requests. */
export function discoveryBrowserUrl(value: string): string | null {
  const text = value.trim();
  if (text.length > 2048 || !/^https?:\/\/[^/]/i.test(text) || /[\s\\\u0000-\u001f\u007f]/u.test(text)) return null;
  // Reject even empty userinfo and opaque or ambiguous authorities.
  const authority = text.slice(text.indexOf('://') + 3).split(/[/?#]/, 1)[0];
  if (authority.includes('@')) return null;
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.port === '0') return null;
    return url.href.length <= 2048 ? url.href : null;
  } catch { return null; }
}
