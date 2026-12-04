import { describe, expect, it } from "vitest";

import {
  ALLOWED_PHASE_TRANSITIONS,
  canTransition,
  escapePointerToken,
  exitCodeForStatus,
  isRunStatus,
  isTerminalStatus,
  joinPointer,
  parsePointer,
  PHASE_TERMINAL_STATUSES,
  PRE_RUN_TERMINAL_STATUSES,
  REPORT_LIMITATIONS,
  REPORT_SCHEMA_ID,
  resolveLocalPointer,
  RUN_PHASES,
  RUN_STATUSES,
  STATUS_EXIT_CODES,
  statusForExitCode,
  TOOL_VERSION,
  unescapePointerToken,
  type CompareReport,
  type RunPhase,
  type RunStatus,
  type Witness,
} from "../../src/core/types.js";

// P039-T002 contract tests. These pin the frozen contract from
// PROJECT_BOOK.md §7 and IMPLEMENTATION_PLAN.md §7.2–§7.3: exactly six
// statuses, the lifecycle state machine, CLI exit codes, JSON Pointer
// conventions, and the report shape. Later tasks must import these
// definitions, not redefine them.

describe("RunStatus: exactly the six frozen statuses", () => {
  it("lists six statuses in book order", () => {
    expect(RUN_STATUSES).toEqual([
      "DIFFERENCE_FOUND",
      "NO_DIFFERENCE_FOUND",
      "UNSUPPORTED",
      "INVALID_SCHEMA",
      "RESOURCE_LIMIT",
      "INTERNAL_ERROR",
    ]);
  });

  it("accepts only those six via isRunStatus", () => {
    for (const status of RUN_STATUSES) {
      expect(isRunStatus(status)).toBe(true);
    }
    expect(isRunStatus("PENDING")).toBe(false);
    expect(isRunStatus("")).toBe(false);
    expect(isRunStatus(undefined)).toBe(false);
    expect(isRunStatus(1)).toBe(false);
  });

  it("every status is terminal", () => {
    for (const status of RUN_STATUSES) {
      expect(isTerminalStatus(status)).toBe(true);
    }
  });
});

describe("report identity", () => {
  it("freezes the report schema id and tool version", () => {
    expect(REPORT_SCHEMA_ID).toBe("schema-witness.report/v1");
    expect(TOOL_VERSION).toBe("1.0.0");
  });

  it("carries honest limitation strings, with no sameness-claim wording", () => {
    expect(REPORT_LIMITATIONS).toEqual([
      "A found witness proves a difference for this instance.",
      "No difference found in a finite corpus does not prove the two schemas accept the same instances.",
      "Related schema changes are clues, not a proof of cause.",
    ]);
    for (const line of REPORT_LIMITATIONS) {
      // Guard written without the literal token so a repo-wide scan for
      // sameness-claim wording stays clean.
      expect(line.toLowerCase()).not.toContain("equiva" + "len");
    }
  });

  it("accepts a book §8.2-shaped DIFFERENCE_FOUND report", () => {
    const witness: Witness = {
      direction: "RIGHT_ONLY",
      originalInstance: { id: 7 },
      minimizedInstance: { id: 7 },
      shrinkStatus: "MINIMIZED",
      shrinkEvaluations: 8,
      minimality: "1_MINIMAL_IN_SUPPORTED_OPERATORS",
      leftValid: false,
      rightValid: true,
      failingSideErrors: [
        {
          instancePath: "",
          schemaPath: "#/required",
          keyword: "required",
          message: "must have required property 'role'",
        },
      ],
    };
    const report: CompareReport = {
      schema: REPORT_SCHEMA_ID,
      toolVersion: TOOL_VERSION,
      status: "DIFFERENCE_FOUND",
      seed: 39001,
      requestedCases: 2000,
      evaluatedCases: 20,
      leftValidCount: 12,
      rightValidCount: 13,
      mismatchCount: 1,
      supportIssues: [],
      witnesses: [witness],
      limitations: [...REPORT_LIMITATIONS],
    };
    expect(report.schema).toBe("schema-witness.report/v1");
    expect(report.witnesses).toHaveLength(1);
    expect(report.witnesses[0]?.direction).toBe("RIGHT_ONLY");
    expect(report.witnesses[0]?.leftValid).toBe(false);
    expect(report.witnesses[0]?.rightValid).toBe(true);
  });
});

