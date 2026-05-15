'use client';

import type { SwarmState } from '@/lib/api';

interface SwarmViewProps {
  swarm: SwarmState;
}

export function SwarmView({ swarm }: SwarmViewProps) {
  if (!swarm.active) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-gray-500">Swarm inactive</p>
      </div>
    );
  }

  const centerX = 150;
  const centerY = 100;
  const radius = 70;

  const nodes = swarm.agents.map((agent, i) => {
    const angle = (2 * Math.PI * i) / Math.max(swarm.agents.length, 1) - Math.PI / 2;
    return {
      ...agent,
      x: centerX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle),
    };
  });

  const statusColor = (status: string) => {
    switch (status) {
      case 'busy': return '#ff9e64';
      case 'idle': return '#9ece6a';
      default: return '#565f89';
    }
  };

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-gray-400">Topology: {swarm.topology}</span>
        <span className="text-xs text-gray-400">{swarm.agents.length} / {swarm.maxAgents}</span>
      </div>
      <svg viewBox="0 0 300 200" className="w-full h-40 bg-surface rounded border border-surface-border">
        {/* Queen node at center for hierarchical */}
        {swarm.topology === 'hierarchical' && (
          <>
            <circle cx={centerX} cy={centerY} r={8} fill="#bb9af7" opacity={0.8} />
            <text x={centerX} y={centerY + 20} textAnchor="middle" fill="#c0caf5" fontSize="8">
              queen
            </text>
            {nodes.map((node) => (
              <line
                key={`line-${node.id}`}
                x1={centerX}
                y1={centerY}
                x2={node.x}
                y2={node.y}
                stroke="#414868"
                strokeWidth="1"
                strokeDasharray="4 2"
              />
            ))}
          </>
        )}

        {/* Mesh connections */}
        {swarm.topology === 'mesh' &&
          nodes.map((a, i) =>
            nodes.slice(i + 1).map((b) => (
              <line key={`${a.id}-${b.id}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#414868" strokeWidth="0.5" />
            ))
          )}

        {/* Agent nodes */}
        {nodes.map((node) => (
          <g key={node.id}>
            <circle cx={node.x} cy={node.y} r={6} fill={statusColor(node.status)} opacity={0.9} />
            <text x={node.x} y={node.y + 14} textAnchor="middle" fill="#a9b1d6" fontSize="7">
              {node.name.split('-')[0]}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
