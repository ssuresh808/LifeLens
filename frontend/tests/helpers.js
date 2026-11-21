/** Shared stand-ins for the backend's real answers. Not a test file itself. */

/** What GET /health returns from backend/app/main.py. */
export const HEALTHY = { status: "ok", model: "claude-sonnet-4-6", paused: false };
export const PAUSED = { status: "ok", model: "claude-sonnet-4-6", paused: true };

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SUSPENDED_BODY =
  "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n    <meta charset=\"UTF-8\">\n" +
  "    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n" +
  "    <title>Service Suspended</title>\n</head>\n<body>\n" +
  "This service has been suspended by its owner.\n</body>\n</html>\n";

/** What Render answers, for every path of a suspended service, as captured
 * through the Vercel rewrite: a 503, this page, and this routing header. */
export const suspendedPage = () =>
  new Response(SUSPENDED_BODY, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "x-render-routing": "suspend-by-user" },
  });

/** The same answer with one of its two tells removed. */
export const suspendedHeaderOnly = () =>
  new Response("", { status: 503, headers: { "x-render-routing": "suspend-by-user" } });
export const suspendedPageOnly = () =>
  new Response(SUSPENDED_BODY, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });

/** An error page from a proxy or host that is not a suspension. */
export const errorPage = (status = 502) =>
  new Response("<html><body>Bad Gateway</body></html>", { status, headers: { "Content-Type": "text/html" } });
