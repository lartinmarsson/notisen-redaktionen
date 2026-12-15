"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SITE } = require("../src/policy.cjs");
const { saveChat, takeChat } = require("../src/resume.cjs");

const id = "918735cd-de63-4383-91d2-40641a14c44a";
function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stringer-resume-"));
  t.after(() => fs.rmdirSync(dir));
  return dir;
}

test("the updated app reopens a bot or group only once and keeps no query, fragment or message", t => {
  const dir = profile(t);
  for (const route of ["/bot/" + id, "/grupp/" + id]) {
    saveChat(dir, SITE + route + "?text=private#secret");
    const record = JSON.parse(fs.readFileSync(path.join(dir, "resume-update.json"), "utf8"));
    assert.deepEqual(record, { route, at: record.at });
    assert.equal(takeChat(dir), route);
    assert.equal(takeChat(dir), "/");
  }
});

test("external, malformed, old and non-chat routes cannot be resumed", t => {
  const dir = profile(t);
  for (const url of ["https://example.org/bot/" + id, SITE + "/api/foo", SITE + "/bot/free-text"]) {
    saveChat(dir, url);
    assert.equal(takeChat(dir), "/");
  }
  for (const data of ["broken", JSON.stringify({ route: "//example.org", at: Date.now() }),
    JSON.stringify({ route: "/bot/" + id, at: Date.now() - 600000 })]) {
    fs.writeFileSync(path.join(dir, "resume-update.json"), data);
    assert.equal(takeChat(dir), "/");
  }
});
