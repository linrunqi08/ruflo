'use client';

import { useState, useRef, useEffect } from 'react';
import { MessageBubble } from './MessageBubble';
import type { Message } from '@/lib/api';

interface ChatPanelProps {
  messages: Message[];
  isLoading: boolean;
  onSend: (content: string) => void;
  onClear: () => void;
  cwd: string;
  onCwdChange: (cwd: string) => void;
}

export function ChatPanel({ messages, isLoading, onSend, onClear, cwd, onCwdChange }: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [showCwd, setShowCwd] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    onSend(input.trim());
    setInput('');
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-surface-border">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-gray-300">Chat</h2>
          {cwd && (
            <span className="text-xs text-accent-purple bg-accent-purple/10 px-2 py-0.5 rounded font-mono truncate max-w-[200px]" title={cwd}>
              {cwd.split('/').slice(-2).join('/')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowCwd(!showCwd)} className="text-xs text-gray-500 hover:text-gray-300 transition-colors" title="Set working directory">
            cwd
          </button>
          <button onClick={onClear} className="text-xs text-gray-500 hover:text-gray-300 transition-colors">
            Clear
          </button>
        </div>
      </div>
      {showCwd && (
        <div className="px-4 py-2 border-b border-surface-border bg-surface-light/50">
          <div className="flex gap-2">
            <input
              type="text"
              value={cwd}
              onChange={(e) => onCwdChange(e.target.value)}
              placeholder="/path/to/your/project"
              className="flex-1 bg-surface border border-surface-border rounded px-3 py-1.5 text-xs text-gray-200 font-mono placeholder-gray-600 focus:outline-none focus:border-accent-blue/50"
            />
            <button
              onClick={() => { onCwdChange(''); setShowCwd(false); }}
              className="text-xs px-2 py-1 text-gray-500 hover:text-gray-300"
            >
              Reset
            </button>
          </div>
          <p className="text-xs text-gray-600 mt-1">Claude will read/write files relative to this directory</p>
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 scrollbar-thin">
        {messages.length === 0 && (
          <div className="flex items-center justify-center h-full">
            <div className="text-center text-gray-500">
              <p className="text-lg mb-2">Ruflo Multi-Agent System</p>
              <p className="text-sm">Send a message to start. Agents will collaborate to help you.</p>
            </div>
          </div>
        )}
        {messages.map((msg, i) => (
          <MessageBubble key={i} message={msg} />
        ))}
        {isLoading && (
          <div className="flex justify-start mb-3">
            <div className="bg-surface-light rounded-lg px-4 py-2">
              <div className="flex gap-1">
                <span className="w-2 h-2 bg-accent-blue rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="w-2 h-2 bg-accent-blue rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="w-2 h-2 bg-accent-blue rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      <form onSubmit={handleSubmit} className="p-4 border-t border-surface-border">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Type a message..."
            className="flex-1 bg-surface-light border border-surface-border rounded-lg px-4 py-2 text-sm text-gray-200 placeholder-gray-500 focus:outline-none focus:border-accent-blue/50"
            disabled={isLoading}
          />
          <button
            type="submit"
            disabled={isLoading || !input.trim()}
            className="px-4 py-2 bg-accent-blue/20 border border-accent-blue/30 text-accent-blue rounded-lg text-sm font-medium hover:bg-accent-blue/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
