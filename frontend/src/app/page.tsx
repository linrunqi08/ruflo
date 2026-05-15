'use client';

import { useState } from 'react';
import { ChatPanel } from '@/components/ChatPanel';
import { AgentPanel } from '@/components/AgentPanel';
import { SwarmView } from '@/components/SwarmView';
import { MemorySearch } from '@/components/MemorySearch';
import { useChat } from '@/hooks/useChat';
import { useSwarm } from '@/hooks/useSwarm';

type RightTab = 'agents' | 'topology' | 'memory';

export default function Home() {
  const { messages, isLoading, sendMessage, clearMessages, cwd, setCwd, mcpConnected } = useChat();
  const { swarm, setSwarm, events, connected } = useSwarm();
  const [rightTab, setRightTab] = useState<RightTab>('agents');

  return (
    <div className="h-screen flex flex-col">
      {/* Top Bar */}
      <header className="flex items-center justify-between px-4 py-2 border-b border-surface-border bg-surface-light">
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-bold text-gray-200">Ruflo</h1>
          <span className="text-xs text-gray-500">Multi-Agent Orchestration</span>
        </div>
        <div className="flex items-center gap-3">
          <span className={`flex items-center gap-1 text-xs ${connected ? 'text-accent-green' : 'text-accent-red'}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-accent-green' : 'bg-accent-red'}`} />
            {connected ? 'Connected' : 'Disconnected'}
          </span>
          {mcpConnected && (
            <span className="text-xs text-accent-purple">MCP Active</span>
          )}
          {swarm.active && (
            <span className={`text-xs ${swarm.orchestrationMode === 'coordinator' ? 'text-yellow-500' : 'text-accent-blue'}`}>
              {swarm.orchestrationMode === 'coordinator'
                ? 'Coordinator Mode'
                : `${swarm.topology} · ${swarm.agents.filter((a) => a.status !== 'terminated').length} agents`}
            </span>
          )}
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left: Chat */}
        <div className="flex-[7] border-r border-surface-border">
          <ChatPanel messages={messages} isLoading={isLoading} onSend={sendMessage} onClear={clearMessages} cwd={cwd} onCwdChange={setCwd} />
        </div>

        {/* Right: Agent Panel */}
        <div className="flex-[3] flex flex-col min-w-[300px]">
          {/* Tabs */}
          <div className="flex border-b border-surface-border">
            {(['agents', 'topology', 'memory'] as RightTab[]).map((tab) => (
              <button
                key={tab}
                onClick={() => setRightTab(tab)}
                className={`flex-1 px-3 py-2 text-xs font-medium capitalize transition-colors ${
                  rightTab === tab
                    ? 'text-accent-blue border-b-2 border-accent-blue'
                    : 'text-gray-500 hover:text-gray-300'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* Tab Content */}
          <div className="flex-1 overflow-hidden">
            {rightTab === 'agents' && (
              <AgentPanel swarm={swarm} connected={connected} mcpConnected={mcpConnected} events={events} onSwarmChange={setSwarm} />
            )}
            {rightTab === 'topology' && <SwarmView swarm={swarm} />}
            {rightTab === 'memory' && <MemorySearch />}
          </div>
        </div>
      </div>
    </div>
  );
}
