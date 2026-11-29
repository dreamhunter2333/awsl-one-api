# AWSL One API Frontend

Modern React + Vite + TypeScript frontend for AWSL One API management platform.

## Features

- Modern React 19 with TypeScript
- Vite for fast development and building
- Tailwind CSS for styling
- shadcn/ui components
- TanStack Query for data fetching
- Zustand for state management
- React Router for routing
- Full CRUD operations for channels, tokens, and pricing
- Dark mode support

## Development

```bash
# Install dependencies
pnpm install

# Start frontend development server against the local Worker
VITE_API_BASE_URL=http://localhost:8787 pnpm dev

# Build for production
pnpm build

# Preview production build
pnpm preview
```

Run these commands from `frontend/`. Start the backend separately with `pnpm dev` from the repository root after configuring `wrangler.toml`; use the port printed by Wrangler in `VITE_API_BASE_URL`. The Vite development server does not proxy API routes automatically.

## Project Structure

```
src/
├── api/              # API client
├── components/       # React components
│   ├── layout/       # Layout components
│   └── ui/           # UI components (shadcn/ui)
├── lib/              # Utility functions
├── pages/            # Page components
├── store/            # Zustand stores
├── types/            # TypeScript types
├── App.tsx           # Main app component
├── main.tsx          # Entry point
└── index.css         # Global styles
```

## Environment Variables

By default, the frontend communicates with the backend API at the same origin. Set `VITE_API_BASE_URL` only when a separate API origin is needed; never put admin tokens or provider keys in build-time variables.

## Features

- **Dashboard**: Overview and quick start guide
- **API Test**: Test API endpoints with custom requests
- **Channels**: Manage OpenAI, Azure OpenAI, and Claude channels
- **Tokens**: Create and manage API tokens with quota limits
- **Pricing**: Configure model pricing multipliers
- **Database**: Initialize database tables

## Building

```bash
pnpm build
```

The build runs TypeScript checks and writes static assets to `../public`, which Cloudflare Workers serves. See the [architecture and request flow](../README.md#系统架构) and [test guide](../tests/README.md).
