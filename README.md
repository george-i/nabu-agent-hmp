# Nabu Agent HMP

Give your AI agent a workflow to follow for each request. Your Node.js backend selects the workflow, Nabu supplies the relevant documents, and your AI provider writes the reply.

**Read-only by default.** Running backend operations and saving agent-written records require separate permissions.

## Installation

Requires **Node.js 20+** and ES modules. Run from the folder containing your backend's `package.json`:

```sh
npm install nabu-agent-hmp
```

Installation creates these editable project files:

```text
nabu-agent-hmp/
├── investigations/
│   ├── _investigations_index.yaml
│   └── _investigations_rules.md
├── workflows/
│   ├── _workflows_index.yaml
│   └── _workflows_rules.md
├── research/
│   └── _research_rules.md
├── unknowns/
│   └── _unknowns_matrix_rules.md
└── product_rules.md
```

Commit this folder to version control. If install scripts are disabled or a template is missing, run the following command. It preserves existing files.

```sh
npx nabu-agent-hmp init
```

## First chat with the Microsoft Copilot SDK (GitHub)

Ask where to collect a parcel on **Monday**, then on **Saturday**. The chat shows which workflow your backend selected alongside Copilot's answer.

```text
Browser chat → POST /api/chat → hmp.run(prompt)
                                    │
                                    ▼
                         route selects one workflow
                         ├─ Mon–Fri → workdays.md
                         └─ Sat–Sun → weekend.md
                                    │
                                    ▼
                         agent asks Copilot to answer
                                    │
Browser chat ← workflow ID + reply ─┘
```

### 1. Add two workflows

Create these two files in `nabu-agent-hmp/workflows/`. Each describes two steps for answering a question.

**`workdays.md`**

```markdown
---
workflow_name: workdays
version: "workdays_2026_12_16_09_00"
---
# Workday pickup

1. Give the Monday–Friday pickup hours: 09:00–18:00.
2. Direct the customer to the front desk with photo ID.
```

**`weekend.md`**

```markdown
---
workflow_name: weekend
version: "weekend_2026_12_16_09_00"
---
# Weekend pickup

1. Give the Saturday–Sunday pickup hours: 10:00–14:00.
2. Direct the customer to the lockers with their pickup code.
```

In the same folder, replace only `workflows: {}` in **`_workflows_index.yaml`**:

```yaml
workflows:
  workdays:
    file: nabu-agent-hmp/workflows/workdays.md
    title: Workday pickup
    version: "workdays_2026_12_16_09_00"
    steps: [give_hours, explain_desk_pickup]
  weekend:
    file: nabu-agent-hmp/workflows/weekend.md
    title: Weekend pickup
    version: "weekend_2026_12_16_09_00"
    steps: [give_hours, explain_locker_pickup]
```

### 2. Connect Copilot

For this demo, use **Node.js 22.12+** and sign in to [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) with a Copilot-enabled account. Install the SDK and Express in your backend:

```sh
npm install @microsoft/copilot-sdk@2.0.14 express@5
```

Save **`server.js`** next to `package.json`. This example uses ES modules (`"type": "module"` in `package.json`).

```js
import express from 'express';
import { CopilotClient } from '@microsoft/copilot-sdk';
import { createHmp, loadAgentProject } from 'nabu-agent-hmp';

const client = new CopilotClient({ mode: 'coding-agent' });
const hmp = createHmp({
  ...await loadAgentProject(),
  route(prompt) {
    const workday = /\b(monday|tuesday|wednesday|thursday|friday|workdays?|weekdays?)\b/i.test(prompt);
    const weekend = /\b(saturday|sunday|weekends?)\b/i.test(prompt);
    if (workday === weekend) return { kind: 'review', workflowIds: [] };
    return { kind: 'review', workflowIds: [workday ? 'workdays' : 'weekend'] };
  },
  async agent({ prompt, context }) {
    const { manual, productRules, rules, rewards } = context;
    const [workflow] = rewards;
    if (!workflow) return { reply: 'Is pickup on a workday or a weekend?' };

    const session = await client.createSession({
      tools: { availableTools: [] },
      systemMessage: {
        mode: 'replace',
        content: [manual, productRules, ...Object.values(rules),
          'Answer briefly using both steps of this pickup workflow:', workflow.body
        ].join('\n\n')
      }
    });
    try {
      const answer = await session.sendAndWait({ prompt });
      const text = answer?.data.content?.trim();
      if (!text) throw new Error('No Copilot reply');
      return { reply: `[${workflow.id}] ${text}` };
    } finally {
      await session.disconnect();
    }
  }
});

await client.start();
const app = express();
app.use(express.urlencoded({ extended: false, limit: '8kb' }));
app.get('/', (req, res) => res.send(`
  <form method="post" action="/api/chat" target="reply">
    <label>Question <input name="prompt" size="45" required
      value="Where can I collect my parcel on Monday?"></label>
    <button>Send</button>
  </form>
  <iframe name="reply" title="Copilot reply" width="100%"></iframe>
