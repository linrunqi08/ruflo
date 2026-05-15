'use client';

import type { Message } from '@/lib/api';
import { ToolCallCard } from './ToolCallCard';

const AGENT_COLORS: Record<string, { border: string; label: string; bg: string }> = {
  coder: { border: 'border-accent-green', label: 'text-accent-green', bg: 'bg-accent-green/5' },
  'coder-revision': { border: 'border-emerald-400', label: 'text-emerald-400', bg: 'bg-emerald-400/5' },
  reviewer: { border: 'border-accent-purple', label: 'text-accent-purple', bg: 'bg-accent-purple/5' },
  researcher: { border: 'border-accent-blue', label: 'text-accent-blue', bg: 'bg-accent-blue/5' },
  architect: { border: 'border-accent-orange', label: 'text-accent-orange', bg: 'bg-accent-orange/5' },
  tester: { border: 'border-accent-red', label: 'text-accent-red', bg: 'bg-accent-red/5' },
  coordinator: { border: 'border-yellow-500', label: 'text-yellow-500', bg: 'bg-yellow-500/5' },
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function MessageBubble({ message }: { message: Message }) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end mb-3">
        <div className="max-w-[70%] bg-accent-blue/20 border border-accent-blue/30 rounded-lg px-4 py-2">
          <p className="text-sm text-gray-200 whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  if (message.role === 'orchestration') {
    return (
      <div className="flex justify-center mb-3">
        <div className="max-w-[90%] bg-surface-light/30 border border-surface-border/50 rounded px-3 py-1.5">
          <pre className="text-xs text-gray-500 whitespace-pre-wrap font-mono">{message.content}</pre>
        </div>
      </div>
    );
  }

  if (message.role === 'agent') {
    const colors = AGENT_COLORS[message.agentName || ''] || { border: 'border-accent-orange', label: 'text-accent-orange', bg: 'bg-accent-orange/5' };
    const hasToolCalls = message.toolCalls && message.toolCalls.length > 0;

    return (
      <div className="flex justify-start mb-3">
        <div className={`max-w-[85%] ${colors.bg} border-l-2 ${colors.border} rounded-r-lg px-4 py-2`}>
          <div className="flex items-center gap-2 mb-1">
            <span className={`text-xs font-bold font-mono uppercase ${colors.label}`}>{message.agentName}</span>
            {message.duration !== undefined && message.duration > 0 && (
              <span className="text-xs text-gray-500">{formatDuration(message.duration)}</span>
            )}
            {hasToolCalls && (
              <span className="text-xs text-gray-600">{message.toolCalls!.length} tool calls</span>
            )}
          </div>

          {hasToolCalls && (
            <div className="mb-2">
              {message.toolCalls!.map((tc) => (
                <ToolCallCard key={tc.id} toolCall={tc} />
              ))}
            </div>
          )}

          {message.content && (
            <pre className="text-sm text-gray-300 whitespace-pre-wrap font-mono overflow-x-auto">{message.content}</pre>
          )}

          {!message.content && !hasToolCalls && (
            <div className="flex gap-1 py-1">
              <span className="w-1.5 h-1.5 bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
              <span className="w-1.5 h-1.5 bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
              <span className="w-1.5 h-1.5 bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
            </div>
          )}
        </div>
      </div>
    );
  }

  // Assistant message
  return (
    <div className="flex justify-start mb-3">
      <div className="max-w-[80%] bg-surface-light rounded-lg px-4 py-2">
        <p className="text-sm text-gray-200 whitespace-pre-wrap">{message.content || '...'}</p>
      </div>
    </div>
  );
}
