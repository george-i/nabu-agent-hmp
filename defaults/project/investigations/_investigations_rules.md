# Investigation rules

Investigations preserve confirmed failures, unsafe assumptions and rejected fixes. Use them as regression checks (penalty references). A similar symptom is not proof of the same cause. Research proposals belong in research, not here.

## Select and maintain records

1. Identify the workflow IDs first. Select entries in `_investigations_index.yaml` whose `affected_workflows` overlap them. Without a workflow ID, check titles and identifiers before requesting more evidence.
2. Keep one permanent ID per failure mode. Preserve the reproduction, observations, evidence, diagnosis, rejected alternatives and verification history. Mark an unconfirmed cause as unknown.
3. For a project-owned incident, put the Markdown file under `nabu-agent-hmp/investigations/`. Keep its index key, file, title, status and affected workflow IDs synchronized with the document. Register each referenced workflow first.
4. Use `open` for a confirmed unresolved issue, `partially_fixed` for a verified partial correction and `fixed` only after repeating the original scenario successfully. Include the result and evidence reference. Update `current_behavior_verified_at` only when verification actually occurs. Keep fixed records available for future checks.

The backend manages runtime incidents separately. An investigation request does not authorize a fix. A runtime correction requires passing evidence and a host decision, not a model-supplied status.

## Document contract

Each index entry requires `file` (project-relative Markdown path), `title`, `status` and a nonempty `affected_workflows` list. The document's YAML front matter must contain `id` matching the index key, matching `status` and `affected_workflows`, and `current_behavior_verified_at` (ISO 8601 UTC ending in Z). Its first level-one heading must match `title`.

Include the expected and observed outcomes, verified cause or remaining uncertainty, proposed regression check and any limits on the evidence. Never treat a historical outcome as authorization to skip a workflow step.
