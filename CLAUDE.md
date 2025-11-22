# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository Overview

`react-onchain` is a CLI tool and TypeScript library for deploying React applications to the BSV blockchain using 1Sat Ordinals. It analyzes build outputs, resolves dependencies, inscribes files to the blockchain, and rewrites references to use on-chain content URLs.

## Common Development Commands

### Build & Development
```bash
npm install              # Install dependencies
npm run build            # Compile TypeScript to dist/
npm run dev              # Watch mode (tsc --watch)
```

### Code Quality
```bash
npm run lint             # ESLint + Prettier (auto-fix)
npm run format           # Format with Prettier
npm run format:check     # Check formatting
```

### Testing
```bash
npm test                 # Run analyzer tests
npm run test:sw-local    # Test service worker locally
```

### Running CLI (Development)
```bash
node dist/cli/cli.js deploy    # Run deploy command
npm run start                  # Alternative entry point
```

## Architecture

### Domain-Driven Modular Design

The codebase follows a domain-driven architecture with clear separation of concerns:

```
src/
├── core/                   # Business logic domains
│   ├── analysis/           # Build analysis & dependency graphs
│   ├── caching/            # File caching & reuse detection
│   ├── chunking/           # Large file chunking (>900KB)
│   ├── inscription/        # Parallel blockchain inscription
│   ├── orchestration/      # Wave-based deployment coordination
│   ├── rewriting/          # URL rewriting (HTML/CSS/JS/SVG/JSON)
│   ├── versioning/         # On-chain version management
│   ├── html/               # HTML entry point inscription (1-sat ordinal chain)
│   └── service-worker/     # Service worker generation for chunked files
├── lib/                    # Configuration & service abstractions
│   ├── config.ts           # Environment config
│   └── service-providers/  # Pluggable indexer implementations
├── cli/                    # Command-line interface
│   ├── cli.ts              # Entry point
│   └── commands/           # Command implementations (deploy, inscribe, version, manifest)
└── utils/                  # Shared utilities (constants, errors, retry logic)
```

### Key Architectural Patterns

#### 1. Wave-Based Parallel Inscription

Files are inscribed in dependency-aware "waves" for maximum parallelization:

- **Wave 0**: Files with NO dependencies (all inscribed in parallel)
- **Wave 1**: Files depending ONLY on Wave 0 (inscribed after Wave 0 completes)
- **Wave N**: Files depending on earlier waves

See [orchestration/jobBuilder.ts](src/core/orchestration/jobBuilder.ts) for implementation.

#### 2. Exact Fee Calculation with UTXO Splitting

Inscription uses a 3-phase process to eliminate change outputs and prevent double-spends:

1. **Phase 1**: Build placeholder transactions to calculate exact fees
2. **Phase 2**: Create ONE split transaction with perfectly-sized UTXOs
3. **Phase 3**: Build and broadcast inscription transactions using pre-allocated UTXOs

See [inscription/parallelInscriber.ts](src/core/inscription/parallelInscriber.ts) for details.

#### 3. Service Provider Abstraction

Indexers are pluggable via the `IndexerService` abstract class:

- **Interface**: [lib/service-providers/IndexerService.ts](src/lib/service-providers/IndexerService.ts)
- **Implementation**: [lib/service-providers/gorilla-pool/indexer.ts](src/lib/service-providers/gorilla-pool/indexer.ts)

Contributors can add new indexers by implementing this interface.

#### 4. Domain Barrel Exports

Each domain exports a clean public API via `index.ts` files:

```typescript
// Example: src/core/analysis/index.ts
export { analyzeBuildDirectory, buildDependencyGraph } from './analyzer.js';
export type { FileReference, DependencyNode } from './analyzer.types.js';
```

Main library exports are in [src/index.ts](src/index.ts).

### File Chunking & Service Workers

Files larger than 900KB are automatically chunked and served via a generated service worker:

- **Chunker**: [core/chunking/chunker.ts](src/core/chunking/chunker.ts)
- **Service Worker Generator**: [core/service-worker/generator.ts](src/core/service-worker/generator.ts)
- **Stream Assembly**: [core/service-worker/StreamAssembler.ts](src/core/service-worker/StreamAssembler.ts)

### Versioning System

Deployments are versioned using on-chain metadata inscriptions:

- **First deployment**: Creates versioning origin inscription with metadata
- **Subsequent deployments**: Spends previous inscription, adds new version to chain
- **Version redirect**: Auto-injected script that resolves `?version=X.Y.Z` URL parameters

See [core/versioning/](src/core/versioning/) for implementation.

### URL Rewriting

All file references are rewritten to use on-chain content URLs:

