'use client';

import { useState, useCallback, useRef } from 'react';
import { streamChat, type Message, type ChatEvent, type ToolCall } from '@/lib/api';

export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [cwd, setCwd] = useState('');
  const [mcpConnected, setMcpConnected] = useState(false);
  const abortRef = useRef(false);
  const toolCallsRef = useRef<Map<string, ToolCall>>(new Map());

  const sendMessage = useCallback(async (content: string) => {
    const userMsg: Message = { role: 'user', content, timestamp: new Date().toISOString() };
    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);
    abortRef.current = false;
    toolCallsRef.current.clear();

    const history = [...messages, userMsg].map((m) => ({
      role: m.role === 'agent' || m.role === 'tool' || m.role === 'orchestration' ? 'assistant' : m.role,
      content: m.content,
    }));

    try {
      for await (const event of streamChat(history, cwd || undefined)) {
        if (abortRef.current) break;
        handleEvent(event);
      }
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Error: ${error}`, timestamp: new Date().toISOString() },
      ]);
    } finally {
      setIsLoading(false);
    }
  }, [messages, cwd]);

  const handleEvent = useCallback((event: ChatEvent) => {
    switch (event.type) {
      case 'text_delta':
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant') {
            const updated = [...prev];
            updated[updated.length - 1] = { ...last, content: event.text || '' };
            return updated;
          }
          return [...prev, { role: 'assistant', content: event.text || '', timestamp: new Date().toISOString() }];
        });
        break;

      case 'orchestration_start':
        setMessages((prev) => [
          ...prev,
          {
            role: 'orchestration',
            content: `Orchestrating ${event.agents.join(', ')} agents (${event.topology} topology)`,
            timestamp: new Date().toISOString(),
          },
        ]);
        break;

      case 'orchestration_step':
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'orchestration') {
            const updated = [...prev];
            updated[updated.length - 1] = {
              ...last,
              content: last.content + `\n${event.step}: ${event.result.slice(0, 200)}`,
            };
            return updated;
          }
          return prev;
        });
        break;

      case 'level_start':
        setMessages((prev) => [
          ...prev,
          {
            role: 'orchestration',
            content: `Level ${event.level}: Running ${event.agents.join(' + ')} in parallel`,
            timestamp: new Date().toISOString(),
          },
        ]);
        break;

      case 'agent_start':
        setMessages((prev) => [
          ...prev,
          {
            role: 'agent',
            content: '',
            agentName: event.agent,
            timestamp: new Date().toISOString(),
            toolCalls: [],
          },
        ]);
        break;

      case 'agent_delta':
        setMessages((prev) => {
          const updated = [...prev];
          for (let i = updated.length - 1; i >= 0; i--) {
            if (updated[i].role === 'agent' && updated[i].agentName === event.agent) {
              updated[i] = { ...updated[i], content: event.text || '' };
              return updated;
            }
          }
          return updated;
        });
        break;

      case 'agent_complete':
        setMessages((prev) => {
          const updated = [...prev];
          for (let i = updated.length - 1; i >= 0; i--) {
            if (updated[i].role === 'agent' && updated[i].agentName === event.agent) {
              updated[i] = { ...updated[i], duration: event.duration };
              return updated;
            }
          }
          return updated;
        });
        break;

      case 'tool_call': {
        const tc: ToolCall = {
          id: event.toolUseId,
          tool: event.tool,
          agent: event.agent,
          input: event.input,
          status: 'calling',
        };
        toolCallsRef.current.set(event.toolUseId, tc);

        setMessages((prev) => {
          const updated = [...prev];
          for (let i = updated.length - 1; i >= 0; i--) {
            if (updated[i].role === 'agent' && updated[i].agentName === event.agent) {
              const calls = [...(updated[i].toolCalls || []), tc];
              updated[i] = { ...updated[i], toolCalls: calls };
              return updated;
            }
          }
          return updated;
        });
        break;
      }

      case 'tool_result': {
        const existing = toolCallsRef.current.get(event.toolUseId);
        if (existing) {
          existing.output = event.output;
          existing.status = 'done';
        }

        setMessages((prev) => {
          const updated = [...prev];
          for (let i = updated.length - 1; i >= 0; i--) {
            if (updated[i].role === 'agent' && updated[i].agentName === event.agent) {
              const calls = (updated[i].toolCalls || []).map((tc) =>
                tc.id === event.toolUseId ? { ...tc, output: event.output, status: 'done' as const } : tc,
              );
              updated[i] = { ...updated[i], toolCalls: calls };
              return updated;
            }
          }
          return updated;
        });
        break;
      }

      case 'system_init':
        if (event.mcp_connected) setMcpConnected(true);
        break;

      case 'agent_error':
        setMessages((prev) => {
          const updated = [...prev];
          for (let i = updated.length - 1; i >= 0; i--) {
            if (updated[i].role === 'agent' && updated[i].agentName === event.agent) {
              updated[i] = { ...updated[i], content: `Error: ${event.error}` };
              return updated;
            }
          }
          return updated;
        });
        break;

      case 'error':
        setMessages((prev) => [
          ...prev,
          { role: 'assistant', content: `Error: ${event.error}`, timestamp: new Date().toISOString() },
        ]);
        break;
    }
  }, []);

  const clearMessages = useCallback(() => {
    setMessages([]);
    toolCallsRef.current.clear();
    setMcpConnected(false);
  }, []);

  return { messages, isLoading, sendMessage, clearMessages, cwd, setCwd, mcpConnected };
}
