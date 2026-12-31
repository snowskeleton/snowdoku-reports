import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { PRIVACY_POLICY_URL } from "../src/constants";

it("sends /privacy to the policy on GitHub", async () => {
  const res = await exports.default.fetch("https://reports.test/privacy", { redirect: "manual" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(PRIVACY_POLICY_URL);
});
