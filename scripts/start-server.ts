import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { exec, execFile, execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.CLAUDE_FLOW_MCP_PORT) || 3002;
const HOST = process.env.CLAUDE_FLOW_MCP_HOST || '0.0.0.0';
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const CLI_BIN = process.env.RUFLO_CLI_BIN || path.resolve(__dirname, '../v3/@claude-flow/cli/bin/cli.js');
const MCP_CONFIG = process.env.RUFLO_MCP_CONFIG || path.resolve(__dirname, 'ruflo-mcp.json');
const CLAUDE_PERMISSION_MODE = process.env.CLAUDE_PERMISSION_MODE || 'bypassPermissions';

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// ─── State ───────────────────────────────────────────────────
interface AgentState {
  id: string;
  name: string;
  type: string;
  status: 'idle' | 'busy' | 'terminated';
  createdAt: string;
  lastActivity: string;
  task?: string;
}

type OrchestrationMode = 'pipeline' | 'coordinator';

interface SwarmState {
  active: boolean;
  topology: string;
  maxAgents: number;
  strategy: string;
  orchestrationMode: OrchestrationMode;
  agents: AgentState[];
}

let swarmState: SwarmState = {
  active: false,
  topology: 'hierarchical',
  maxAgents: 8,
  strategy: 'specialized',
  orchestrationMode: 'pipeline',
  agents: [],
};

const wsClients = new Set<WebSocket>();

function broadcast(event: string, data: unknown) {
  const msg = JSON.stringify({ event, data, timestamp: new Date().toISOString() });
  wsClients.forEach((ws) => { if (ws.readyState === WebSocket.OPEN) ws.send(msg); });
}

// ─── Ruflo CLI helpers ───────────────────────────────────────
const PROJECT_ROOT = path.resolve(__dirname, '..');

function memoryStore(key: string, value: string, namespace: string): void {
  const truncated = value.replace(/\n/g, ' ').slice(0, 2000);
  execFile('node', [CLI_BIN, 'memory', 'store', '--key', key, '--value', truncated, '--namespace', namespace], {
    env: { ...process.env, NODE_OPTIONS: '' },
    cwd: PROJECT_ROOT,
    timeout: 30000,
  }, (error, _stdout, stderr) => {
    if (error) console.error(`[memory] failed ${namespace}/${key}:`, stderr || error.message);
    else console.log(`[memory] stored ${namespace}/${key}`);
  });
}

