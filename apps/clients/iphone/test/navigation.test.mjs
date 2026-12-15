import assert from "node:assert/strict";
import test from "node:test";
import { navigation, PAIR, START, ORIGIN } from "../navigation.ts";

test("the session stays with Stringer and pairing uses one fixed browser URL", () => {
  for (const path of [START, ORIGIN, ORIGIN + "/bot/123", ORIGIN + "/api/auth/device/poll"]) {
    assert.equal(navigation(path), "internal");
  }
  assert.equal(navigation(PAIR), "blocked");
  assert.equal(navigation(PAIR + "?ignored=1", true), "pair");
  assert.equal(navigation(ORIGIN + "/logga-in?returnTo=%2F"), "signIn");
  assert.equal(navigation(ORIGIN + "/api/auth/google/start", true), "signIn");
});

test("only deliberate web clicks can leave the app", () => {
  for (const link of ["https://example.org", ORIGIN + ".invalid/iphone", "https://example.org:443/report"]) {
    assert.equal(navigation(link), "blocked");
    assert.equal(navigation(link, true), "external");
  }
  for (const value of ["tel:1234", "file:///example", "data:text/html,test", "https://example@invalid.test", "//example.org", "about:blank", "not a URL"]) {
    assert.equal(navigation(value, true), "blocked");
  }
});
