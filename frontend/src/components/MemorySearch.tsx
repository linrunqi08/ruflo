'use client';

import { useState } from 'react';
import { searchMemory } from '@/lib/api';

interface MemoryEntry {
  key: string;
  value: string;
  namespace: string;
  timestamp: string;
}

export function MemorySearch() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MemoryEntry[]>([]);
  const [loading, setLoading] = useState(false);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    try {
      const data = await searchMemory(query.trim());
      setResults(data.results || []);
    } catch {
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-4">
      <form onSubmit={handleSearch} className="flex gap-2 mb-3">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search memory..."
          className="flex-1 bg-surface border border-surface-border rounded px-3 py-1.5 text-xs text-gray-200 placeholder-gray-500 focus:outline-none focus:border-accent-blue/50"
        />
        <button
          type="submit"
          disabled={loading}
          className="px-3 py-1.5 bg-accent-purple/20 border border-accent-purple/30 text-accent-purple rounded text-xs hover:bg-accent-purple/30 disabled:opacity-50"
        >
          {loading ? '...' : 'Search'}
        </button>
      </form>

      {results.length > 0 ? (
        <div className="space-y-2">
          {results.map((entry, i) => (
            <div key={i} className="bg-surface border border-surface-border rounded p-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-mono text-accent-blue">{entry.key}</span>
                <span className="text-xs text-gray-500">{entry.namespace}</span>
              </div>
              <p className="text-xs text-gray-300 line-clamp-2">{entry.value}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-gray-500 text-center">
          {query ? 'No results found' : 'Search agent memory'}
        </p>
      )}
    </div>
  );
}