function rufloExec(cmd: string, cwdDir?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const fullCmd = `node "${CLI_BIN}" ${cmd}`;
    exec(fullCmd, {
      shell: '/bin/bash',
      env: { ...process.env, NODE_OPTIONS: '' },
      cwd: cwdDir || process.env.HOME,
      timeout: 30000,
    }, (error, stdout, stderr) => {
      if (error) {
        console.error(`[ruflo] ${cmd} failed:`, stderr || error.message);
        resolve(stderr || error.message);
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

// ─── Orchestration phases ───────────────────────────────────
// Phase pipeline with feedback loop:
//   Phase 1: researcher (gather context) — parallel with nothing
//   Phase 2: coder (initial implementation)
//   Phase 3: reviewer (review code, produce actionable feedback)
//   Phase 4: coder-revision (apply reviewer feedback to improve code)
//   Phase 5: tester (write tests for final code ONLY)
//   Phase 6: coordinator (synthesize everything)

interface OrchestrationPhase {
  name: string;
  agentType: string;
  description: string;
}

const ORCHESTRATION_PHASES: OrchestrationPhase[] = [
  { name: 'research', agentType: 'researcher', description: 'Gather context and requirements' },
  { name: 'code', agentType: 'coder', description: 'Write initial implementation' },
  { name: 'review', agentType: 'reviewer', description: 'Review code and provide feedback' },
  { name: 'revision', agentType: 'coder', description: 'Apply reviewer feedback to improve code' },
  { name: 'test', agentType: 'tester', description: 'Write tests for final implementation' },
];

// ─── System prompts per orchestration phase ────────────────
function getPhaseSystemPrompt(phase: string, context: string, cwd: string): string {
  const base = `You are a specialized agent in a Ruflo multi-agent team.
Working directory: ${cwd}
You have Ruflo MCP tools available (memory_store, memory_search, etc.).`;

  const prompts: Record<string, string> = {
    research: `${base}

YOUR ROLE: **Researcher** — gather context and analyze requirements ONLY.
DO NOT write any code or tests. Your job is purely analytical.

Instructions:
1. Analyze the user's request carefully
2. Identify key requirements, constraints, and edge cases
3. If relevant, explore existing code in the working directory
4. Summarize your findings clearly

Save your findings via memory_store with key "researcher-output" in namespace "swarm".
Output a clear summary of requirements and any relevant context you found.`,

    code: `${base}

YOUR ROLE: **Coder** — write the initial implementation ONLY.
DO NOT write tests. DO NOT review code. Just implement the solution.

${context ? `Context from previous agents:\n${context}\n` : ''}
Instructions:
1. Read any researcher context via memory_search (query "researcher-output" in namespace "swarm")
2. Write clean, correct, complete code that fulfills the request
3. Output ONLY the code implementation — no tests, no review comments

Save your code via memory_store with key "coder-output" in namespace "swarm".`,

    review: `${base}

YOUR ROLE: **Reviewer** — review code and provide actionable feedback ONLY.
DO NOT write code. DO NOT write tests. DO NOT fix the code yourself.

Your job is to provide a numbered list of specific, actionable improvement suggestions.

Context — the coder produced this implementation:
${context}

Instructions:
1. Read the coder's output carefully
2. Check for: bugs, edge cases, security issues, performance problems, code style
3. Output a NUMBERED LIST of specific feedback items, e.g.:
   1. [BUG] The function doesn't handle empty input — add a check at line X
   2. [PERF] Use a dict lookup instead of linear scan in function Y
   3. [STYLE] Variable name 'x' should be more descriptive
4. If the code is already good, say "No issues found" and explain why it's solid

DO NOT rewrite the code. Only provide feedback.
Save your review via memory_store with key "reviewer-output" in namespace "swarm".`,

    revision: `${base}

YOUR ROLE: **Coder (Revision Round)** — apply reviewer feedback to improve the code.
DO NOT write tests. DO NOT add new features beyond what the reviewer suggested.

Original code from the coder:
${context.split('--- REVIEWER OUTPUT ---')[0]}

Reviewer feedback:
${context.includes('--- REVIEWER OUTPUT ---') ? context.split('--- REVIEWER OUTPUT ---')[1] : 'No specific feedback provided.'}

Instructions:
1. Read each piece of reviewer feedback carefully
2. Apply EVERY actionable suggestion from the reviewer
3. If a suggestion doesn't apply or is wrong, skip it and note why
4. Output the COMPLETE improved code (not just the diff)
5. After the code, briefly list which reviewer items you addressed

Save your revised code via memory_store with key "coder-revised-output" in namespace "swarm".`,

    test: `${base}

YOUR ROLE: **Tester** — write tests for the FINAL revised code ONLY.
DO NOT rewrite or modify the implementation code. DO NOT duplicate the implementation.

The final revised code to test:
${context}

Instructions:
1. Read the final implementation code above
2. Write comprehensive tests that:
   - Test the main functionality (happy path)
   - Test edge cases (empty input, boundary values, error conditions)
   - Test any specific issues the reviewer identified
3. Output ONLY test code — do not include or repeat the implementation
4. Use appropriate testing framework for the language (pytest for Python, jest for JS, etc.)

Save your tests via memory_store with key "tester-output" in namespace "swarm".`,
  };

  return prompts[phase] || base;
}

// ─── Parse stream-json events into frontend SSE events ──────
function parseStreamEvent(event: Record<string, unknown>, agentType: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];

  if (event.type === 'system' && event.subtype === 'init') {
    const mcpServers = event.mcp_servers as string[] || [];
    results.push({
      type: 'system_init',
      agent: agentType,
      mcp_servers: mcpServers,
      mcp_connected: mcpServers.length > 0,
    });
  }

  if (event.type === 'assistant') {
    const message = event.message as Record<string, unknown>;
    const content = message?.content as Array<Record<string, unknown>> || [];

    for (const block of content) {
      if (block.type === 'text' && block.text) {
        results.push({
          type: 'agent_delta',
          agent: agentType,
          text: block.text as string,
        });
      }
      if (block.type === 'tool_use') {
        results.push({
          type: 'tool_call',
          agent: agentType,
          tool: block.name as string,
          toolUseId: block.id as string,
          input: block.input,
        });
      }
      if (block.type === 'tool_result') {
        const content = block.content;
        let output = '';
        if (Array.isArray(content)) {
          output = (content as Array<Record<string, unknown>>).map((c) => c.text || '').join('');
        } else if (typeof content === 'string') {
          output = content;
        }
        results.push({
          type: 'tool_result',
          agent: agentType,
          toolUseId: block.tool_use_id as string,
          output,
        });
      }
    }
  }

  return results;
}

// ─── Find or create agent for a phase ───────────────────────
function getAgentForPhase(phase: OrchestrationPhase): AgentState {
  const active = swarmState.agents.filter((a) => a.status !== 'terminated' && a.type === phase.agentType);
  if (active.length > 0) return active[0];
  const agent: AgentState = {
    id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: `${phase.agentType}-${phase.name}`,
    type: phase.agentType,
    status: 'idle',
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
  };
  swarmState.agents.push(agent);
  broadcast('agent_spawn', agent);
  return agent;
}

// ─── Orchestrate multi-agent execution with feedback loop ───
async function orchestrate(
  userMsg: string,
  cwd: string,
  emit: (event: Record<string, unknown>) => void,
): Promise<void> {
  const activeAgents = swarmState.agents.filter((a) => a.status !== 'terminated');
  if (activeAgents.length === 0) {
    emit({ type: 'error', error: 'No active agents. Please start a swarm and spawn agents first.' });
    return;
  }

  // Determine which phases to run based on spawned agent types
  const agentTypes = new Set(activeAgents.map((a) => a.type));
  const phases = ORCHESTRATION_PHASES.filter((p) => agentTypes.has(p.agentType));

  emit({
    type: 'orchestration_start',
    topology: swarmState.topology,
    agents: activeAgents.map((a) => a.type),
    pipeline: phases.map((p) => p.name),
  });

  // Step 1: Initialize swarm via Ruflo CLI
  const swarmResult = await rufloExec(
    `swarm init --topology ${swarmState.topology} --max-agents ${swarmState.maxAgents} --strategy ${swarmState.strategy}`,
    cwd,
  );
  emit({ type: 'orchestration_step', step: 'swarm_init', result: swarmResult.slice(0, 500) });

  // Step 2: Store user request in memory
  const memKey = `user-request-${Date.now()}`;
  await rufloExec(
    `memory store --key "${memKey}" --value "${userMsg.replace(/"/g, '\\"').slice(0, 1000)}" --namespace swarm`,
    cwd,
  );
  emit({ type: 'orchestration_step', step: 'memory_store', result: `Stored user request as ${memKey}` });

  // Step 3: Execute phases sequentially with feedback loop
  const phaseOutputs: Record<string, string> = {};

  for (const phase of phases) {
    emit({ type: 'level_start', level: phase.name, agents: [phase.agentType], description: phase.description });

    // Build context for this phase
    let phaseContext = '';
    if (phase.name === 'code' && phaseOutputs['research']) {
      phaseContext = `--- RESEARCHER OUTPUT ---\n${phaseOutputs['research']}`;
    } else if (phase.name === 'review' && phaseOutputs['code']) {
      phaseContext = phaseOutputs['code'];
    } else if (phase.name === 'revision') {
      phaseContext = (phaseOutputs['code'] || '') + '\n\n--- REVIEWER OUTPUT ---\n' + (phaseOutputs['review'] || '');
    } else if (phase.name === 'test') {
      phaseContext = phaseOutputs['revision'] || phaseOutputs['code'] || '';
    }

    const agent = getAgentForPhase(phase);
    const systemPrompt = getPhaseSystemPrompt(phase.name, phaseContext, cwd);

    // Use a phase-specific label for the frontend
    const phaseLabel = phase.name === 'revision' ? 'coder-revision' : phase.agentType;
    const phaseAgentId = `${agent.id}-${phase.name}`;

    // Override emit to use phase label
    const phaseEmit = (event: Record<string, unknown>) => {
      if (event.agent) {
        emit({ ...event, agent: phaseLabel, agentId: phaseAgentId });
      } else {
        emit(event);
      }
    };

    const result = await runAgentWithMCPPhase(agent, userMsg, systemPrompt, cwd, phaseLabel, phaseAgentId, emit);
    phaseOutputs[phase.name] = result;

    emit({ type: 'level_complete', level: phase.name });
  }

  // Step 4: Coordinator synthesis
  emit({ type: 'agent_start', agent: 'coordinator', agentId: 'coordinator' });

  let allContext = '';
  for (const phase of phases) {
    const label = phase.name === 'revision' ? 'CODER-REVISION' : phase.agentType.toUpperCase();
    if (phaseOutputs[phase.name]) {
      allContext += `\n\n--- ${label} OUTPUT ---\n${phaseOutputs[phase.name]}`;
    }
  }

  const coordinatorPrompt = `You are the coordinator agent. Synthesize the outputs from all agents into a clear, cohesive final response for the user.

The pipeline was: ${phases.map((p) => p.name).join(' → ')} → coordinator

All agent outputs:
${allContext}

Instructions:
1. Present the FINAL revised code (from the revision phase, not the initial code)
2. Summarize key review feedback that was applied
3. Include the test code from the tester
4. Note any remaining concerns

Structure your response clearly with sections for: Final Code, Review Summary, Tests.`;

  await new Promise<void>((resolve) => {
    const child = exec(
      `${CLAUDE_BIN} -p --permission-mode ${CLAUDE_PERMISSION_MODE} --append-system-prompt 'Synthesize all agent outputs into a cohesive response.'`,
      {
        shell: '/bin/bash',
        env: { ...process.env, NODE_OPTIONS: '' },
        cwd: cwd || process.env.HOME,
        maxBuffer: 50 * 1024 * 1024,
      },
    );

    child.stdin?.write(`${coordinatorPrompt}\n\nUser request: ${userMsg}`);
    child.stdin?.end();

    let result = '';
    child.stdout?.on('data', (data: Buffer) => {
      const text = data.toString();
      result += text;
      emit({ type: 'agent_delta', agent: 'coordinator', text: result });
    });

    child.on('close', () => {
      emit({ type: 'agent_complete', agent: 'coordinator', agentId: 'coordinator', duration: 0 });
      resolve();
    });
  });
}

// ─── Run a single agent for a specific phase ────────────────
function runAgentWithMCPPhase(
  agent: AgentState,
  userMsg: string,
  systemPrompt: string,
  cwd: string,
  phaseLabel: string,
  phaseAgentId: string,
  emit: (event: Record<string, unknown>) => void,
): Promise<string> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    agent.status = 'busy';
    agent.lastActivity = new Date().toISOString();
    broadcast('agent_update', agent);

    emit({ type: 'agent_start', agent: phaseLabel, agentId: phaseAgentId });

    const sysEscaped = systemPrompt.replace(/'/g, "'\\''");
    const cmd = `${CLAUDE_BIN} -p --verbose --output-format stream-json --permission-mode ${CLAUDE_PERMISSION_MODE} --append-system-prompt '${sysEscaped}'`;

    let output = '';
    let lastText = '';

    const child = exec(cmd, {
      shell: '/bin/bash',
      env: { ...process.env, NODE_OPTIONS: '' },
      cwd: cwd || process.env.HOME,
      maxBuffer: 50 * 1024 * 1024,
    });

    child.stdin?.write(userMsg);
    child.stdin?.end();

    let buffer = '';
    child.stdout?.on('data', (data: Buffer) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          const parsed = parseStreamEvent(event, phaseLabel);
          for (const ev of parsed) {
            emit(ev);
          }
          if (event.type === 'assistant' && event.message?.content) {
            for (const block of event.message.content) {
              if (block.type === 'text' && block.text) {
                lastText = block.text;
              }
            }
          }
          if (event.type === 'result' && event.result) {
            output = event.result;
          }
        } catch {}
      }
    });

    child.stderr?.on('data', (data: Buffer) => {
      console.error(`[${phaseLabel}] stderr:`, data.toString().slice(0, 200));
    });

    child.on('close', (code) => {
      const duration = Date.now() - startTime;
      const finalOutput = output || lastText || `Agent ${phaseLabel} completed (exit ${code})`;
      agent.status = 'idle';
      agent.lastActivity = new Date().toISOString();
      broadcast('agent_update', agent);

      emit({ type: 'agent_complete', agent: phaseLabel, agentId: phaseAgentId, duration });

      resolve(finalOutput);
    });
  });
}

