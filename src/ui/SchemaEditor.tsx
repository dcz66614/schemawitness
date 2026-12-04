/**
 * P039 SchemaWitness — one schema editing pane (SPEC 1.0.0, T009).
 *
 * Deliberately a light textarea + JSON formatting (book §10.1: no
 * large IDE editor). It never persists anything (book §13.1). File
 * import reads the file the user picks, in memory only.
 */
import { useRef } from "react";
import { scanJsonNumberLiterals } from "../core/json-numbers.js";

export type SchemaEditorProps = {
  /** "LEFT" / "RIGHT" side label shown in the pane header. */
  side: "LEFT" | "RIGHT";
  title: string;
  value: string;
  onChange: (value: string) => void;
  /** JSON.parse error for the current text, or null when it parses. */
  parseError: string | null;
  /** Stable test id prefix, e.g. "left-schema" / "right-schema". */
  testId: string;
};

export function SchemaEditor({
  side,
  title,
  value,
  onChange,
  parseError,
  testId,
}: SchemaEditorProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  /**
   * Pretty-print the editor text. Display-only formatting: it never
   * feeds the comparison pipeline (App.tsx owns the text and runs the
   * comparison from it). It still routes through the shared lexical
   * precision helper (FIX-R1-03): JSON.parse + JSON.stringify would
   * silently rewrite an out-of-domain literal (e.g. a const of
   * 9007199254740993 would be rewritten as 9007199254740992), so
   * when the text contains an unsafe literal the text is left exactly
   * as typed and App.tsx's pre-check reports it as UNSUPPORTED
   * instead. Unparseable text likewise stays as-is.
   */
  const formatJson = (): void => {
    if (scanJsonNumberLiterals(value).length > 0) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(value);
      onChange(JSON.stringify(parsed, null, 2));
    } catch {
      // Unparseable text stays as-is; the error line below explains why.
    }
  };

  const onImportFile = (file: File): void => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onChange(reader.result);
      }
    };
    reader.readAsText(file);
  };

  return (
    <section className="schema-editor" aria-label={title}>
      <div className="editor-header">
        <h2>
          {title}{" "}
          <span className="side-tag" data-testid={`${testId}-side`}>
            {side}
          </span>
        </h2>
        <div className="editor-actions">
          <button
            type="button"
            onClick={formatJson}
            data-testid={`${testId}-format`}
            title="Pretty-print the JSON (2-space indent)"
          >
            Format
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            data-testid={`${testId}-import`}
            title="Import a JSON schema file (read in memory only, never uploaded)"
          >
            Import file
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="file-input-hidden"
            aria-label={`Import ${title} from a JSON file`}
            data-testid={`${testId}-file-input`}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) {
                onImportFile(file);
              }
              // Reset so the same file can be picked again.
              event.target.value = "";
            }}
          />
        </div>
      </div>
      <textarea
        className="schema-textarea"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        aria-label={`${title} JSON`}
        data-testid={`${testId}-textarea`}
        rows={18}
      />
      {parseError !== null ? (
        <p
          className="editor-error"
          role="alert"
          data-testid={`${testId}-parse-error`}
        >
          Invalid JSON: {parseError}
        </p>
      ) : (
        <p className="editor-ok" data-testid={`${testId}-parse-ok`}>
          Valid JSON · {value.length} characters
        </p>
      )}
    </section>
  );
}
