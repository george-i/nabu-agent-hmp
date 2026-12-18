import { checkId, requireThat } from './records.js';

// Bind once at startup. Neither the model nor an acquired record supplies handlers.
export function bindOperations(workflows, operations) {
  const plans = new Map();
  for (const [id, binding] of Object.entries(operations)) {
    const workflow = workflows.find(row => row.id === id);
    requireThat(workflow, `Only developer-defined workflows can execute: ${id}`);
    const version = workflow.version ?? '1';
    requireThat(binding?.version === version, `Operation version mismatch: ${id}`);
    requireThat(typeof binding.authorize === 'function', `Missing authorization: ${id}`);
    const steps = workflow.steps.map(name => {
      const handler = Object.hasOwn(binding.steps ?? {}, name) && binding.steps[name];
      requireThat(typeof handler?.execute === 'function' && typeof handler.verify === 'function',
        `Missing execute or verify handler: ${id}.${name}`);
      return { name, execute: handler.execute, verify: handler.verify };
    });
    plans.set(id, { version, authorize: binding.authorize, steps });
  }
  return plans;
}

export async function executeOperation(plans, operation, prompt, context) {
  const workflowId = checkId(operation?.workflowId, true);
  const plan = plans.get(workflowId);
  requireThat(context.task.kind === 'assignment' && plan &&
    context.rewards.some(row => row.id === workflowId && row.origin === 'static' && row.version === plan.version),
  `Unauthorized operation: ${workflowId}`);
  const { version, steps, authorize } = plan;
  const input = structuredClone(operation.input);
  const verifiedSteps = [];
  let previous;
  for (const [index, { name, execute, verify }] of steps.entries()) {
    let phase = 'authorize';
    try {
      const args = { workflowId, version, step: name, index, input, previous, prompt, context };
      requireThat(await authorize(structuredClone(args)) === true, `Authorization denied: ${name}`);
      phase = 'execute';
      const result = structuredClone(await execute(structuredClone(args)));
      phase = 'verify';
      requireThat(await verify(structuredClone({ ...args, result })) === true,
        `Verification failed: ${name}`);
      previous = result;
      verifiedSteps.push(name);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Handler rejected';
      const error = new Error(`Workflow ${workflowId} stopped at ${name} (${phase}): ${detail}`, { cause });
      error.execution = { workflowId, version, verifiedSteps, step: name, phase };
      throw error;
    }
  }
  return { workflowId, version, verifiedSteps, result: previous };
}