// ─── Coordinator-mode: decision loop orchestration ──────────
// Coordinator outputs JSON decisions, backend executes agents,
// results feed back to coordinator for next decision.

interface CoordinatorDecision {
  action: 'execute' | 'complete';
  agent?: string;
  task?: string;
  reason?: string;
  summary?: string;
}

const MAX_COORDINATOR_ROUNDS = 10;

function callClaudePlain(prompt: string, cwd: string): Promise<string> {
  return new Promise((resolve) => {
    const child = exec(`${CLAUDE_BIN} -p --permission-mode ${CLAUDE_PERMISSION_MODE} --append-system-prompt 'You are a coordinator. Respond ONLY with a JSON block, nothing else.'`, {
      shell: '/bin/bash',
      env: { ...process.env, NODE_OPTIONS: '' },
      cwd: cwd || process.env.HOME,
      maxBuffer: 50 * 1024 * 1024,
    });

    child.stdin?.write(prompt);
    child.stdin?.end();

    let result = '';
    child.stdout?.on('data', (data: Buffer) => { result += data.toString(); });
    child.stderr?.on('data', (data: Buffer) => {
      console.error('[coordinator-decision] stderr:', data.toString().slice(0, 200));
    });
    child.on('close', () => resolve(result.trim()));
  });
}

