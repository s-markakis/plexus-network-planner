// node-pty ships a `spawn-helper` binary in its macOS prebuilds, but npm/CI
// extraction can drop the executable bit — then pty.fork() fails at runtime
// with "posix_spawnp failed". Restore +x on any darwin prebuild helper so dev
// installs, CI and the packaged app all have a working PTY. No-op elsewhere
// (Linux builds node-pty from source with the bit set; Windows needs none).
import { chmodSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const arch of ['darwin-arm64', 'darwin-x64']) {
  const helper = join(root, 'node_modules', 'node-pty', 'prebuilds', arch, 'spawn-helper');
  if (existsSync(helper)) {
    try { chmodSync(helper, 0o755); } catch (e) { console.warn('fix-pty-perms:', arch, e.message); }
  }
}
