// A dependency-free local replacement for the development Nginx gateway.
// It keeps browser traffic on one origin (127.0.0.1:8080) while Java, Workbench and Vite stay
// on their own ports. Streaming and Upgrade requests are proxied without buffering.
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const AUTH_ACTIONS = new Set(["publicKey", "doLogin", "verify", "verifyByApiKey", "verifyTicket", "logout"]);

function withScheme(value) {
  return /^https?:\/\//iu.test(value) ? value : `http://${value}`;
}

function basePrefix(value) {
  const trimmed = (value || "").replace(/\/+$/u, "");
  return trimmed && !trimmed.startsWith("/") ? `/${trimmed}` : trimmed;
}

export function gatewayConfig(environment = process.env) {
  const publicBasePath = basePrefix(environment.PUBLIC_BASE_PATH);
  return {
    host: environment.GATEWAY_HOST || "127.0.0.1",
    port: Number(environment.GATEWAY_PORT || 8080),
    publicBasePath,
    legacyPrefix: environment.LEGACY_API_PREFIX || "data-agent",
    webMount: environment.WEB_MOUNT || "",
    workbench: withScheme(environment.WORKBENCH_UPSTREAM || "http://127.0.0.1:3000"),
    web: withScheme(environment.WEB_UPSTREAM || "http://127.0.0.1:5173"),
    java: withScheme(environment.JAVA_UPSTREAM || "http://127.0.0.1:18087"),
    datagov: environment.DATAGOV_API_UPSTREAM ? withScheme(environment.DATAGOV_API_UPSTREAM) : null,
    siteVerify: environment.SITE_VERIFY_DIRECTORY || null,
  };
}

function stripBase(pathname, config) {
  if (!config.publicBasePath) return pathname;
  if (pathname === config.publicBasePath) return "/";
  if (!pathname.startsWith(`${config.publicBasePath}/`)) return null;
  return pathname.slice(config.publicBasePath.length) || "/";
}

function directRoute(pathname, search, config) {
  const relative = stripBase(pathname, config);
  if (relative === null) return null;
  const path = relative;
  const withQuery = path + search;

  if (config.publicBasePath && pathname === config.publicBasePath) {
    return { kind: "redirect", status: 308, location: `${config.publicBasePath}/${search}` };
  }

  const internal = new RegExp(
    `^/(?:internal|api/data-query/internal|${config.legacyPrefix.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/internal)(?:/|$)`,
    "iu",
  );
  if (internal.test(path)) return { kind: "blocked" };
  if (path === "/login.html") return { kind: "redirect", status: 302, location: `${config.publicBasePath}/#/login${search}` };

  if (path === "/ontology-manager" || path === "/ontology-manager/" || path === "/ontology-manager/index.html") {
    return {
      kind: "redirect", status: 302,
      location: `${config.publicBasePath}/?__manager=1${search ? `&${search.slice(1)}` : ""}`,
    };
  }
  if (path.startsWith("/ontology-manager/")) {
    return { kind: "redirect", status: 302, location: `${config.publicBasePath}/?__manager=1#/${path.slice("/ontology-manager/".length)}` };
  }
  if (path === "/observe" || path.startsWith("/observe/")) {
    return { kind: "redirect", status: 302, location: `${config.publicBasePath}/#/ops${path.slice("/observe".length)}${search}` };
  }

  if (path === "/apps" || path.startsWith("/apps/")) {
    if (path.startsWith("/apps/app-datagov-workbench/")) {
      if (!config.datagov) return { kind: "blocked" };
      if (path.startsWith("/apps/app-datagov-workbench/api/")) {
        return {
          kind: "proxy", upstream: config.datagov, path: path.slice("/apps/app-datagov-workbench".length), search,
          forwardPrefix: config.publicBasePath, preserveHost: true,
        };
      }
      return { kind: "proxy", upstream: config.datagov, path, search, forwardPrefix: config.publicBasePath, preserveHost: true };
    }
    if (path === "/apps") return { kind: "blocked" };
    return { kind: "apps", path, search, uri: withQuery };
  }

  let match;
  if ((match = /^\/api\/data-query(?:\/(.*))?$/u.exec(path))) {
    return { kind: "proxy", upstream: config.java, path: `/${match[1] ?? ""}`, search };
  }
  if ((match = /^\/api\/auth\/([^/]+)$/u.exec(path)) && AUTH_ACTIONS.has(match[1])) {
    return { kind: "proxy", upstream: config.java, path: `/sso/${match[1]}`, search };
  }
  if ((match = new RegExp(`^/${config.legacyPrefix.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:/(.*))?$`, "u").exec(path))) {
    return { kind: "proxy", upstream: config.java, path: `/${match[1] ?? ""}`, search };
  }
  if (path === "/config.js" || path === "/api" || path.startsWith("/api/") || path === "/mcp" || path.startsWith("/mcp/")) {
    return { kind: "proxy", upstream: config.workbench, path, search };
  }
  if (path.startsWith("/apps-sdk/")) {
    return { kind: "proxy", upstream: config.workbench, path, search };
  }
  return { kind: "proxy", upstream: config.web, path: `${config.webMount}${path}`, search };
}

