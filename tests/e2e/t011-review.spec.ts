/**
 * P039-T011 — INDEPENDENT E2E verification (reviewer-written, fresh session).
 *
 * Dual-runner note (same pattern as tests/e2e/app.spec.ts): under Vitest
 * this file registers one trivial shim test; the real Playwright suite
 * runs only under the Playwright runner (see ./runner-guard.ts).
 *
 * Coverage:
 *  1. Privacy: zero network egress — every request the page makes during
 *     load and during a full run stays on the local dev server.
 *  2. FIX-T011-02 (fixed behaviour): a schema that parses as JSON `null`
 *     is invalid input — Run is disabled with a visible reason ("Schema
 *     node must be an object or a boolean."), on either side. This test
 *     previously asserted the OBSERVED buggy behaviour (Run enabled,
 *     click a silent no-op); it was reversed when the fix landed.
 *  3. UI honesty spot-check: the Copy-CLI-command affordance shows a
 *     `dist/cli/index.js` command even though `npm run build` alone does
 *     not emit that file (see review report §5a).
 */
import { test, expect } from "@playwright/test";
import { e2eOnly } from "./runner-guard.js";

if (await e2eOnly()) {
  test.describe("T011 independent E2E", () => {
    test("zero network egress during load and a full run", async ({
      page,
    }) => {
      const external: string[] = [];
      page.on("request", (request) => {
        const url = request.url();
        let host = "";
        try {
          host = new URL(url).hostname;
        } catch {
          return; // data:/blob: URLs have no host; they are local.
        }
        if (host !== "127.0.0.1" && host !== "localhost" && host !== "") {
          external.push(url);
        }
      });
      await page.goto("/");
      await expect(page.getByTestId("local-only-badge")).toBeVisible();
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
      expect(external).toEqual([]);
    });

    test("JSON null schema disables Run with a reason (FIX-T011-02)", async ({
      page,
    }) => {
      await page.goto("/");
      // `null` parses as JSON, so no parse error is shown — but null is
      // not a schema (a schema must be an object or a boolean), so Run
      // must be disabled with a visible reason instead of staying
      // enabled and silently doing nothing on click.
      await page.getByTestId("left-schema-textarea").fill("null");
      await expect(page.getByTestId("left-schema-parse-error")).toHaveCount(
        0,
      );
      await expect(page.getByTestId("run-button")).toBeDisabled();
      await expect(page.getByTestId("run-disabled-reason")).toContainText(
        "must be an object or a boolean",
      );

      // Same hole on the right side: restore a valid left schema, then
      // put `null` on the right — Run must disable with a RIGHT reason.
      await page
        .getByTestId("left-schema-textarea")
        .fill('{\n  "type": "string"\n}');
      await page.getByTestId("right-schema-textarea").fill("null");
      await expect(page.getByTestId("run-button")).toBeDisabled();
      await expect(page.getByTestId("run-disabled-reason")).toContainText(
        "RIGHT",
      );
      await expect(page.getByTestId("run-disabled-reason")).toContainText(
        "must be an object or a boolean",
      );

      // Restoring a valid schema on both sides re-enables Run (the fix
      // must not stick once the input is valid again).
      await page
        .getByTestId("right-schema-textarea")
        .fill('{\n  "type": "integer"\n}');
      await expect(page.getByTestId("run-button")).toBeEnabled();
    });

    test("the UI's copy-CLI-command shows dist/cli/index.js (build gap, see review §5a)", async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.getByTestId("cli-command")).toContainText(
        "node dist/cli/index.js compare",
      );
    });
  });
}
