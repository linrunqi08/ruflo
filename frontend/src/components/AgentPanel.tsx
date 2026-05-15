'use client';

import { useState } from 'react';
import { spawnAgent, initSwarm, stopSwarm, deleteAgent, type AgentState, type SwarmState, type OrchestrationMode } from '@/lib/api';

const STATUS_COLORS = {
  idle: 'bg-accent-green',
  busy: 'bg-accent-orange animate-pulse',
  terminated: 'bg-gray-600',
};

const AGENT_TYPES = ['researcher', 'coder', 'reviewer', 'tester'];

interface AgentPanelProps {
  swarm: SwarmState;
  connected: boolean;
  mcpConnected: boolean;
  events: { event: string; data: unknown; timestamp: string }[];
  onSwarmChange: (swarm: SwarmState) => void;
}

export function AgentPanel({ swarm, connected, mcpConnected, events, onSwarmChange }: AgentPanelProps) {
  const [showEvents, setShowEvents] = useState(false);
  const [pendingMode, setPendingMode] = useState<OrchestrationMode>('pipeline');

  const handleInitSwarm = async () => {
    const result = await initSwarm('hierarchical', 8, 'specialized', pendingMode);
    onSwarmChange(result);
  };

  const handleStopSwarm = async () => {
    await stopSwarm();
    onSwarmChange({ active: false, topology: 'hierarchical', maxAgents: 8, strategy: 'specialized', orchestrationMode: 'pipeline', agents: [] });
  };

  const handleSpawnAgent = async (type: string) => {
    const agent = await spawnAgent(`${type}-${Date.now()}`, type);
    onSwarmChange({ ...swarm, agents: [...swarm.agents, agent] });
  };

  const handleDeleteAgent = async (id: string) => {
    await deleteAgent(id);
    onSwarmChange({
      ...swarm,
      agents: swarm.agents.map((a) => (a.id === id ? { ...a, status: 'terminated' as const } : a)),
    });
  };

  const activeAgents = swarm.agents.filter((a) => a.status !== 'terminated');
  const busyAgents = swarm.agents.filter((a) => a.status === 'busy');
  const isCoordinator = swarm.orchestrationMode === 'coordinator';

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-surface-border">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-gray-300">Agents</h2>
          <span className={`w-2 h-2 rounded-full ${connected ? 'bg-accent-green' : 'bg-accent-red'}`} title={connected ? 'WebSocket connected' : 'Disconnected'} />
          {mcpConnected && (
            <span className="text-xs text-accent-purple bg-accent-purple/10 px-1.5 py-0.5 rounded" title="Ruflo MCP tools available">MCP</span>
          )}
        </div>
        <button
          onClick={() => setShowEvents(!showEvents)}
          className="text-xs px-2 py-1 text-gray-400 hover:text-gray-200 border border-surface-border rounded"
        >
          {showEvents ? 'Agents' : 'Events'}
        </button>
      </div>

      {/* Swarm Controls */}
      <div className="px-4 py-3 border-b border-surface-border">
        {/* Mode selector — only show when swarm is NOT active */}
        {!swarm.active && (
          <div className="flex items-center gap-1 mb-3">
            <button
              onClick={() => setPendingMode('pipeline')}
              className={`flex-1 text-xs px-2 py-1.5 rounded-l border transition-colors ${
                pendingMode === 'pipeline'
                  ? 'bg-accent-blue/20 text-accent-blue border-accent-blue/40'
                  : 'bg-surface text-gray-500 border-surface-border hover:text-gray-300'
              }`}
            >
              Pipeline
            </button>
            <button
              onClick={() => setPendingMode('coordinator')}
              className={`flex-1 text-xs px-2 py-1.5 rounded-r border transition-colors ${
                pendingMode === 'coordinator'
                  ? 'bg-yellow-500/20 text-yellow-500 border-yellow-500/40'
                  : 'bg-surface text-gray-500 border-surface-border hover:text-gray-300'
              }`}
            >
              Coordinator
            </button>
          </div>
        )}

        {/* Active mode badge when swarm is running */}
        {swarm.active && (
          <div className="flex items-center gap-2 mb-2">
            <span className={`text-xs px-2 py-0.5 rounded ${
              isCoordinator
                ? 'bg-yellow-500/20 text-yellow-500 border border-yellow-500/30'
                : 'bg-accent-blue/20 text-accent-blue border border-accent-blue/30'
            }`}>
              {isCoordinator ? 'Coordinator Mode' : 'Pipeline Mode'}
            </span>
          </div>
        )}

        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400">
              {swarm.active
                ? isCoordinator
                  ? 'Coordinator decides the workflow'
                  : `${swarm.topology} · ${activeAgents.length} agents${busyAgents.length > 0 ? ` · ${busyAgents.length} busy` : ''}`
                : 'Swarm inactive'}
            </span>
          </div>
          {swarm.active ? (
            <button onClick={handleStopSwarm} className="text-xs px-2 py-1 bg-accent-red/20 text-accent-red border border-accent-red/30 rounded hover:bg-accent-red/30">
              Stop
            </button>
          ) : (
            <button onClick={handleInitSwarm} className="text-xs px-2 py-1 bg-accent-green/20 text-accent-green border border-accent-green/30 rounded hover:bg-accent-green/30">
              Start Swarm
            </button>
          )}
        </div>

        {/* Agent spawn buttons — only in pipeline mode */}
        {swarm.active && !isCoordinator && (
          <div className="flex gap-1 flex-wrap">
            {AGENT_TYPES.map((type) => (
              <button
                key={type}
                onClick={() => handleSpawnAgent(type)}
                className="text-xs px-2 py-1 bg-surface border border-surface-border rounded text-gray-400 hover:text-gray-200 hover:border-accent-blue/30 transition-colors"
              >
                + {type}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Info banner */}
      {swarm.active && (
        <div className="px-4 py-2 bg-accent-blue/5 border-b border-surface-border">
          <p className="text-xs text-gray-500">
            {isCoordinator
              ? 'Coordinator mode — one intelligent agent decides the workflow, spawns tools, and handles review loops autonomously.'
              : activeAgents.length > 0
                ? 'Pipeline mode — agents execute in order: researcher → coder → reviewer → revision → tester → coordinator.'
                : 'Spawn agents to build your pipeline, then send a message to start.'}
          </p>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 scrollbar-thin">
        {showEvents ? (
          <EventList events={events} />
        ) : (
          <AgentList agents={swarm.agents} onDelete={handleDeleteAgent} />
        )}
      </div>
    </div>
  );
}

function AgentList({ agents, onDelete }: { agents: AgentState[]; onDelete: (id: string) => void }) {
  if (agents.length === 0) {
    return <p className="text-xs text-gray-500 text-center mt-8">No active agents. Start a swarm and add agents.</p>;
  }

  return (
    <div className="space-y-2">
      {agents.map((agent) => (
        <div key={agent.id} className={`bg-surface border border-surface-border rounded-lg p-3 ${agent.status === 'terminated' ? 'opacity-40' : ''}`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${STATUS_COLORS[agent.status]}`} />
              <span className="text-sm text-gray-200 font-mono">{agent.type}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">{agent.status}</span>
              {agent.status !== 'terminated' && (
                <button onClick={() => onDelete(agent.id)} className="text-xs text-gray-600 hover:text-accent-red">×</button>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function EventList({ events }: { events: { event: string; data: unknown; timestamp: string }[] }) {
  if (events.length === 0) {
    return <p className="text-xs text-gray-500 text-center mt-8">No events yet.</p>;
  }

  return (
    <div className="space-y-1">
      {events.slice(-50).reverse().map((evt, i) => (
        <div key={i} className="text-xs font-mono">
          <span className="text-gray-500">{new Date(evt.timestamp).toLocaleTimeString()}</span>{' '}
          <span className="text-accent-blue">{evt.event}</span>
        </div>
      ))}
    </div>
  );
}
