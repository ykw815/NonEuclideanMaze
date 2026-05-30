/** Join a site-root path with Vite's configured base (supports subpath hosting). */
export function baseUrl(path: string): string {
  const rel = path.replace(/^\//, '');
  const base = import.meta.env.BASE_URL;
  return `${base.endsWith('/') ? base : `${base}/`}${rel}`;
}
