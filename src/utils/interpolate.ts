export type InterpolationVars = Record<string, string | number>;

export function interpolate(template: string, vars: InterpolationVars): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}
