# Ruflo Web UI — Multi-Agent Orchestration Dashboard

Real-time web interface for Ruflo's multi-agent coordination, powered by Claude CLI + MCP tools.

## Quick Start

```bash
# One-click startup (from project root)
bash scripts/start.sh

# Stop all services
bash scripts/stop.sh
```

Frontend: http://localhost:3001  
Backend: http://localhost:3002

## Prerequisites

- **Node.js** >= 18
- **npm** (comes with Node)
- **pnpm** (for compiling Ruflo CLI monorepo, auto-installed if missing)
- **claude** CLI (`/usr/local/bin/claude` or `@ali/claude-code`) with pipe mode support (`claude -p`)

## Architecture

```
Browser (:3001)              Backend (:3002)                 Ruflo MCP Server (stdio)
┌────────────────┐   SSE    ┌──────────────────────┐        ┌───────────────────┐
│  Next.js UI    │◄────────►│  Express + WebSocket  │        │ @claude-flow/cli  │
│  - Chat panel  │          │                      │        │ 99 MCP Tools:     │
│  - Agent panel │          │  claude -p            │◄──────►│  swarm_init       │
│  - Tool calls  │          │    --mcp-config       │ stdio  │  agent_spawn      │
│  - Memory view │          │    --output-format    │ jsonrpc│  memory_store     │
│  - Topology    │          │      stream-json      │        │  memory_search    │
│                │          │                      │        │  task_create      │
└────────────────┘          └──────────────────────┘        └───────────────────┘
```

## Two Orchestration Modes

### 1. Pipeline Mode (Fixed Workflow)

Hardcoded sequential pipeline with feedback loop:

```
researcher → coder → reviewer → coder-revision → tester → coordinator
```

- Manually spawn agents (researcher, coder, reviewer, tester)
- Each agent has strict non-overlapping responsibilities
- Reviewer feedback flows back to coder for revision before testing

### 2. Coordinator Mode (Intelligent Decision Loop)

A coordinator agent dynamically decides the workflow:

```
┌─────────────┐     JSON decision     ┌──────────────┐
│ Coordinator │ ──────────────────→   │   Backend     │
│ (claude -p) │                       │ Parse JSON    │
│             │ ←──────────────────── │ Execute agent │
│ Analyze     │   agent output        │ (claude -p    │
│ Decide next │                       │  + MCP tools) │
└─────────────┘                       └──────────────┘
```

- Coordinator analyzes the task and dispatches agents one at a time
- After each agent completes, coordinator reviews output and decides next step
- If reviewer finds issues → coordinator sends coder back with feedback
- If code is good → coordinator dispatches tester
- Maximum 10 rounds, then coordinator synthesizes final output

## Manual Setup (if not using start.sh)

### 1. Compile Ruflo CLI (first time only)

```bash
cd v3
pnpm install
pnpm -r build
```

### 2. Install backend dependencies

```bash
cd scripts
npm install
```

### 3. Install frontend dependencies

```bash
cd frontend
npm install
```

### 4. Start backend

```bash
cd scripts
npx tsx start-server.ts
```

### 5. Start frontend

```bash
cd frontend
npx next dev -p 3001
```

## File Structure

```
scripts/
├── start.sh              # One-click startup
├── stop.sh               # Stop all services
├── start-server.ts       # Express backend (orchestration engine)
├── ruflo-mcp.json        # MCP server config (points to local CLI)
├── package.json          # Backend dependencies
└── README.md             # This file

frontend/
├── src/
│   ├── app/
│   │   ├── page.tsx      # Main layout (chat + agent panel)
│   │   ├── layout.tsx    # Root layout
│   │   └── globals.css   # Tailwind + dark theme
│   ├── components/
│   │   ├── ChatPanel.tsx     # Chat input/output
│   │   ├── MessageBubble.tsx # Message rendering (user/agent/tool)
│   │   ├── AgentPanel.tsx    # Agent management + mode selector
│   │   ├── ToolCallCard.tsx  # MCP tool call visualization
│   │   ├── SwarmView.tsx     # Topology visualization
│   │   └── MemorySearch.tsx  # Memory search interface
│   ├── hooks/
│   │   ├── useChat.ts    # Chat SSE stream handling
│   │   └── useSwarm.ts   # WebSocket swarm state
│   └── lib/
│       └── api.ts        # API client + types
├── package.json
├── tailwind.config.js
└── next.config.js
```

## Configuration

### MCP Config (`scripts/ruflo-mcp.json`)

Points to the locally compiled Ruflo CLI for stdio MCP transport:

```json
{
  "mcpServers": {
    "ruflo": {
      "command": "node",
      "args": ["<project>/v3/@claude-flow/cli/bin/cli.js", "mcp", "start"]
    }
  }
}
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CLAUDE_FLOW_MCP_PORT` | `3002` | Backend port |
| `NEXT_PUBLIC_API_URL` | `http://localhost:3002` | Frontend → backend URL |
| `NEXT_PUBLIC_WS_URL` | `ws://localhost:3002/ws` | WebSocket URL |

## Known Issues

- Ruflo CLI's `statfsSync` requires Node.js >= 19.6. The `swarm init` CLI command fails but the orchestration still works (MCP tools are accessed by claude directly).
- MCP server connection may show "failed" if the CLI has build issues, but the core orchestration flow (coordinator decisions + agent execution) works independently.
