import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { markdownToHtml } from "../src/privacy";

describe("privacy page", () => {
  it("serves the app's policy as HTML", async () => {
    const res = await exports.default.fetch("https://reports.test/privacy");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("<h1>Privacy Policy</h1>");
    expect(html).toContain("<h2>Solve reports</h2>");
  });

  it("renders headings, lists, bold and links, and escapes the rest", () => {
    const html = markdownToHtml("# T\n\nA **b** <i>\n\n- one\n- [two](https://x.y/z)\n");
    expect(html).toBe(
      '<h1>T</h1>\n<p>A <strong>b</strong> &lt;i&gt;</p>\n<ul><li>one</li><li><a href="https://x.y/z">two</a></li></ul>',
    );
  });
});
