import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

function resolveAppDataDir() {
  if (process.env.MERIDIAN_DATA_DIR) {
    return path.resolve(process.env.MERIDIAN_DATA_DIR);
  }
  const home = os.homedir();
  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'meridian-git-explorer');
    case 'win32':
      return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'meridian-git-explorer');
    default:
      return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'meridian-git-explorer');
  }
}

export const DATA_DIR = resolveAppDataDir();
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const CLONES_DIR = path.join(DATA_DIR, 'clones');
export const DEMO_DIR = path.join(DATA_DIR, 'demo-repo');
export const STATE_FILE = path.join(DATA_DIR, 'state.json');
export const VAULT_FILE = path.join(DATA_DIR, 'vault.enc.json');
export const VAULT_KEY_FILE = path.join(DATA_DIR, 'vault.key');

export const HOST = process.env.MERIDIAN_HOST || '127.0.0.1';
export const PORT = Number(process.env.MERIDIAN_PORT || 4377);
export const APP_VERSION = '1.0.0';
export const APP_NAME = 'Meridian';

export const DEFAULT_BRANCH_CATEGORIES = [
  { id: 'main', label: 'Main', color: '#22C55E', pattern: '^(main|master|trunk|default)$' },
  { id: 'develop', label: 'Develop', color: '#06B6D4', pattern: '^(dev|develop|development|integration)$' },
  { id: 'release', label: 'Release', color: '#A855F7', pattern: '^(release|rel|rc)[/_-]' },
  { id: 'hotfix', label: 'Hotfix', color: '#EF4444', pattern: '^(hotfix|hf|patch|sec|security)[/_-]' },
  { id: 'bugfix', label: 'Bugfix', color: '#F59E0B', pattern: '^(fix|bugfix|bug)[/_-]' },
  { id: 'feature', label: 'Feature', color: '#6366F1', pattern: '^(feat|feature|enh|chore|docs|refactor|test)[/_-]' },
  { id: 'other', label: 'Other', color: '#94A3B8', pattern: '.*' }
];

export const MAX_COMMITS_DEFAULT = 250000;
export const MAX_DIFF_BYTES = 2 * 1024 * 1024;
export const MAX_FILE_BYTES = 1 * 1024 * 1024;
export const GIT_COMMAND_TIMEOUT_MS = 120000;
