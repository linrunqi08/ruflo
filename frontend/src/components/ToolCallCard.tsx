'use client';

import { useState } from 'react';
import type { ToolCall } from '@/lib/api';

const TOOL_ICONS: Record<string, string> = {
  swarm_init: '🌐',
  swarm_status: '📊',
  swarm_shutdown: '🛑',
  agent_spawn: '🤖',
  agent_execute: '⚡',
  agent_status: '📋',
  agent_list: '📋',
  agent_terminate: '❌',
  memory_store: '💾',
  memory_search: '🔍',
  memory_retrieve: '📥',
  memory_list: '📂',
  task_create: '📝',
  task_complete: '✅',
  task_status: '📋',
  hooks_route: '🔀',
  hive_mind_init: '🐝',
};

function getToolIcon(tool: string): string {
  return TOOL_ICONS[tool] || '🔧';
}

function formatInput(input: Record<string, unknown>): string {
  const entries = Object.entries(input).filter(([, v]) => v !== undefined && v !== null);
  if (entries.length === 0) return '';
  return entries
    .map(([k, v]) => {
      const val = typeof v === 'string' ? v : JSON.stringify(v);
      return `${k}: ${val.length > 80 ? val.slice(0, 80) + '...' : val}`;
    })
    .join('\n');
}

export function ToolCallCard({ toolCall }: { toolCall: ToolCall }) {
  const [expanded, setExpanded] = useState(false);
  const isDone = toolCall.status === 'done';
  const inputText = formatInput(toolCall.input);

  return (
    <div
      className={`my-1.5 rounded border text-xs font-mono cursor-pointer transition-colors ${
        isDone
          ? 'bg-surface/50 border-surface-border/50 hover:border-surface-border'
          : 'bg-accent-blue/5 border-accent-blue/20 animate-pulse'
      }`}
      onClick={() => setExpanded(!expanded)}
    >
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <span>{getToolIcon(toolCall.tool)}</span>
        <span className={isDone ? 'text-gray-400' : 'text-accent-blue'}>{toolCall.tool}</span>
        {isDone ? (
          <span className="text-accent-green ml-auto">✓</span>
        ) : (
          <span className="text-accent-blue ml-auto">...</span>
        )}
      </div>

      {expanded && (
        <div className="px-2.5 pb-2 border-t border-surface-border/30">
          {inputText && (
            <div className="mt-1.5">
              <span className="text-gray-500">Input:</span>
              <pre className="text-gray-400 whitespace-pre-wrap mt-0.5">{inputText}</pre>
            </div>
          )}
          {toolCall.output && (
            <div className="mt-1.5">
              <span className="text-gray-500">Output:</span>
              <pre className="text-accent-green/80 whitespace-pre-wrap mt-0.5 max-h-32 overflow-y-auto">
                {toolCall.output.length > 500 ? toolCall.output.slice(0, 500) + '...' : toolCall.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
