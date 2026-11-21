/** Shared stand-ins for the backend's real answers. Not a test file itself. */

/** What GET /health returns from backend/app/main.py. */
export const HEALTHY = { status: "ok", model: "claude-sonnet-4-6", paused: false };
export const PAUSED = { status: "ok", model: "claude-sonnet-4-6", paused: true };

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The page Render serves, with a 503, for every path of a suspended service. */
export const suspendedPage = () =>
  new Response(
    "<!DOCTYPE html>\n<html lang=\"en\">\n<head><title>Service Suspended</title></head>\n" +
      "<body>\nThis service has been suspended by its owner.\n</body>\n</html>\n",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
