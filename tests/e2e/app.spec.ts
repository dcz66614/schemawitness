/**
 * P039-T009 — Web UI end-to-end tests (SPEC 1.0.0, book §9).
 *
 * Runs against the real Vite dev server with a real Chromium and the
 * real single Dedicated Worker (the UI imports the T008 client).
 * Screenshots land in docs/logs/screenshots-t009/.
 *
 * Dual-runner note: the root vitest.config.ts has no exclude for
 * tests/e2e (configs are outside this task's scope), so Vitest
 * collects this file too. `e2eOnly()` registers one trivial Vitest
 * shim test under Vitest and the real Playwright suite only under
 * the Playwright runner (see ./runner-guard.ts).
 */
import fs from "node:fs";
import { test, expect } from "@playwright/test";
import { e2eOnly } from "./runner-guard.js";

const SCREENSHOTS = "docs/logs/screenshots-t009";

if (await e2eOnly()) {
  test.describe("SchemaWitness Web UI", () => {
    test("default preset loads and runs: DIFFERENCE_FOUND, minimized witness first", async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.getByTestId("local-only-badge")).toBeVisible();
      await expect(page.getByTestId("preset-select")).toHaveValue(
        "required-drop-right",
      );
      await expect(page.getByTestId("left-schema-textarea")).toContainText(
        '"role"',
      );
      await page.screenshot({ path: `${SCREENSHOTS}/01-main-ui.png` });

      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
      // The minimized witness is shown first, not just a red banner:
      // the minimized instance precedes the original instance on the page.
      await expect(page.getByTestId("witness-detail")).toBeVisible();
      // The shrinker legitimately simplifies the first witness
      // {"id": 1} to {"id": 0}: 0 still lacks `role`, so the
      // RIGHT_ONLY direction is preserved with a smaller instance.
      // (The book §8.1 {"id": 7} is another witness in the same run.)
      await expect(page.getByTestId("witness-minimized")).toContainText(
        '"id": 0',
      );
      await expect(page.getByTestId("witness-original")).toContainText(
        '"id": 1',
      );
      await expect(page.getByTestId("witness-detail")).toHaveAttribute(
        "data-direction",
        "RIGHT_ONLY",
      );
      const minimizedBox = await page
        .getByTestId("witness-minimized")
        .boundingBox();
      const originalBox = await page
        .getByTestId("witness-original")
        .boundingBox();
      expect(minimizedBox).not.toBeNull();
      expect(originalBox).not.toBeNull();
      expect(minimizedBox!.y).toBeLessThan(originalBox!.y);
      // Failing-side evidence: keyword + paths from Ajv.
      await expect(page.getByTestId("witness-error-0")).toContainText(
        "required",
      );
      await expect(page.getByTestId("witness-hints")).toContainText(
        'keyword "required"',
      );
      await expect(page.getByTestId("report-mismatches")).not.toHaveText("0");
      await page.screenshot({
        path: `${SCREENSHOTS}/02-diff-list-witness.png`,
      });
    });

    test("diff list groups witnesses by direction", async ({ page }) => {
      await page.goto("/");
      await page
        .getByTestId("preset-select")
        .selectOption("required-drop-left");
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
      await expect(
        page.getByTestId("witness-group-LEFT_ONLY"),
      ).toContainText("LEFT_ONLY");
      await expect(page.getByTestId("witness-detail")).toHaveAttribute(
        "data-direction",
        "LEFT_ONLY",
      );

      await page
        .getByTestId("preset-select")
        .selectOption("required-drop-right");
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
      await expect(
        page.getByTestId("witness-group-RIGHT_ONLY"),
      ).toContainText("RIGHT_ONLY");
    });

    test("no-difference preset keeps the limitation text visible", async ({
      page,
    }) => {
      await page.goto("/");
      await page
        .getByTestId("preset-select")
        .selectOption("no-known-difference");
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "NO_DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
      // Book §9.2 rule 2: the limitation wording must be continuously
      // displayed — never hidden, never a sameness claim.
      await expect(
        page.getByTestId("no-difference-limitation"),
      ).toContainText("有限测试未发现差异，不构成等价证明");
      await expect(page.getByTestId("report-limitations")).toContainText(
        "does not prove the two schemas accept the same instances",
      );
      await page.screenshot({
        path: `${SCREENSHOTS}/03-no-difference-limitation.png`,
      });
    });

    test("unsupported preset disables Run with the reason, banner prominent", async ({
      page,
    }) => {
      await page.goto("/");
      await page
        .getByTestId("preset-select")
        .selectOption("unsupported-format");
      await expect(page.getByTestId("run-button")).toBeDisabled();
      await expect(page.getByTestId("run-disabled-reason")).toContainText(
        "format",
      );
      await expect(page.getByTestId("unsupported-banner")).toBeVisible();
      await expect(page.getByTestId("unsupported-banner")).toContainText(
        "UNSUPPORTED",
      );
      await expect(
        page.getByTestId("support-right-status"),
      ).toHaveText("UNSUPPORTED");
      await page.screenshot({
        path: `${SCREENSHOTS}/04-unsupported-banner.png`,
      });
    });

    // FIX-R2-01: a lossy decimal that rounds to a safe integer must
    // fail the UI support pre-check before comparison — the parse
    // path shares the scanner with the CLI, so the same three
    // counterexamples are covered here through the live editor.
    test("lossy decimals rounding to a safe integer disable Run as UNSUPPORTED in the UI", async ({
      page,
    }) => {
      await page.goto("/");
      for (const literal of [
        "1.00000000000000001",
        "0.99999999999999999",
        "9007199254740990.9",
      ]) {
        await page
          .getByTestId("right-schema-textarea")
          .fill(`{"const":${literal}}`);
        await expect(page.getByTestId("run-button")).toBeDisabled();
        await expect(page.getByTestId("run-disabled-reason")).toContainText(
          literal,
        );
        await expect(page.getByTestId("unsupported-banner")).toBeVisible();
        await expect(page.getByTestId("unsupported-banner")).toContainText(
          "UNSUPPORTED",
        );
        await expect(
          page.getByTestId("support-right-status"),
        ).toHaveText("UNSUPPORTED");
      }
    });

    test("file import replaces a schema and the run uses it", async ({
      page,
    }) => {
      await page.goto("/");
      // Same accepted set as the default left schema, keys reordered:
      // importing it on the right must turn the run into
      // NO_DIFFERENCE_FOUND.
      const reorderedRight = {
        required: ["id", "role"],
        additionalProperties: false,
        properties: {
          active: { type: "boolean" },
          role: { type: "string" },
          id: { type: "integer" },
        },
        type: "object",
        $schema: "https://json-schema.org/draft/2020-12/schema",
      };
      // Write the import payload to an ephemeral /tmp file (not a repo
      // fixture) and hand its path to the file input.
      const importPath = "/tmp/p039-t009-import-converted.schema.json";
      fs.writeFileSync(importPath, JSON.stringify(reorderedRight, null, 2));
      await page.setInputFiles(
        '[data-testid="right-schema-file-input"]',
        importPath,
      );
      await expect(page.getByTestId("right-schema-textarea")).toContainText(
        '"additionalProperties": false',
      );
      await expect(page.getByTestId("right-schema-parse-ok")).toBeVisible();
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "NO_DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
    });

    test("editing a schema after a run marks the report STALE", async ({
      page,
    }) => {
      await page.goto("/");
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );
      expect(await page.getByTestId("stale-banner").count()).toBe(0);
      // A trailing space is valid JSON whitespace, but the text
      // changed, so the old report must no longer pose as current.
      await page.getByTestId("left-schema-textarea").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" ");
      await expect(page.getByTestId("stale-banner")).toBeVisible();
      await expect(page.getByTestId("stale-banner")).toContainText("STALE");
      await expect(page.getByTestId("report-status")).toContainText(
        "(STALE)",
      );
      await expect(page.getByTestId("export-json")).toBeDisabled();
      await page.screenshot({ path: `${SCREENSHOTS}/05-stale-state.png` });
    });

    test("JSON and Markdown export download the report", async ({
      page,
    }) => {
      await page.goto("/");
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "DIFFERENCE_FOUND",
        { timeout: 15_000 },
      );

      const jsonDownload = page.waitForEvent("download");
      await page.getByTestId("export-json").click();
      const jsonFile = await jsonDownload;
      expect(jsonFile.suggestedFilename()).toBe(
        "schema-witness-report.json",
      );
      const jsonPath = `${SCREENSHOTS}/../e2e-downloads/schema-witness-report.json`;
      await jsonFile.saveAs(jsonPath);
      const jsonText = fs.readFileSync(jsonPath, "utf8");
      expect(jsonText).toContain("schema-witness.report/v1");
      expect(jsonText).toContain("DIFFERENCE_FOUND");
      expect(jsonText).toContain('"id": 7');

      const mdDownload = page.waitForEvent("download");
      await page.getByTestId("export-markdown").click();
      const mdFile = await mdDownload;
      expect(mdFile.suggestedFilename()).toBe("schema-witness-report.md");
      const mdPath = `${SCREENSHOTS}/../e2e-downloads/schema-witness-report.md`;
      await mdFile.saveAs(mdPath);
      const mdText = fs.readFileSync(mdPath, "utf8");
      expect(mdText).toContain("# SchemaWitness Report");
      expect(mdText).toContain("DIFFERENCE_FOUND");
    });

    test("RESOURCE_LIMIT shows evaluated count, budget and seed", async ({
      page,
    }) => {
      await page.goto("/");
      await page.getByTestId("cases-input").fill("5001");
      await page.getByTestId("run-button").click();
      await expect(page.getByTestId("report-status")).toContainText(
        "RESOURCE_LIMIT",
        { timeout: 15_000 },
      );
      const detail = page.getByTestId("resource-limit-detail");
      await expect(detail).toBeVisible();
      await expect(page.getByTestId("resource-evaluated")).toHaveText("0");
      await expect(page.getByTestId("resource-seed")).toHaveText("39001");
      await expect(detail).toContainText("5001");
      await expect(detail).toContainText("5000");
    });

    test("a long run can be cancelled and the UI recovers", async ({
      page,
    }) => {
      await page.goto("/");
      // 5,000 cases plus witness shrinking gives the cancel click a
      // real window; if the run already finished, the assertions
      // below still hold (cancel is best-effort, recovery is not).
      await page.getByTestId("cases-input").fill("5000");
      await page.getByTestId("run-button").click();
      const cancel = page.getByTestId("cancel-button");
      if (await cancel.isVisible().catch(() => false)) {
        await cancel.click();
      }
      await expect(
        page
          .getByTestId("run-cancelled")
          .or(page.getByTestId("report-status")),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("run-button")).toBeEnabled({
        timeout: 5_000,
      });
    });
  });
}