describe("CLI exit codes (plan §7.2 — frozen numbers)", () => {
  it("maps each status to its frozen exit code", () => {
    const expected: Record<RunStatus, number> = {
      NO_DIFFERENCE_FOUND: 0,
      DIFFERENCE_FOUND: 1,
      INVALID_SCHEMA: 2,
      UNSUPPORTED: 3,
      RESOURCE_LIMIT: 4,
      INTERNAL_ERROR: 5,
    };
    expect(STATUS_EXIT_CODES).toEqual(expected);
    for (const [status, code] of Object.entries(expected) as Array<
      [RunStatus, number]
    >) {
      expect(exitCodeForStatus(status)).toBe(code);
      expect(statusForExitCode(code)).toBe(status);
    }
  });

  it("returns undefined for unknown exit codes", () => {
    expect(statusForExitCode(6)).toBeUndefined();
    expect(statusForExitCode(-1)).toBeUndefined();
  });
});

describe("run lifecycle state machine", () => {
  it("covers all seven phases exactly once", () => {
    expect(RUN_PHASES).toEqual([
      "IDLE",
      "SUPPORT_CHECK",
      "COMPILING",
      "GENERATING_PROBES",
      "RUNNING_DIFFERENTIAL",
      "SHRINKING",
      "DONE",
    ]);
    expect(Object.keys(ALLOWED_PHASE_TRANSITIONS).sort()).toEqual(
      [...RUN_PHASES].sort(),
    );
  });

  it("allows the happy path in order", () => {
    const happy: RunPhase[] = [
      "IDLE",
      "SUPPORT_CHECK",
      "COMPILING",
      "GENERATING_PROBES",
      "RUNNING_DIFFERENTIAL",
      "SHRINKING",
      "DONE",
    ];
    for (let i = 0; i < happy.length - 1; i += 1) {
      expect(canTransition(happy[i]!, happy[i + 1]!)).toBe(true);
    }
  });

  it("allows a short-circuit to DONE from every started phase", () => {
    for (const phase of RUN_PHASES) {
      if (phase === "IDLE" || phase === "DONE") continue;
      expect(canTransition(phase, "DONE")).toBe(true);
    }
    // IDLE has no outcome: a run that never started reports nothing.
    expect(canTransition("IDLE", "DONE")).toBe(false);
  });

  it("makes DONE terminal: no outgoing transitions", () => {
    expect(ALLOWED_PHASE_TRANSITIONS.DONE).toEqual([]);
    for (const phase of RUN_PHASES) {
      expect(canTransition("DONE", phase)).toBe(false);
    }
  });

  it("forbids backwards and skipping transitions", () => {
    expect(canTransition("COMPILING", "SUPPORT_CHECK")).toBe(false);
    expect(canTransition("IDLE", "COMPILING")).toBe(false);
    expect(canTransition("IDLE", "DONE")).toBe(false);
    expect(canTransition("SUPPORT_CHECK", "RUNNING_DIFFERENTIAL")).toBe(false);
    expect(canTransition("RUNNING_DIFFERENTIAL", "COMPILING")).toBe(false);
    expect(canTransition("SHRINKING", "RUNNING_DIFFERENTIAL")).toBe(false);
    expect(canTransition("IDLE", "IDLE")).toBe(false);
  });

  it("only allows DIFFERENCE_FOUND or INTERNAL_ERROR out of SHRINKING", () => {
    expect(PHASE_TERMINAL_STATUSES.SHRINKING).toEqual([
      "DIFFERENCE_FOUND",
      "INTERNAL_ERROR",
    ]);
    expect(PHASE_TERMINAL_STATUSES.IDLE).toEqual([]);
    expect(PHASE_TERMINAL_STATUSES.DONE).toEqual([]);
  });

  it("never emits a probe-based status before running", () => {
    expect(PRE_RUN_TERMINAL_STATUSES).toEqual([
      "UNSUPPORTED",
      "INVALID_SCHEMA",
      "RESOURCE_LIMIT",
      "INTERNAL_ERROR",
    ]);
    expect(PRE_RUN_TERMINAL_STATUSES).not.toContain("DIFFERENCE_FOUND");
    expect(PRE_RUN_TERMINAL_STATUSES).not.toContain("NO_DIFFERENCE_FOUND");
    // SUPPORT_CHECK may only cut the run short as UNSUPPORTED/RESOURCE_LIMIT.
    expect(PHASE_TERMINAL_STATUSES.SUPPORT_CHECK).not.toContain(
      "NO_DIFFERENCE_FOUND",
    );
    expect(PHASE_TERMINAL_STATUSES.SUPPORT_CHECK).not.toContain(
      "DIFFERENCE_FOUND",
    );
    expect(PHASE_TERMINAL_STATUSES.SUPPORT_CHECK).not.toContain(
      "INVALID_SCHEMA",
    );
  });

  it("lets every non-terminal phase fail with INTERNAL_ERROR", () => {
    for (const phase of RUN_PHASES) {
      if (phase === "IDLE" || phase === "DONE") continue;
      expect(PHASE_TERMINAL_STATUSES[phase]).toContain("INTERNAL_ERROR");
    }
  });
});

