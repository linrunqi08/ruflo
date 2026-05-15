#!/bin/bash
# Ruflo Web UI — Stop all services
echo "  Stopping Ruflo Web UI..."
lsof -ti:3002 2>/dev/null | xargs kill -9 2>/dev/null || true
lsof -ti:3001 2>/dev/null | xargs kill -9 2>/dev/null || true
echo "  Done."