function parseCoordinatorDecision(raw: string): CoordinatorDecision {
  const jsonMatch = raw.match(/```json\s*([\s\S]*?)\s*```/) || raw.match(/(\{[\s\S]*\})/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[1]) as CoordinatorDecision;
    } catch {}
  }
  if (raw.toLowerCase().includes('"complete"') || raw.toLowerCase().includes('action": "complete')) {
    return { action: 'complete', summary: raw };
  }
  return { action: 'complete', summary: raw, reason: 'Could not parse coordinator decision' };
}

function getAgentTaskPrompt(role: string, task: string, cwd: string): string {
  const roleInstructions: Record<string, string> = {
    researcher: `You are a Researcher agent. Your job is ONLY to analyze and gather information.
DO NOT write code or tests. Output a clear analysis.`,

    coder: `You are a Coder agent. Your job is ONLY to write clean, correct code.
DO NOT write tests. DO NOT review. Just implement what is asked.
Output ONLY the code.`,

    reviewer: `You are a Reviewer agent. Your job is ONLY to review code and provide feedback.
DO NOT write code. DO NOT write tests. DO NOT fix the code yourself.
Output a NUMBERED LIST of specific, actionable feedback items.
If the code is already good, say "LGTM - no issues found."`,

    tester: `You are a Tester agent. Your job is ONLY to write tests.
DO NOT rewrite or modify the implementation. DO NOT duplicate the code.
Output ONLY test code using appropriate testing framework.`,
  };

  return `${roleInstructions[role] || `You are a ${role} agent.`}
Working directory: ${cwd}
Your output will be automatically stored in Ruflo memory for context sharing.

YOUR TASK:
${task}`;
}

