const path = require("node:path");

// Production releases require an explicit signing identity. Ordinary local builds
// cannot download an installer, even if a release later appears on the feed.
const release = process.env.STRINGER_SIGNED === "1";
function windowsSigner() {
  if (!release || process.platform !== "win32") return {};
  const publisherName = process.env.STRINGER_WINDOWS_PUBLISHER?.trim();
  if (!publisherName) throw new Error("Set STRINGER_WINDOWS_PUBLISHER to the signing certificate's publisher");
  const endpoint = process.env.STRINGER_AZURE_ENDPOINT?.trim();
  const codeSigningAccountName = process.env.STRINGER_AZURE_ACCOUNT?.trim();
  const certificateProfileName = process.env.STRINGER_AZURE_PROFILE?.trim();
  if (!endpoint && !codeSigningAccountName && !certificateProfileName) return { signtoolOptions: { publisherName } };
  if (!/^https:\/\/[a-z0-9]+\.codesigning\.azure\.net\/?$/.test(endpoint ?? "") ||
      !codeSigningAccountName || !certificateProfileName) {
    throw new Error("Set the regional STRINGER_AZURE_ENDPOINT, STRINGER_AZURE_ACCOUNT and STRINGER_AZURE_PROFILE together");
  }
  // Only public identifiers. Authentication stays with the protected build runner.
  return { azureSignOptions: { publisherName, endpoint, codeSigningAccountName, certificateProfileName } };
}
if (!release) process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
module.exports = {
  appId: "se.notisenmedia.stringer",
  productName: "Stringer",
  directories: { output: "dist", buildResources: "assets" },
  artifactName: "Stringer-${version}-${os}-${arch}.${ext}",
  files: ["src/**/*", "assets/*.png", "package.json"],
  extraMetadata: { stringerSignedRelease: release },
  forceCodeSigning: release,
  asar: true,
  electronLanguages: ["sv", "en-US", "en-GB"],
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  ...(process.platform === "win32" && process.arch === "x64"
    ? { electronDist: path.dirname(require("electron")) } : {}),
  win: {
    target: ["nsis", "zip"],
    icon: "assets/icon.ico",
    verifyUpdateCodeSignature: true,
    ...windowsSigner(),
  },
  nsis: {
    oneClick: true, perMachine: false, allowElevation: false,
    createDesktopShortcut: true, createStartMenuShortcut: true, runAfterFinish: false,
  },
  mac: {
    target: ["dmg", "zip"],
    icon: "assets/icon.icns",
    category: "public.app-category.productivity",
    // Both architectures need a new signature after replacing the Electron ASAR
    // and setting fuses. An ad hoc seal has no trusted publisher or update feed.
    ...(release ? {} : { identity: "-" }),
    entitlements: release ? "mac/release.plist" : "mac/adhoc.plist",
    entitlementsInherit: release ? "mac/release.plist" : "mac/adhoc.plist",
    strictVerify: true,
    hardenedRuntime: true,
    notarize: release,
    extendInfo: {
      NSMicrophoneUsageDescription: "Stringer använder mikrofonen när du väljer att tala in ett uppdrag.",
    },
  },
  publish: release ? [{ provider: "generic", url: "https://stringer.notisenmedia.se/desktop/releases/" }] : null,
};
