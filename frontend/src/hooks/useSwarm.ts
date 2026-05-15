'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { createWebSocket, type AgentState, type SwarmState } from '@/lib/api';

interface SwarmEvent {
  event: string;
  data: unknown;
  timestamp: string;
}

export function useSwarm() {
  const [swarm, setSwarm] = useState<SwarmState>({
    active: false,
    topology: 'hierarchical',
    maxAgents: 8,
    strategy: 'specialized',
    orchestrationMode: 'pipeline',
    agents: [],
  });
  const [events, setEvents] = useState<SwarmEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const ws = createWebSocket((event, data) => {
      setEvents((prev) => [...prev.slice(-100), { event, data, timestamp: new Date().toISOString() }]);

      switch (event) {
        case 'connected':
          setConnected(true);
          if (data && typeof data === 'object' && 'swarm' in data) {
            setSwarm(data.swarm as SwarmState);
          }
          break;
        case 'swarm_init':
          setSwarm((prev) => ({ ...prev, active: true, ...(data as object) }));
          break;
        case 'swarm_stop':
          setSwarm((prev) => ({ ...prev, active: false, agents: [] }));
          break;
        case 'agent_spawn':
          setSwarm((prev) => ({ ...prev, agents: [...prev.agents, data as AgentState] }));
          break;
        case 'agent_update': {
          const updated = data as AgentState;
          setSwarm((prev) => ({
            ...prev,
            agents: prev.agents.map((a) => (a.id === updated.id ? updated : a)),
          }));
          break;
        }
        case 'agent_terminate': {
          const terminated = data as { id: string };
          setSwarm((prev) => ({
            ...prev,
            agents: prev.agents.map((a) =>
              a.id === terminated.id ? { ...a, status: 'terminated' as const } : a,
            ),
          }));
          break;
        }
      }
    });

    wsRef.current = ws;
    ws.onopen = () => setConnected(true);
    ws.onclose = () => setConnected(false);

    return () => { ws.close(); };
  }, []);

  const clearEvents = useCallback(() => setEvents([]), []);

  return { swarm, setSwarm, events, connected, clearEvents };
}