async function orchestrateWithCoordinator(
  userMsg: string,
  cwd: string,
  emit: (event: Record<string, unknown>) => void,
): Promise<void> {
  emit({
    type: 'orchestration_start',
    topology: swarmState.topology,
    agents: ['coordinator'],
    pipeline: ['coordinator-decision-loop'],
    mode: 'coordinator',
  });

  const swarmResult = await rufloExec(
    `swarm init --topology ${swarmState.topology} --max-agents ${swarmState.maxAgents} --strategy ${swarmState.strategy}`,
    cwd,
  );
  emit({ type: 'orchestration_step', step: 'swarm_init', result: swarmResult.slice(0, 500) });

  const sessionKey = `coord-session-${Date.now()}`;

  memoryStore(`user-request-${sessionKey}`, userMsg, 'coordinator');
  emit({ type: 'orchestration_step', step: 'memory_store', result: `Storing user request (async)` });

  const history: { round: number; agent: string; task: string; output: string }[] = [];

  for (let round = 0; round < MAX_COORDINATOR_ROUNDS; round++) {
    // Build the full coordinator prompt with instructions + history
    let coordPrompt = `You are the Ruflo Coordinator. You decide WHICH agent to run next. You do NOT do the work yourself.

Available agents: researcher, coder, reviewer, tester
Agent outputs are stored in Ruflo memory (namespace "coordinator") for persistence.

RESPOND WITH ONLY JSON (no markdown, no explanation, no code):

To dispatch an agent:
{"action":"execute","agent":"coder","task":"Write a Python bubble sort...","reason":"User needs implementation"}

To complete (when all work is done):
{"action":"complete","summary":"Done. Code written, reviewed, revised, tested."}

Rules:
- For simple coding tasks, start with coder directly
- ALWAYS run reviewer after coder
- If reviewer finds issues, dispatch coder AGAIN with the reviewer feedback + original code so coder can fix
- If reviewer says no issues / LGTM, proceed to tester
- Run tester before completing (if user asked for tests)
- Include ALL relevant code/context in the task field so the agent has everything it needs
- Do NOT answer the user question yourself, only dispatch agents

USER REQUEST: ${userMsg}

`;
    if (history.length === 0) {
      coordPrompt += 'This is round 1. Decide which agent to start with.\nRespond with ONLY JSON:';
    } else {
      coordPrompt += 'EXECUTION HISTORY:\n';
      for (const h of history) {
        coordPrompt += `\n[Round ${h.round} - ${h.agent.toUpperCase()}]\nTask: ${h.task}\nOutput:\n${h.output.slice(0, 3000)}\n`;
      }
      coordPrompt += `\nThis is round ${round + 1}. Based on the results above, what is the next step?\nRespond with ONLY JSON:`;
    }

    // Call coordinator for decision
    emit({
      type: 'agent_start',
      agent: 'coordinator',
      agentId: `coordinator-round-${round}`,
    });
    emit({
      type: 'orchestration_step',
      step: 'coordinator_thinking',
      result: `Round ${round + 1}: Coordinator analyzing${history.length > 0 ? ` ${history[history.length - 1].agent} output` : ''}...`,
    });

    const rawDecision = await callClaudePlain(coordPrompt, cwd);
    console.log(`[coordinator] Round ${round + 1} raw decision:`, rawDecision.slice(0, 300));

    const decision = parseCoordinatorDecision(rawDecision);

    emit({
      type: 'agent_delta',
      agent: 'coordinator',
      text: `Round ${round + 1}: ${decision.action === 'complete' ? 'Task complete' : `Dispatching ${decision.agent} — ${decision.reason || ''}`}`,
    });
    emit({
      type: 'agent_complete',
      agent: 'coordinator',
      agentId: `coordinator-round-${round}`,
      duration: 0,
    });

    if (decision.action === 'complete') {
      // Final synthesis — run one more coordinator call to produce the user-facing summary
      emit({ type: 'agent_start', agent: 'coordinator', agentId: 'coordinator-final' });

      const synthPrompt = `User request: ${userMsg}

All agent outputs:
${history.map((h) => `\n--- ${h.agent.toUpperCase()} (Round ${h.round}) ---\n${h.output}`).join('\n')}

Coordinator summary: ${decision.summary || ''}

Synthesize ALL outputs into a clear, well-structured final response for the user.
Include:
1. The FINAL code (after all revisions)
2. Key review feedback that was addressed
3. The test code
4. Any remaining notes`;

      const finalChild = exec(
        `${CLAUDE_BIN} -p --permission-mode ${CLAUDE_PERMISSION_MODE} --append-system-prompt 'Produce a clean final response combining all agent work. Do NOT output JSON.'`,
        {
          shell: '/bin/bash',
          env: { ...process.env, NODE_OPTIONS: '' },
          cwd: cwd || process.env.HOME,
          maxBuffer: 50 * 1024 * 1024,
        },
      );

      finalChild.stdin?.write(synthPrompt);
      finalChild.stdin?.end();

      let synthResult = '';
      await new Promise<void>((synthResolve) => {
        finalChild.stdout?.on('data', (data: Buffer) => {
          synthResult += data.toString();
          emit({ type: 'agent_delta', agent: 'coordinator', text: synthResult });
        });
        finalChild.on('close', () => {
          emit({ type: 'agent_complete', agent: 'coordinator', agentId: 'coordinator-final', duration: 0 });
          synthResolve();
        });
      });

      memoryStore(`${sessionKey}-final`, synthResult, 'coordinator');

      break;
    }

    if (decision.action === 'execute' && decision.agent && decision.task) {
      // Spawn and run the agent
      const agentType = decision.agent;
      const agentId = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const agentState: AgentState = {
        id: agentId,
        name: `${agentType}-round-${round + 1}`,
        type: agentType,
        status: 'idle',
        createdAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
        task: decision.task.slice(0, 200),
      };
      swarmState.agents.push(agentState);
      broadcast('agent_spawn', agentState);

      emit({ type: 'level_start', level: `round-${round + 1}`, agents: [agentType], description: decision.reason || '' });

      const taskPrompt = getAgentTaskPrompt(agentType, decision.task, cwd);
      const agentOutput = await runAgentWithMCPPhase(
        agentState,
        decision.task,
        taskPrompt,
        cwd,
        agentType,
        agentId,
        emit,
      );

      history.push({
        round: round + 1,
        agent: agentType,
        task: decision.task,
        output: agentOutput,
      });

      memoryStore(`${sessionKey}-round-${round + 1}-${agentType}`, agentOutput, 'coordinator');
      emit({ type: 'orchestration_step', step: 'memory_store', result: `Storing ${agentType} output (async)` });

      emit({ type: 'level_complete', level: `round-${round + 1}` });
    }
  }
}

