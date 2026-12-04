import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeFeed, platformRoute } from "@aihot/backend/sources/probe-gateway";
import { classifyFault } from "@aihot/backend/sources/self-healing-agent";

test("recognizes Atom and resolves the alternate link regardless of element order", () => {
  const feed = nativeFeed('<feed><entry><link rel="self" href="/xml"/><link href="/p"/><title>News</title></entry></feed>', "https://example.org/feed");
  assert.deepEqual(feed?.samples, [{ title: "News", url: "https://example.org/p" }]);
  assert.equal(nativeFeed("<?xml version='1.0'?><error/>", "https://example.org"), null);
  const route = platformRoute("https://github.com/owner/project");
  assert.ok(route && "feedUrl" in route);
  assert.equal(route.feedUrl, "https://github.com/owner/project/releases.atom");
  assert.equal(platformRoute("公众号:测试")?.status, "needs_binding");
  assert.equal(platformRoute("https://example.org/github.com/owner/project"), null);
  assert.equal(platformRoute("https://www.douyin.com/u")?.status, "needs_provider");
  assert.equal(classifyFault("no items matched (html)"), "dom_changed");
  assert.equal(classifyFault("HTTP 503"), "other");
  assert.equal(classifyFault("HTTP 429"), "access_limited");
  assert.equal(classifyFault("HTTP 401"), "auth_expired");
});
