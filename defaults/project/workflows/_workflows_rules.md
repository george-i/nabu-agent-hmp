# Workflow rules

Use `_workflows_index.yaml` to locate reviewed processes. Use their expected outcomes as acceptance checks (reward references), not as proof of current behavior. Check linked investigations for regressions. Report discrepancies instead of rewriting a requirement to match a defect.

## Register a reviewed workflow

1. Assign a permanent lowercase `snake_case` ID. Keep it when the title or filename changes. Never reuse an ID for a different process.
2. Write one Markdown file in `nabu-agent-hmp/workflows/`. Start with YAML front matter. Describe the trigger, ordered steps, state changes, external effects, exceptions and observable result.
3. After human review, add the matching entry to `_workflows_index.yaml`. Keep the ID, version, title, path and ordered step names synchronized. Use a UTC version such as `<id>_YYYY_MM_DD_HH_mm`; advance it for material behavior changes, not spelling fixes.
4. Check the linked product rules and failure cases before releasing a change. Record verification separately from editing. Reload the project after changing its files.

Discovery alone does not grant approval. Keep runtime discoveries and proposals in runtime storage; never register them automatically or shadow a runtime ID.

## Document contract

Each index entry requires `file` (project-relative Markdown path), `title`, `version` (string) and `steps` (ordered, nonempty list of step names). The document's YAML front matter must contain `workflow_name` matching the index key and `version` matching the index value. Its first level-one heading must match `title`.

## Execution

Specify required inputs, permissions, confirmations and stop conditions. Name each operation in execution order. Define the evidence required to verify each result, what to report on failure and whether retrying is safe. Never infer that a documented operation is available or authorized. The backend must bind and authorize it. Ordinary execution does not require new knowledge records.