- **HTML**: [core/rewriting/htmlRewriter.ts](src/core/rewriting/htmlRewriter.ts)
- **CSS**: [core/rewriting/cssRewriter.ts](src/core/rewriting/cssRewriter.ts)
- **JavaScript**: [core/rewriting/jsRewriter.ts](src/core/rewriting/jsRewriter.ts)
- **SVG**: [core/rewriting/svgRewriter.ts](src/core/rewriting/svgRewriter.ts)
- **JSON**: [core/rewriting/jsonRewriter.ts](src/core/rewriting/jsonRewriter.ts)

Templates for injected scripts are in [core/rewriting/templates/](src/core/rewriting/templates/).

## Configuration & Environment

Configuration is loaded from `.env` files and environment variables:

- **Payment credentials**: `REACT_ONCHAIN_PAYMENT_KEY` or `REACT_ONCHAIN_PAYMENT_WIF`
- **Indexer URLs**: `ORDINAL_INDEXER_URL`, `ORDINAL_CONTENT_URL`
- **Transaction settings**: `SATS_PER_KB` (default: 100)
- **Versioning**: `APP_NAME`, `VERSION_TAG`, `VERSION_DESCRIPTION`, `VERSIONING_ORIGIN_INSCRIPTION`
- **Build settings**: `BUILD_DIR`, `MANIFEST_FILE`, `DRY_RUN`

See [lib/config.ts](src/lib/config.ts) for complete configuration.

The `.env` file is automatically created after first deployment and contains sensitive keys (gitignored).

## Constants & Defaults

Key constants are defined in [utils/constants.ts](src/utils/constants.ts):

- `DEFAULT_SATS_PER_KB`: 100
- `INSCRIPTION_OUTPUT_SATS`: 1 (for 1Sat Ordinals)
- `DEFAULT_CHUNK_SIZE`: 900KB
- `RETRY_MAX_ATTEMPTS`: 5
- `MANIFEST_FILENAME`: `deployment-manifest.json`

## Testing Guidelines

- Tests are in [src/tests/](src/tests/)
- Build before testing: `npm run build`
- Tests use Node's built-in test runner (`node --test`)
- Test service workers locally with dedicated test app structure

## Build Process

The build script performs these steps:

1. Compile TypeScript (`tsc`)
2. Create template directory: `dist/core/rewriting/templates/`
3. Copy template files:
   - `versionRedirect.template.js`
   - `basePathFix.template.js`
   - `webpackPublicPathFix.template.js`
4. Run linter and formatter

Templates must be copied because they're loaded at runtime and are not TypeScript files.

## CLI Commands

The CLI is built with [commander.js](https://github.com/tj/commander.js):

- `deploy`: Deploy entire React application
- `inscribe <file>`: Inscribe single file (supports B:// and 1Sat protocols)
- `version:history`: View on-chain version history
- `version:info <version>`: Get specific version details
- `version:summary`: Get versioning inscription info
- `manifest:history`: View local deployment history

Command implementations are in [src/cli/commands/](src/cli/commands/).

## Key Dependencies

- **@bsv/sdk**: BSV blockchain SDK for transaction building
- **js-1sat-ord**: 1Sat Ordinals inscription library (bundled as tarball)
- **commander**: CLI framework
- **@inquirer/prompts**: Interactive CLI prompts
- **axios**: HTTP client for indexer APIs
- **chalk**: Terminal styling
- **ora**: Terminal spinners
- **dotenv**: Environment configuration

## Important Implementation Details

### Transaction Building

- Uses `@bsv/sdk` for transaction construction
- All transactions use P2PKH outputs
- Inscription outputs are 1 satoshi (1Sat Ordinals standard)
- Change outputs are eliminated via exact fee calculation

### Error Handling & Retries

Retry logic is in [utils/retry.ts](src/utils/retry.ts):

- Exponential backoff (initial: 1000ms, max: 30000ms)
- Max 5 retry attempts
- Only retries on network/broadcast errors
- Uses same raw transaction hex on retry (never rebuilds)

### Manifest Files

Deployment manifests track:

- All inscribed files with outpoints and URLs
- Total costs, sizes, file counts
- Version information
- Complete deployment history (appended on each deployment)

Format is defined in [orchestration.types.ts](src/core/orchestration/orchestration.types.ts).

## Common Patterns

### Domain Module Structure

Each domain follows this pattern:

```
domain-name/
├── index.ts              # Public API exports
├── domain-name.types.ts  # TypeScript types
├── mainLogic.ts          # Core implementation
└── utils.ts              # Domain-specific utilities (optional)
```

### Type Co-location

Types are co-located with their domain in `.types.ts` files, making dependencies clear.

### Barrel Exports

All public APIs use barrel exports (`index.ts`) to provide clean import paths:

```typescript
// Good
import { deployToChain } from 'react-onchain';

// Avoid
import { deployToChain } from 'react-onchain/dist/core/orchestration/orchestrator.js';
```
