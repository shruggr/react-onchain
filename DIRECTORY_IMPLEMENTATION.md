# Ordfs Directory Inscription Implementation

## Summary

Implemented support for `ordfs/dir` directory inscriptions as an alternative deployment mode for react-onchain. This allows files to maintain their original directory structure and relative paths, with the ordfs server handling path resolution.

## Implementation Overview

### Changes Made

#### 1. Configuration
- **File**: [src/core/orchestration/orchestration.types.ts](src/core/orchestration/orchestration.types.ts#L40-L42)
- Added `useDirectoryInscription?: boolean` flag to `DeploymentConfig`

#### 2. Directory Module (New)
Created new domain module at `src/core/directory/`:

**[src/core/directory/types.ts](src/core/directory/types.ts)**
- `DirectoryNode`: Represents directory tree structure
- `DirectoryInscriptionResult`: Result of directory inscription

**[src/core/directory/builder.ts](src/core/directory/builder.ts)**
- `buildDirectoryTree()`: Organizes inscribed files into directory tree
- `getDirectoriesBottomUp()`: Returns directories in bottom-up order (deepest first)
- `createDirectoryMap()`: Creates JSON map for `ordfs/dir` inscription

**[src/core/directory/inscriber.ts](src/core/directory/inscriber.ts)**
- `inscribeDirectoryStructure()`: Main function to inscribe all directories
- `inscribeRootDirectory()`: Inscribes root as 1-sat ordinal chain
- `inscribeIntermediateDirectory()`: Inscribes subdirectories as B:// protocol

#### 3. Orchestrator Changes
**File**: [src/core/orchestration/orchestrator.ts](src/core/orchestration/orchestrator.ts)

**Wave Structure** (Lines 228-256):
- Directory mode: All files inscribed in single wave (no dependency order needed)
- Flat mode: Original multi-wave dependency-aware inscription

**Entry Point Creation** (Lines 329-394):
- Directory mode: Creates directory structure after all files inscribed
- Flat mode: Original HTML ordinal chain

#### 4. CLI Integration
**File**: [src/cli/commands/deploy/index.ts](src/cli/commands/deploy/index.ts)
- Added `--directory` flag (Line 83)
- Pass flag to deployment config (Line 196)

## How It Works

### Flat Mode (Current/Default)
1. Analyze build directory → identify file dependencies
2. Inscribe files in dependency waves (rewrite URLs to `/content/<outpoint>`)
3. Inscribe HTML as 1-sat ordinal chain (special handling)
4. Entry point: `/content/<html_outpoint>`

### Directory Mode (New)
1. Analyze build directory (dependencies ignored)
2. **Wave 1**: Inscribe ALL files in parallel (including HTML, no rewriting)
3. **Wave 2**: Build and inscribe directory structure bottom-up:
   - For each directory level, create JSON map: `{ "filename": "txid_vout" }`
   - Inscribe subdirectories first (B:// protocol)
   - Inscribe root directory last (1-sat ordinal chain)
4. Entry point: `/content/<root_dir_outpoint>`

### Directory Structure Example

For a build with:
```
index.html
favicon.ico
assets/main.js
assets/styles/main.css
```

Creates 3 directory inscriptions:

**Root directory** (1-sat ordinal):
```json
{
  "index.html": "abc_0",
  "favicon.ico": "def_0",
  "assets": "ghi_0"
}
```

**assets/** directory (B://):
```json
{
  "main.js": "jkl_0",
  "styles": "mno_0"
}
```

**assets/styles/** directory (B://):
```json
{
  "main.css": "pqr_0"
}
```

Server resolves `/content/<root>/assets/styles/main.css`:
1. Read root → lookup "assets" → get `ghi_0`
2. Read `ghi_0` → lookup "styles" → get `mno_0`
3. Read `mno_0` → lookup "main.css" → get `pqr_0`
4. Return `pqr_0` content

## Usage

```bash
# Deploy with directory structure
npx react-onchain deploy --directory

# Or with other flags
npx react-onchain deploy \
  --directory \
  --build-dir ./dist \
  --version-tag "1.0.0" \
  --version-description "Initial release"
```

## Key Technical Details

### No URL Rewriting
- In directory mode, files are **not rewritten**
- Original relative paths preserved (e.g., `./assets/main.js`)
- Server handles path resolution via directory inscriptions

### Inscription Order
- Files inscribed first (all in parallel)
- Directories inscribed bottom-up (children before parents)
- Root directory inscribed last

### Protocol Usage
- Root directory: 1-sat ordinal chain (supports :-1 resolution)
- Intermediate directories: B:// protocol
- All files: B:// protocol (including index.html)

### Content Type
- All directory inscriptions use content type: `ordfs/dir`

## TODO / Future Work

1. **Build and test**: Run `npm install && npm run build` to verify TypeScript compilation
2. **Chunking integration**: Large files (>5MB) currently bypass directory structure. Need to integrate with directory mode when new chunking approach is ready.
3. **Directory chain updates**: Implement `sendOrdinals` for updating root directory chain on subsequent deployments (currently creates new ordinal each time)
4. **Testing**: Add comprehensive tests for directory builder and inscriber
5. **Documentation**: Update README.md with directory mode usage

## Files Modified

- `src/core/orchestration/orchestration.types.ts` - Added config flag
- `src/core/orchestration/orchestrator.ts` - Added directory mode logic
- `src/cli/commands/deploy/index.ts` - Added CLI flag

## Files Created

- `src/core/directory/types.ts`
- `src/core/directory/builder.ts`
- `src/core/directory/inscriber.ts`
- `src/core/directory/index.ts`
- `DIRECTORY_IMPLEMENTATION.md` (this file)

## Notes

- Backward compatible: Flat mode remains default
- No changes to existing rewriting logic
- Directory mode and flat mode are mutually exclusive
- Versioning system works with both modes