/** Pure route decision used by the server and by the script tests. */
export function routeRequest(requestUrl, config) {
  const url = new URL(requestUrl, "http://gateway.local");
  return directRoute(url.pathname, url.search, config);
}

function publicHost(req) {
  const forwarded = req.headers["x-forwarded-host"];
  if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim();
  return req.headers.host || "127.0.0.1:8080";
}

function publicProto(req) {
  const forwarded = req.headers["x-forwarded-proto"];
  if (typeof forwarded === "string" && /^(?:https?|wss?)$/iu.test(forwarded)) return forwarded.split(",")[0].trim();
  return "http";
}

function forwardedPrefix(pathname, config) {
  if (!config.publicBasePath) {
    const match = /^\/(apps\/app-[a-z0-9-]+)(?:\/|$)/u.exec(pathname);
    return match ? `/${match[1]}` : "";
  }
  const relative = pathname.startsWith(`${config.publicBasePath}/`)
    ? pathname.slice(config.publicBasePath.length)
    : pathname;
  const match = /^\/(apps\/app-[a-z0-9-]+)(?:\/|$)/u.exec(relative);
  return match ? `${config.publicBasePath}/${match[1]}` : config.publicBasePath;
}

function credential(req, queryName, headerNames) {
  for (const name of headerNames) {
    const value = req.headers[name];
    if (typeof value === "string" && value) return value;
  }
  const url = new URL(req.url || "/", "http://gateway.local");
  return url.searchParams.get(queryName) || "";
}

function cookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return "";
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(value.join("="));
    } catch {
      return value.join("=");
    }
  }
  return "";
}

export function proxyHeaders(req, config, options = {}) {
  const headers = { ...req.headers };
  const host = publicHost(req);
  headers.host = options.preserveHost ? req.headers.host || host : host;
  headers["x-forwarded-host"] = host;
  headers["x-forwarded-proto"] = publicProto(req);
  headers["x-forwarded-prefix"] = options.forwardPrefix ?? forwardedPrefix(new URL(req.url || "/", "http://gateway.local").pathname, config);
  headers["x-forwarded-for"] = [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ");
  headers["x-real-ip"] = req.socket.remoteAddress || "";
  headers["x-requested-with"] = "XMLHttpRequest";
  const token = credential(req, "tk", ["tk"]);
  const apiKey = credential(req, "apiKey", ["x-api-key"]);
  const language = credential(req, "locale", ["accept-language"]);
  headers.tk = token;
  headers["x-api-key"] = apiKey;
  headers["accept-language"] = language;
  headers.upgrade = req.headers.upgrade || "";
  headers.connection = req.headers.upgrade ? "upgrade" : "close";
  return headers;
}

function requestModule(upstream) {
  return upstream.startsWith("https:") ? httpsRequest : httpRequest;
}

function proxy(req, res, route, config) {
  const target = new URL(route.upstream);
  const headers = proxyHeaders(req, config, route);
  const options = {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === "https:" ? 443 : 80),
    method: req.method,
    path: `${route.path}${route.search}`,
    headers,
    timeout: 900_000,
  };
  const upstream = requestModule(route.upstream)(options, (response) => {
    res.writeHead(response.statusCode || 502, response.headers);
    response.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy(new Error("Upstream timeout")));
  upstream.on("error", (error) => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    if (!res.writableEnded) res.end(`Bad gateway: ${error.message}`);
  });
  // A client that disconnects mid-stream must not surface as an unhandled stream error and take
  // the whole gateway process down.
  req.on("error", () => upstream.destroy());
  res.on("error", () => upstream.destroy());
  req.pipe(upstream);
}