// ─── Routes ─────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', swarm: swarmState.active, agents: swarmState.agents.length });
});

// Chat endpoint — SSE
app.post('/api/chat', (req, res) => {
  const { messages, cwd } = req.body;
  if (!messages?.length) return res.status(400).json({ error: 'messages required' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const emit = (event: Record<string, unknown>) => {
    try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch {}
  };

  const userMsg = messages[messages.length - 1].content;
  const workDir = cwd || process.env.HOME || '';

  const activeAgents = swarmState.agents.filter((a) => a.status !== 'terminated');

  if (swarmState.active && (activeAgents.length > 0 || swarmState.orchestrationMode === 'coordinator')) {
    const orchFn = swarmState.orchestrationMode === 'coordinator'
      ? orchestrateWithCoordinator
      : orchestrate;
    orchFn(userMsg, workDir, emit)
      .then(() => {
        emit({ type: 'message_complete' });
        res.write('data: [DONE]\n\n');
        res.end();
      })
      .catch((error) => {
        emit({ type: 'error', error: String(error) });
        res.write('data: [DONE]\n\n');
        res.end();
      });
  } else {
    // Direct mode — single claude -p, no agents
    const child = exec(`${CLAUDE_BIN} -p --permission-mode ${CLAUDE_PERMISSION_MODE}`, {
      shell: '/bin/bash',
      env: { ...process.env, NODE_OPTIONS: '' },
      cwd: workDir,
      maxBuffer: 50 * 1024 * 1024,
    });

    child.stdin?.write(userMsg);
    child.stdin?.end();

    let result = '';
    child.stdout?.on('data', (data: Buffer) => {
      result += data.toString();
      emit({ type: 'text_delta', text: result });
    });

    child.stderr?.on('data', (data: Buffer) => {
      console.error('[direct] stderr:', data.toString().slice(0, 200));
    });

    child.on('close', () => {
      emit({ type: 'message_complete' });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  }
});

// Swarm endpoints
app.get('/api/swarm', (_req, res) => res.json(swarmState));

app.post('/api/swarm/init', async (req, res) => {
  const { topology = 'hierarchical', maxAgents = 8, strategy = 'specialized', orchestrationMode = 'pipeline' } = req.body || {};
  swarmState = { active: true, topology, maxAgents, strategy, orchestrationMode, agents: [] };
  broadcast('swarm_init', swarmState);
  res.json({ swarm: swarmState });
});

app.post('/api/swarm/stop', (_req, res) => {
  swarmState = { active: false, topology: 'hierarchical', maxAgents: 8, strategy: 'specialized', orchestrationMode: 'pipeline', agents: [] };
  broadcast('swarm_stop', {});
  res.json({ ok: true });
});

// Agent endpoints
app.get('/api/agents', (_req, res) => res.json({ agents: swarmState.agents }));

app.post('/api/agents/spawn', (req, res) => {
  const { name, type, task } = req.body;
  const agent: AgentState = {
    id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name || `${type}-${Date.now()}`,
    type,
    status: 'idle',
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
    task,
  };
  swarmState.agents.push(agent);
  broadcast('agent_spawn', agent);
  res.json({ agent });
});

app.post('/api/agents/:id/complete', (req, res) => {
  const agent = swarmState.agents.find((a) => a.id === req.params.id);
  if (agent) {
    agent.status = 'idle';
    agent.lastActivity = new Date().toISOString();
  }
  res.json({ ok: true });
});

app.delete('/api/agents/:id', (req, res) => {
  const idx = swarmState.agents.findIndex((a) => a.id === req.params.id);
  if (idx >= 0) {
    swarmState.agents[idx].status = 'terminated';
    broadcast('agent_terminate', swarmState.agents[idx]);
  }
  res.json({ ok: true });
});

// Memory endpoints (proxy to Ruflo CLI)
app.get('/api/memory/search', async (req, res) => {
  const query = req.query.q as string || '';
  const ns = req.query.namespace as string || 'default';
  const result = await rufloExec(`memory search --query "${query}" --namespace ${ns}`);
  res.json({ results: result });
});

app.post('/api/memory/store', async (req, res) => {
  const { key, value, namespace = 'default' } = req.body;
  const result = await rufloExec(`memory store --key "${key}" --value "${value.slice(0, 2000)}" --namespace ${namespace}`);
  res.json({ ok: true, result });
});

// WebSocket
wss.on('connection', (ws) => {
  wsClients.add(ws);
  ws.send(JSON.stringify({ event: 'connected', data: { swarm: swarmState } }));
  ws.on('close', () => wsClients.delete(ws));
});

// Start
server.listen(PORT, HOST, () => {
  console.log(`\n  Ruflo Web UI Backend`);
  console.log(`  ─────────────────────`);
  console.log(`  Server:  http://${HOST}:${PORT}`);
  console.log(`  Claude:  ${CLAUDE_BIN}`);
  console.log(`  CLI:     ${CLI_BIN}`);
  console.log(`  MCP:     ${MCP_CONFIG}`);
  console.log(`  Perms:   ${CLAUDE_PERMISSION_MODE}`);
  console.log(`  Root:    ${PROJECT_ROOT}`);
  console.log(`  Mode:    Backend Orchestration + MCP Tools\n`);
});
