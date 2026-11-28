/** Resolve a timeline `src` to a loadable URL. Pure; shared by the browser preview and the render-service. */
export function resolveSrc(src: string, assetBase?: string, assetUrls?: Record<string, string>): string {
  if (!src.startsWith("asset:")) return src;
  const id = src.slice(6);
  const signed = assetUrls?.[id];
  if (signed) return signed;
  return `${(assetBase ?? "").replace(/\/$/, "")}/api/assets/${id}/file`;
}
