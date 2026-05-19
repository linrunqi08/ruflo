const BACKEND_PORT = process.env.NEXT_PUBLIC_BACKEND_PORT || '3002';

function getBackendOrigin() {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window === 'undefined') return `http://localhost:${BACKEND_PORT}`;
  const h = window.location.hostname;
  return `http://${h}:${BACKEND_PORT}`;
}
const API_BASE = getBackendOrigin();
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || `ws://${typeof window !== 'undefined' ? `${window.location.hostname}:${BACKEND_PORT}` : `localhost:${BACKEND_PORT}`}/ws`;

export interface Message {
  role: 'user' | 'assistant' | 'agent' | 'tool' | 'orchestration';
  content: string;
  agentName?: string;
  timestamp?: string;
  toolCalls?: ToolCall[];
  duration?: number;
}

export interface ToolCall {
  id: string;
  tool: string;
  agent: string;
  input: Record<string, unknown>;
  output?: string;
  status: 'calling' | 'done';
}

export interface AgentState {
  id: string;
  name: string;
  type: string;
  status: 'idle' | 'busy' | 'terminated';
  createdAt: string;
  lastActivity: string;
  task?: string;
}

export type OrchestrationMode = 'pipeline' | 'coordinator';

export interface SwarmState {
  active: boolean;
  topology: string;
  maxAgents: number;
  strategy: string;
  orchestrationMode: OrchestrationMode;
  agents: AgentState[];
}

export type ChatEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'agent_start'; agent: string; agentId: string }
  | { type: 'agent_delta'; agent: string; text: string }
  | { type: 'agent_complete'; agent: string; agentId: string; duration: number }
  | { type: 'agent_error'; agent: string; error: string }
  | { type: 'tool_call'; agent: string; tool: string; toolUseId: string; input: Record<string, unknown> }
  | { type: 'tool_result'; agent: string; toolUseId: string; output: string }
  | { type: 'system_init'; agent: string; mcp_servers: string[]; mcp_connected: boolean }
  | { type: 'orchestration_start'; topology: string; agents: string[] }
  | { type: 'orchestration_step'; step: string; result: string }
  | { type: 'level_start'; level: string | number; agents: string[] }
  | { type: 'level_complete'; level: string | number }
  | { type: 'message_complete' }
  | { type: 'error'; error: string };

export async function* streamChat(messages: { role: string; content: string }[], cwd?: string): AsyncGenerator<ChatEvent> {
  const res = await fetch(`${API_BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, ...(cwd && { cwd }) }),
  });

  if (!res.ok) throw new Error(`Chat API error: ${res.status}`);
  if (!res.body) throw new Error('No response body');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6);
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data) as ChatEvent;
      } catch {}
    }
  }
}

export async function getAgents(): Promise<AgentState[]> {
  const res = await fetch(`${API_BASE}/api/agents`);
  const data = await res.json();
  return data.agents;
}

export async function spawnAgent(name: string, type: string, task?: string): Promise<AgentState> {
  const res = await fetch(`${API_BASE}/api/agents/spawn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, type, task }),
  });
  const data = await res.json();
  return data.agent;
}

export async function getSwarmState(): Promise<SwarmState> {
  const res = await fetch(`${API_BASE}/api/swarm`);
  return res.json();
}

export async function initSwarm(topology: string, maxAgents: number, strategy: string, orchestrationMode: OrchestrationMode = 'pipeline'): Promise<SwarmState> {
  const res = await fetch(`${API_BASE}/api/swarm/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topology, maxAgents, strategy, orchestrationMode }),
  });
  const data = await res.json();
  return data.swarm;
}

export async function stopSwarm(): Promise<void> {
  await fetch(`${API_BASE}/api/swarm/stop`, { method: 'POST' });
}

export async function deleteAgent(id: string): Promise<void> {
  await fetch(`${API_BASE}/api/agents/${id}`, { method: 'DELETE' });
}

export async function searchMemory(query: string, namespace?: string) {
  const params = new URLSearchParams({ q: query });
  if (namespace) params.set('namespace', namespace);
  const res = await fetch(`${API_BASE}/api/memory/search?${params}`);
  return res.json();
}

export async function storeMemory(key: string, value: string, namespace = 'default') {
  const res = await fetch(`${API_BASE}/api/memory/store`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value, namespace }),
  });
  return res.json();
}

export function createWebSocket(onEvent: (event: string, data: unknown) => void): WebSocket {
  const ws = new WebSocket(WS_URL);
  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      onEvent(msg.event, msg.data);
    } catch {}
  };
  ws.onclose = () => {
    setTimeout(() => createWebSocket(onEvent), 3000);
  };
  return ws;
}
