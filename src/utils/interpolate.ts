/**
 * Replaces `{key}` placeholders in a template string in a single pass.
 * Uses a replacer function so `$&`, `$$`, `$'`, `$100`, etc. in values are
 * treated literally and substituted values are never re-interpolated.
 */
export function interpolate(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}
