import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

interface DepCheck {
  name: string;
  command: string;
  args: string[];
  extract: (stdout: string) => string;
}

const REQUIRED_DEPS: DepCheck[] = [
  {
    name: 'ffmpeg',
    command: 'ffmpeg',
    args: ['-version'],
    extract: (s) => s.split('\n')[0] ?? 'unknown',
  },
  {
    name: 'ffprobe',
    command: 'ffprobe',
    args: ['-version'],
    extract: (s) => s.split('\n')[0] ?? 'unknown',
  },
  {
    name: 'exiftool',
    command: 'exiftool',
    args: ['-ver'],
    extract: (s) => s.trim(),
  },
];

const OPTIONAL_DEPS: DepCheck[] = [
  {
    name: 'ImageMagick 7 (magick)',
    command: 'magick',
    args: ['-version'],
    extract: (s) => s.split('\n')[0] ?? 'unknown',
  },
];

async function check(dep: DepCheck): Promise<{ found: boolean; version: string }> {
  try {
    const { stdout } = await exec(dep.command, dep.args);
    return { found: true, version: dep.extract(stdout) };
  } catch {
    return { found: false, version: 'not found' };
  }
}

async function main() {
  console.log('Checking system dependencies...\n');

  let allGood = true;

  console.log('Required:');
  for (const dep of REQUIRED_DEPS) {
    const result = await check(dep);
    const icon = result.found ? 'OK' : 'MISSING';
    console.log(`  [${icon}] ${dep.name}: ${result.version}`);
    if (!result.found) allGood = false;
  }

  console.log('\nOptional:');
  for (const dep of OPTIONAL_DEPS) {
    const result = await check(dep);
    const icon = result.found ? 'OK' : 'MISSING';
    console.log(`  [${icon}] ${dep.name}: ${result.version}`);
  }

  if (!allGood) {
    console.log('\nSome required dependencies are missing. Install them before proceeding.');
    process.exit(1);
  }
  console.log('\nAll required dependencies found.');
}

main();