async function appRoute(req, res, route, config) {
  const relativePrefix = config.publicBasePath;
  const headers = {
    "x-app-credential": cookie(req, "ontomato_app_entry"),
    "x-app-request-uri": req.url || route.uri,
    "x-forwarded-prefix": relativePrefix,
  };
  const java = new URL(config.java);
  const result = await new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: java.hostname,
      port: java.port || 80,
      method: "GET",
      path: "/internal/app-entry",
      headers,
      timeout: 15_000,
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response));
    });
    request.on("timeout", () => request.destroy(new Error("App entry check timed out")));
    request.on("error", reject);
    request.end();
  });
  if (!result.statusCode || result.statusCode < 200 || result.statusCode >= 300) {
    res.writeHead(result.statusCode || 403);
    res.end();
    return;
  }
  const kind = result.headers["x-app-route-kind"];
  const targetPath = result.headers["x-app-proxy-path"];
  if (typeof targetPath !== "string") {
    res.writeHead(403);
    res.end();
    return;
  }
  const [pathname, search = ""] = targetPath.split(/\?(.*)/su);
  if (kind === "hosted") {
    res.setHeader("Cache-Control", "no-store");
    proxy(req, res, { path: pathname, search: search ? `?${search}` : "", upstream: config.workbench }, config);
    return;
  }
  if (kind === "connected" && typeof result.headers["x-app-upstream"] === "string") {
    res.setHeader("Cache-Control", "no-store");
    proxy(req, res, {
      path: pathname, search: search ? `?${search}` : "", upstream: withScheme(result.headers["x-app-upstream"]),
    }, config);
    return;
  }
  res.writeHead(403);
  res.end();
}

function siteVerify(req, res, config) {
  const pathname = new URL(req.url || "/", "http://gateway.local").pathname;
  if (!/^\/WW_verify_[A-Za-z0-9_-]+\.txt$/u.test(pathname)) return false;
  const directory = config.siteVerify || join(process.cwd(), "data", "local-dev", "site-verify");
  const file = join(directory, pathname.slice(1));
  if (!existsSync(file)) {
    res.writeHead(404);
    res.end();
    return true;
  }
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" });
  res.end(readFileSync(file));
  return true;
}

export function createDevGateway(config = gatewayConfig()) {
  const server = createHttpServer((req, res) => {
    void (async () => {
      if (siteVerify(req, res, config)) return;
      let route;
      try {
        route = routeRequest(req.url || "/", config);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (!route) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (route.kind === "blocked") {
        res.writeHead(404);
        res.end();
        return;
      }
      if (route.kind === "redirect") {
        res.writeHead(route.status, { location: route.location });
        res.end();
        return;
      }
      if (route.kind === "apps") {
        try {
          await appRoute(req, res, route, config);
        } catch {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        }
        return;
      }
      proxy(req, res, route, config);
    })();
  });
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.on("upgrade", (req, socket, head) => {
    const route = routeRequest(req.url || "/", config);
    if (!route || route.kind !== "proxy") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    const target = new URL(route.upstream);
    const headers = proxyHeaders(req, config, route);
    const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)({
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: `${route.path}${route.search}`,
      headers,
    });
    upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${response.statusCode || 101} ${response.statusMessage || "Switching Protocols"}`, ...Object.entries(response.headers).flatMap(([name, value]) => Array.isArray(value) ? value.map(item => `${name}: ${item}`) : value === undefined ? [] : [`${name}: ${value}`])];
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
      upstreamSocket.on("error", () => socket.destroy());
      socket.on("error", () => upstreamSocket.destroy());
    });
    upstream.on("response", (response) => {
      const lines = [`HTTP/1.1 ${response.statusCode || 502} ${response.statusMessage || ""}`, ...Object.entries(response.headers).flatMap(([name, value]) => Array.isArray(value) ? value.map(item => `${name}: ${item}`) : value === undefined ? [] : [`${name}: ${value}`])];
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      response.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    upstream.end();
  });
  return server;
}

export function startDevGateway(config = gatewayConfig()) {
  const server = createDevGateway(config);
  return new Promise((resolveStart, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolveStart({ server, url: `http://${config.host}:${config.port}` }));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startDevGateway().then(({ server, url }) => {
    process.stdout.write(`[dev-gateway] listening on ${url}\n`);
    const stop = () => server.close(() => process.exit(0));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }).catch((error) => {
    process.stderr.write(`[dev-gateway] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