`));
app.post('/api/chat', async (req, res) => {
  if (req.get('origin') !== 'http://127.0.0.1:3000') return res.sendStatus(403);
  const prompt = req.body?.prompt;
  res.type('text');
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).send('Enter a question.');
  }
  try {
    const { reply } = await hmp.run(prompt);
    res.send(reply);
  } catch (error) {
    console.error(error);
    res.status(500).send('Could not answer the question.');
  }
});
const server = app.listen(3000, '127.0.0.1');
process.once('SIGINT', () => server.close(() => client.stop()));
```

### 3. Try both routes

```sh
node server.js
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000), click **Send**, then replace **Monday** with **Saturday** and send again.

| Day | Workflow shown | Expected answer |
| --- | --- | --- |
| Monday | `[workdays]` | 09:00–18:00, front desk, photo ID |
| Saturday | `[weekend]` | 10:00–14:00, lockers, pickup code |
| Neither or both | None | Asks which day, without calling Copilot |

**Local setup is complete.** Each answer uses a fresh session. Edit a workflow and restart the server to change the instructions.

---

## Advanced integration (optional)

<details>
<summary>Reference for coding agents modifying an existing backend</summary>

Reuse the application's authentication, routes and model client. Before calling `run`, authenticate callers and restrict knowledge to their scope. Keep operations and writes disabled unless requested.

### Change project knowledge

- **Rules:** Document constraints, decision owners and confirmations in `product_rules.md`. Enforce them in backend code.
- **Workflows:** Follow `workflows/_workflows_rules.md`. Keep the Markdown ID, title, version and ordered steps in sync with `_workflows_index.yaml`. Use paths relative to the backend root. Update `route` when adding a workflow.
- **Investigations:** Follow `investigations/_investigations_rules.md`. Index failures by affected workflow in `_investigations_index.yaml`. Keep fixed incidents as regression cases.

`loadAgentProject(root)` reads rules and indexed documents from the backend root (default: working directory). Reload after edits. The separate development CLI's `loadNabuProject(root, mapPath?)` importer loads only reviewed workflows and product rules.

### Adapt routing or change model providers

1. Create one runtime per project. `run(prompt)` calls `route(prompt, workflowSummaries, policy)`. Return a task with `kind` and `workflowIds`. `run(prompt, task)` skips routing. Never accept scope, edit authority or permissions directly from a client or model.
2. Implement `agent({ prompt, context })`. Pass `manual` (including optional `instructions`), `productRules` and `rules` as guidance. Pass selected records as data: `rewards` for reviewed workflows, `observations` for drafts, `penalties` for linked failures, `research` for named `researchIds` and `unknowns` for material assignments. For retrieval alone, call `context(task)`.
3. Return a nonempty `reply` and optional `changes`, or request one operation. `run` returns `{ reply, saved, execution? }`. Expose only authorized fields to the caller.

Test each route with a matching prompt, an ambiguous prompt and an unauthorized request. Assert which records reach the adapter, not just the wording of the reply.

### Bind application operations

Only an `assignment` can run a selected static workflow. The agent may return `{ operation: { workflowId, input } }` for an ID in `context.capabilities.operations`, without `changes`. Approving a runtime workflow never makes it executable.

Register `operations[workflowId]` with a matching `version`, `authorize` and `steps`. For each step in index order:

1. `authorize(args)` must return `true` after checking caller, input, rules and confirmations.
2. `steps[name].execute(args)` performs the action and returns a structured-cloneable result safe to share with the agent.
3. `steps[name].verify(args)` receives `result` and must return `true` to advance.

All callbacks receive `workflowId`, `version`, `step`, zero-based `index`, `input`, `previous`, `prompt` and `context`.

On success, Nabu calls `agent({ prompt, context, execution })` for the final reply and optional changes, never a second operation. `execution` includes `workflowId`, `version`, `verifiedSteps` and the last `result`.

Test that denial or failed verification stops later steps. Inspect `error.execution` for the failed step and phase or a completed result if reporting failed. There is no rollback or automatic retry. Make side effects idempotent and reconcile them before retrying.

### Enable agent writes

Set `agentWrites` to a list of permitted record types. `context.capabilities.writes` includes only types also allowed by the task:

| Task `kind` | Eligible types in `changes` when enabled |
| --- | --- |
| `review` | None |
| `discover` | `workflow` (discovered) |
| `investigation` | `investigation` (open) |
| `research` | `research` only; no unknowns register access |
| `assignment` | `workflow` (proposed), `investigation` and, only for `material: true`, `unknown` |

Writes create records by default. To edit a draft, select it and authorize `edits: [{ type, id, revision }]` on the task. Include all affected workflows in scope. The agent cannot approve, verify, close or edit static, approved or closed records.

### Record fields

Supply `type`, `id`, `title` and Markdown `body`. Use lowercase snake_case IDs; non-workflows also accept IDs like `INV-017`. Nabu manages revisions, provenance and approvals.

| Type | Additional input |
| --- | --- |
| `workflow` | Nonempty ordered `steps` array of strings. |
| `investigation` | Nonempty `affected_workflows` array. Document reproduction and regression checks. |
| `research` | `affected_workflows` (may be empty). Document evidence, trade-offs and recommendation. |
| `unknown` | `affected_workflows`, `owner` and `resolution_condition`. |
| `evidence` | Host only: `id`, `title`, `affected_workflows`, `status` (`passed`, `failed` or `observed`) and JSON `data` instead of a Markdown body. |

### Host API

| Method | Result |
| --- | --- |
| `list(type)` | Latest metadata without Markdown bodies or evidence payloads. Includes static workflows and investigations. |
| `read(type, id, revision?)` | Full record or `null`. Static revision is `0`. |
| `history(type, id)` | Immutable revisions, oldest first. |
| `save(record, expectedRevision = 0)` | Create a draft, or append a new unapproved/open revision. Host edits intentionally reset decisions. |
| `approve(id, expectedRevision, reviewer)` | Approve a runtime workflow as an acceptance reference. |
| `recordEvidence(input)` | Create immutable JSON evidence. Never trust a model's assertion that a check passed. |
| `close(type, id, expectedRevision, { evidenceId, reviewer, reason })` | Mark an investigation `fixed` or an unknown `resolved`. Requires passing evidence covering all affected workflows. A human must verify the evidence actually meets the resolution condition. |
| `restore(type, id, oldRevision, expectedRevision)` | Append previous content as a fresh draft, not a previous approval. Evidence cannot be restored or overwritten. |
| `sync(type)` | Rebuild a runtime YAML index from immutable files. |
| `check()` | Read-only structural check across all categories, indexes and links; returns counts. Not a behavioral test. Do not call it on a research-only path. |

### Choose storage

Keep **`nabu-agent-hmp/`** (reviewed project files) separate from **`.nabu-agent-hmp/`** (runtime records, created on first write). Set `project` (default `default`) per isolation boundary. Never reuse static IDs for runtime records.

Pass `filesystem(directory)` as `storage` to change the location. Use a private, persistent filesystem with hard links and atomic rename. Back it up. Revisions are authoritative; use `check()` to detect stale indexes and `sync(type)` to rebuild them after writes settle.

#### S3-compatible storage

Install `@aws-sdk/client-s3` and pass `await s3(options)` as `storage`. Supply `bucket`, optional `prefix` and SDK options (`region`, `endpoint`, `forcePathStyle`) or a configured `client`. Use server-side credentials. Verify strongly consistent listing, pagination and conditional `PutObject` with `If-None-Match: *`.

#### Custom storage

Pass an object as `storage` implementing these async operations. Keys are slash-separated and already include the project. Text is UTF-8.

| Method | Contract |
| --- | --- |
| `read(key)` | String, or `null` for a missing object. |
| `list(folder)` | Strongly consistent array of immediate filenames, `[]` if missing. |
| `create(key, text)` | Atomically publish only if absent. Return `true` on success, `false` on conflict. |
| `replace(key, text)` | Atomically replace a derived index. |

Throw on other errors. Writes commit individually; inspect `error.saved` for earlier writes. On `CONFLICT`, reload before retrying. On `COMMITTED`, the revision exists: inspect `error.key`, repair storage and sync the type instead of replaying.

### Upgrade from 0.1

Explicitly configure `agentWrites` for previously allowed writes. Compare existing project rules with `node_modules/nabu-agent-hmp/defaults/project/`; setup never replaces customized files.

</details>
