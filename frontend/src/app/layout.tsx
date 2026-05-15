import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Ruflo - Multi-Agent Coordination',
  description: 'Interactive Chat UI for Ruflo multi-agent system',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-surface">{children}</body>
    </html>
  );
}
