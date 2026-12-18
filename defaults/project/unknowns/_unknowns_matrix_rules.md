# Unknowns Matrix rules

An unknown is a missing fact or decision that could materially change behavior, persisted data, an external contract or verification. It is not a confirmed defect or a requirement.

1. For a material assignment, review the active questions linked to the selected workflows. Do not access the matrix for research alone.
2. Reuse an existing ID for the same question. State the scope, known evidence, risk, decision owner and a specific resolution condition. Do not treat a guess as a default.
3. Before completing the assignment, compare the evidence with each matching condition. Explain why an unresolved question remains open and what is needed next.
4. Only the host may mark a question `resolved` after a reviewer confirms passing evidence covers the affected workflows and meets the condition. Preserve the reason, evidence and earlier revisions. A passing unrelated test is not enough.

## Record contract

For a material assignment with permission to write unknowns, submit `type: unknown`, `id`, `title`, `affected_workflows`, `owner`, `resolution_condition` and a Markdown `body`. When a missing decision blocks an operation, ask the decision owner rather than improvising a procedure.