describe("JSON Pointer conventions (RFC 6901)", () => {
  it("escapes ~ before /", () => {
    expect(escapePointerToken("a/b")).toBe("a~1b");
    expect(escapePointerToken("a~b")).toBe("a~0b");
    expect(escapePointerToken("~/")).toBe("~0~1");
    expect(escapePointerToken("plain")).toBe("plain");
    expect(escapePointerToken("")).toBe("");
  });

  it("unescapes in the reverse order", () => {
    expect(unescapePointerToken("a~1b")).toBe("a/b");
    expect(unescapePointerToken("a~0b")).toBe("a~b");
    expect(unescapePointerToken("~0~1")).toBe("~/");
    // "~01" is "~" + "1", not "/": ~0 decodes after ~1 is gone.
    expect(unescapePointerToken("~01")).toBe("~1");
  });

  it("round-trips tokens through escape/unescape", () => {
    for (const token of ["", "a", "a/b", "a~b", "~/", "~0", "~1", "x y"]) {
      expect(unescapePointerToken(escapePointerToken(token))).toBe(token);
    }
  });

  it("joins pointers from the root", () => {
    expect(joinPointer("", "properties")).toBe("/properties");
    expect(joinPointer("/properties", "a/b")).toBe("/properties/a~1b");
    expect(joinPointer("", "patternProperties")).toBe("/patternProperties");
  });

  it("parses pointers and rejects malformed ones", () => {
    expect(parsePointer("")).toEqual([]);
    expect(parsePointer("/properties/id")).toEqual(["properties", "id"]);
    expect(parsePointer("/a~1b/~0c")).toEqual(["a/b", "~c"]);
    expect(parsePointer("properties")).toBeNull();
    expect(parsePointer("#/properties")).toBeNull();
    expect(parsePointer(" ")).toBeNull();
  });

  it("resolves local pointers and refuses remote ones", () => {
    const doc = {
      type: "object",
      properties: { id: { type: "integer" } },
      $defs: { positive: { minimum: 1 } },
    };
    expect(resolveLocalPointer(doc, "#")).toEqual(doc);
    expect(resolveLocalPointer(doc, "#/properties/id")).toEqual({
      type: "integer",
    });
    expect(resolveLocalPointer(doc, "#/$defs/positive/minimum")).toBe(1);
    expect(resolveLocalPointer(doc, "")).toEqual(doc);
    expect(resolveLocalPointer(doc, "/properties/id/type")).toBe("integer");
    expect(resolveLocalPointer(doc, "#/properties/missing")).toBeUndefined();
    expect(resolveLocalPointer(doc, "#/properties/id/0")).toBeUndefined();
    expect(resolveLocalPointer(doc, "https://example.com/schema.json")).toBeUndefined();
    expect(resolveLocalPointer(doc, "#foo")).toBeUndefined();
    expect(resolveLocalPointer(doc, "other.json#/properties")).toBeUndefined();
  });
});
