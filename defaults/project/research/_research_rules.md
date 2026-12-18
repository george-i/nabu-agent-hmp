# Research rules

Research compares options and records time-bound recommendations. It is neither an approved workflow nor an incident. A recommendation does not authorize an action.

1. Consult studies only when research is requested or a specific study is named. Select the relevant workflows and product constraints first.
2. State the question, UTC study time, workflow versions reviewed, sources, method, findings, trade-offs, limitations and recommendation. Separate estimates from measured behavior.
3. For research alone, submit only the study. Do not change workflows, investigations, rules or behavior. Do not read or modify the unknowns register or run a project-wide check that reads it.
4. Before relying on a study, compare its `reviewed_versions` with the selected workflow versions and recheck dated sources and constraints. Refresh stale findings before using them. Editing a timestamp alone is not revalidation.

## Record contract

Only when the host permits research writes, submit `type: research`, `id`, `title`, `affected_workflows` and a Markdown `body`. Otherwise report the findings without claiming a study was saved.

The runtime records the versions supplied to the agent and the time of persistence. Neither replaces the actual study date or supporting evidence.
