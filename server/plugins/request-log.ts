// One log line per API request so the host's function logs (or any log sink)
// can show which routes and clients generate traffic.
export default defineNitroPlugin((nitroApp) => {
  const started = new WeakMap<object, number>();
  nitroApp.hooks.hook("request", (event) => {
    started.set(event, Date.now());
  });
  nitroApp.hooks.hook("afterResponse", (event) => {
    const path = event.path ?? "";
    if (!path.startsWith("/api/")) return;
    const ms = Date.now() - (started.get(event) ?? Date.now());
    const token = (event.context.apiToken as { id: string } | undefined)?.id;
    const ua = (event.node.req.headers["user-agent"] ?? "").slice(0, 60);
    console.log(
      `[req] ${event.method} ${path.split("?")[0]} ${event.node.res.statusCode} ${ms}ms` +
        ` token=${token ?? "-"} ua="${ua}"`,
    );
  });
});
