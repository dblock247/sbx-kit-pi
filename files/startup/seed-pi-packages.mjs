import {
  existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const [profile, defaultsPath] = process.argv.slice(2);
const stamp = join(profile, '.sandbox-pi-packages-seeded');
if (existsSync(stamp)) process.exit(0);

const settingsPath = realpathSync(join(profile, 'settings.json'));
const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
const { packages: defaults } = JSON.parse(readFileSync(defaultsPath, 'utf8'));
if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
    ('packages' in settings && !Array.isArray(settings.packages))) {
  throw new Error('Pi kit: expected settings.json to contain an object with an optional packages array');
}

function npmName(entry) {
  const source = typeof entry === 'string' ? entry : entry?.source;
  return typeof source === 'string'
    ? /^npm:((?:@[\w.-]+\/)?[\w.-]+)(?:@[^\s]+)?$/.exec(source)?.[1]
    : undefined;
}

const packages = settings.packages ?? [];
const configured = new Set(packages.map(npmName));
const missing = defaults.filter((source) => !configured.has(npmName(source)));

if (missing.length > 0) {
  // Replace the actual file atomically, preserving any profile symlink and file permissions.
  const staging = mkdtempSync(join(dirname(settingsPath), '.pi-settings-'));
  try {
    const next = join(staging, 'settings.json');
    writeFileSync(next, JSON.stringify({ ...settings, packages: [...packages, ...missing] }, null, 2) + '\n', {
      mode: statSync(settingsPath).mode & 0o777,
    });
    renameSync(next, settingsPath);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// Do not add an intentionally removed package on the next sandbox creation.
writeFileSync(stamp, '', { mode: 0o600, flag: 'wx' });
