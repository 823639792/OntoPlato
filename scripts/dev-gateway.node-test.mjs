import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createDevGateway, gatewayConfig, proxyHeaders, routeRequest } from "./dev-gateway.mjs";

function config(overrides = {}) {
  return {
    ...gatewayConfig({
      PUBLIC_BASE_PATH: "",
      LEGACY_API_PREFIX: "data-agent",
      WEB_MOUNT: "",
      WORKBENCH_UPSTREAM: "http://127.0.0.1:3000",
      WEB_UPSTREAM: "http://127.0.0.1:5173",
      JAVA_UPSTREAM: "http://127.0.0.1:18087",
    }),
    ...overrides,
  };
}

test("routes Java, Workbench, Vite and app paths in production order", () => {
  const settings = config();
  assert.deepEqual(routeRequest("/api/data-query", settings), {
    kind: "proxy", upstream: "http://127.0.0.1:18087", path: "/", search: "",
  });
  assert.deepEqual(routeRequest("/api/data-query/ontology/list?x=1", settings), {
    kind: "proxy", upstream: "http://127.0.0.1:18087", path: "/ontology/list", search: "?x=1",
  });
  assert.deepEqual(routeRequest("/api/auth/doLogin?tk=a", settings), {
    kind: "proxy", upstream: "http://127.0.0.1:18087", path: "/sso/doLogin", search: "?tk=a",
  });
  assert.deepEqual(routeRequest("/data-agent/health", settings), {
    kind: "proxy", upstream: "http://127.0.0.1:18087", path: "/health", search: "",
  });
  assert.equal(routeRequest("/api/health", settings).upstream, "http://127.0.0.1:3000");
  assert.equal(routeRequest("/mcp/tools", settings).upstream, "http://127.0.0.1:3000");
  assert.equal(routeRequest("/apps-sdk/runtime.js", settings).upstream, "http://127.0.0.1:3000");
  assert.deepEqual(routeRequest("/", settings), {
    kind: "proxy", upstream: "http://127.0.0.1:5173", path: "/", search: "",
  });
});

test("keeps redirects, internal blocking and app auth entry semantics", () => {
  const settings = config();
  assert.deepEqual(routeRequest("/login.html?next=%2F", settings), {
    kind: "redirect", status: 302, location: "/#/login?next=%2F",
  });
  assert.equal(routeRequest("/ontology-manager", settings).location, "/?__manager=1");
  assert.equal(routeRequest("/observe/runs?x=1", settings).location, "/#/ops/runs?x=1");
  assert.equal(routeRequest("/internal/status", settings).kind, "blocked");
  assert.equal(routeRequest("/API/DATA-QUERY/INTERNAL/x", settings).kind, "blocked");
  assert.equal(routeRequest("/data-agent/internal/x", settings).kind, "blocked");
  assert.equal(routeRequest("/apps", settings).kind, "blocked");
  assert.equal(routeRequest("/apps/app-demo/page", settings).kind, "apps");
});

test("supports a public base path without leaking it upstream", () => {
  const settings = config({ publicBasePath: "/ontoplato" });
  assert.deepEqual(routeRequest("/ontoplato/ontology-manager", settings), {
    kind: "redirect", status: 302, location: "/ontoplato/?__manager=1",
  });
  assert.deepEqual(routeRequest("/ontoplato/api/data-query/x", settings), {
    kind: "proxy", upstream: "http://127.0.0.1:18087", path: "/x", search: "",
  });
  assert.equal(routeRequest("/ontoplato/", settings).upstream, "http://127.0.0.1:5173");
  assert.equal(routeRequest("/elsewhere", settings), null);
});

test("builds gateway headers from headers and query fallbacks", () => {
  const request = {
    url: "/apps/app-demo/page?tk=query-token&apiKey=query-key&locale=zh-CN",
    headers: { host: "127.0.0.1:8080", "accept-language": "" },
    socket: { remoteAddress: "127.0.0.1" },
  };
  const headers = proxyHeaders(request, config());
  assert.equal(headers.tk, "query-token");
  assert.equal(headers["x-api-key"], "query-key");
  assert.equal(headers["accept-language"], "zh-CN");
  assert.equal(headers["x-requested-with"], "XMLHttpRequest");
  assert.equal(headers["x-forwarded-prefix"], "/apps/app-demo");
  assert.equal(headers["x-forwarded-for"], "127.0.0.1");
});

test("proxies streams and blocks internal routes through HTTP", async (t) => {
  const upstream = createHttpServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`${req.url}|${req.headers["x-requested-with"]}`);
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => upstream.close());
  const port = upstream.address().port;
  const gateway = createDevGateway(config({
    workbench: `http://127.0.0.1:${port}`,
    web: `http://127.0.0.1:${port}`,
    java: `http://127.0.0.1:${port}`,
  }));
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => gateway.close());
  const origin = `http://127.0.0.1:${gateway.address().port}`;
  const response = await fetch(`${origin}/api/health?x=1`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "/api/health?x=1|XMLHttpRequest");
  const blocked = await fetch(`${origin}/internal/health`);
  assert.equal(blocked.status, 404);
});

test("forwards /apps requests using the Java app-entry decision", async (t) => {
  const workbench = createHttpServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`workbench:${req.url}`);
  });
  const java = createHttpServer((req, res) => {
    assert.equal(req.url, "/internal/app-entry");
    assert.equal(req.headers["x-app-credential"], "entry-cookie");
    res.writeHead(204, {
      "x-app-route-kind": "hosted",
      "x-app-proxy-path": "/internal/hosted/app-demo/index.html",
    });
    res.end();
  });
  workbench.listen(0, "127.0.0.1");
  java.listen(0, "127.0.0.1");
  await Promise.all([once(workbench, "listening"), once(java, "listening")]);
  t.after(() => { workbench.close(); java.close(); });
  const gateway = createDevGateway(config({
    workbench: `http://127.0.0.1:${workbench.address().port}`,
    java: `http://127.0.0.1:${java.address().port}`,
  }));
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => gateway.close());
  const response = await fetch(`http://127.0.0.1:${gateway.address().port}/apps/app-demo/`, {
    headers: { cookie: "ontomato_app_entry=entry-cookie" },
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "workbench:/internal/hosted/app-demo/index.html");
});
