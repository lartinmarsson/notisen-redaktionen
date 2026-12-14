import { describe, expect, it } from "vitest";
import { addProviderParams } from "../src/connectors/oauth.js";

describe("provider quirks on the sign-in URL", () => {
  it("Google gets access_type=offline and prompt=consent, so a refresh token comes back, and asks which account", () => {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth?client_id=x&prompt=login");
    addProviderParams(url, "https://accounts.google.com/");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.getAll("prompt")).toEqual(["select_account consent"]);
    expect(url.searchParams.get("client_id")).toBe("x");
  });

  it("other providers are left alone", () => {
    const url = new URL("https://auth.exempel.se/authorize?client_id=x");
    addProviderParams(url, "https://auth.exempel.se");
    expect(url.search).toBe("?client_id=x");
  });
});
