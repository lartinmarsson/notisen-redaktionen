"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const config = fs.readFileSync(require.resolve("../builder.cjs"), "utf8");
function build(env) {
  const module = {};
  vm.runInNewContext(config, {
    process: { env: { ...env }, platform: "win32", arch: "x64" }, module,
    require: key => key === "node:path" ? path : "test/electron",
  });
  return module.exports;
}

const azure = {
  STRINGER_AZURE_ENDPOINT: "https://weu.codesigning.azure.net",
  STRINGER_AZURE_ACCOUNT: "testaccount", STRINGER_AZURE_PROFILE: "profile",
  STRINGER_WINDOWS_PUBLISHER: "Test", STRINGER_SIGNED: "1",
};

test("the public preview channel stays unsigned even when publisher metadata exists", () => {
  const preview = build({ ...azure, STRINGER_SIGNED: "0" });
  assert.equal(preview.publish, null);
  assert.equal(preview.win.azureSignOptions, undefined);
  assert.equal(preview.win.signtoolOptions, undefined);
  assert.equal(preview.extraMetadata.stringerSignedRelease, false);
});

test("a signed Windows build requires a publisher and a complete Microsoft profile or local signer", () => {
  const signed = build({ ...azure, AZURE_CLIENT_SECRET: "must-not-appear" });
  assert.equal(signed.win.azureSignOptions.publisherName, "Test");
  assert.equal(signed.win.azureSignOptions.certificateProfileName, "profile");
  assert.equal(signed.win.signtoolOptions, undefined);
  assert.equal(signed.forceCodeSigning, true);
  assert.equal(signed.win.verifyUpdateCodeSignature, true);
  assert.equal(signed.publish[0].url, "https://stringer.notisenmedia.se/desktop/releases/");
  assert.ok(!JSON.stringify(signed).includes("must-not-appear"));
  assert.throws(() => build({ STRINGER_SIGNED: "1" }), /publisher/);
  assert.throws(() => build({ ...azure, STRINGER_AZURE_ACCOUNT: "" }), /AZURE_ACCOUNT/);
  assert.throws(() => build({ ...azure, STRINGER_AZURE_ENDPOINT: "https://example.org" }), /AZURE_ENDPOINT/);
  const local = build({ STRINGER_SIGNED: "1", STRINGER_WINDOWS_PUBLISHER: "Test" });
  assert.equal(local.win.signtoolOptions.publisherName, "Test");
  assert.equal(local.win.azureSignOptions, undefined);
});
