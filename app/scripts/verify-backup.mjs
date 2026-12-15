#!/usr/bin/env node
// Checks prebuilt native projects for the backup and network rules (app-runtime design 9).
//
//   node scripts/verify-backup.mjs [--dev] [--android <android dir>] [--ios <ios dir>]
//
// Android (`<dir>/app/src/main`): the application element has `android:allowBackup="false"`, its
// `android:dataExtractionRules` and `android:fullBackupContent` name files under `res/xml`, and those
// files exclude the database directory, the classic `databases/` domain and the secure-store
// preferences (data extraction rules in both `cloud-backup` and `device-transfer`).
// `android:usesCleartextTraffic="true"` is a failure unless `--dev`.
//
// iOS (`<dir>/<App>/Info.plist`): `NSAllowsArbitraryLoads`, `NSAllowsArbitraryLoadsInWebContent` and
// any `NSExceptionAllowsInsecureHTTPLoads` (inside `NSExceptionDomains`) set to true are always a
// failure, and `NSAllowsLocalNetworking` is a failure unless `--dev`.
//
// Exit codes: 0 all checks pass, 1 at least one check failed (each printed to stderr), 2 usage error.
// The iOS backup flag itself is set at run time and is read back on the simulator, not here.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REQUIRED_EXCLUDES = [
  { domain: 'database', path: '.', label: 'the database domain (path ".")' },
  { domain: 'file', path: 'SQLite', label: 'the SQLite directory (domain "file", path "SQLite")' },
  {
    domain: 'sharedpref',
    path: 'SecureStore.xml',
    label: 'the SecureStore preferences (domain "sharedpref", path "SecureStore.xml")',
  },
];

// App Transport Security keys that weaken TLS requirements. Never acceptable, dev build or not.
// NSExceptionAllowsInsecureHTTPLoads only appears inside an NSExceptionDomains entry.
const INSECURE_ATS_KEYS = [
  'NSAllowsArbitraryLoads',
  'NSAllowsArbitraryLoadsInWebContent',
  'NSExceptionAllowsInsecureHTTPLoads',
];

function stripComments(xml) {
  return xml.replace(/<!--[\s\S]*?-->/g, '');
}

function attr(tag, name) {
  const match = new RegExp(`(?:^|\\s)${name.replace(':', '\\:')}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match ? match[1] : undefined;
}

function excludesIn(section) {
  const found = [];
  for (const match of section.matchAll(/<exclude\b([^>]*?)\/?>/g)) {
    found.push({ domain: attr(match[1], 'domain'), path: attr(match[1], 'path') });
  }
  return found;
}

function missingExcludes(section) {
  const found = excludesIn(section);
  return REQUIRED_EXCLUDES.filter(
    (need) => !found.some((e) => e.domain === need.domain && e.path === need.path),
  );
}

function sectionOf(xml, name) {
  const match = new RegExp(`<${name}\\b[^>]*?>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? match[1] : '';
}

function readOptional(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** @returns {string[]} the failed checks, empty when the Android project is fine */
export function verifyAndroid(androidDir, { dev = false } = {}) {
  const problems = [];
  const main = path.join(androidDir, 'app/src/main');
  const manifestText = readOptional(path.join(main, 'AndroidManifest.xml'));
  if (manifestText === undefined) {
    return [`android: no manifest at ${path.join(main, 'AndroidManifest.xml')}`];
  }
  const manifest = stripComments(manifestText);
  const application = /<application\b[^>]*>/.exec(manifest);
  if (!application) return ['android: the manifest has no application element'];
  const tag = application[0];

  if (attr(tag, 'android:allowBackup') !== 'false') {
    problems.push('android: the application element does not set android:allowBackup="false"');
  }
  if (!dev && attr(tag, 'android:usesCleartextTraffic') === 'true') {
    problems.push('android: usesCleartextTraffic is set outside a dev build');
  }

  const rules = [
    {
      attribute: 'android:dataExtractionRules',
      root: 'data-extraction-rules',
      sections: ['cloud-backup', 'device-transfer'],
    },
    { attribute: 'android:fullBackupContent', root: 'full-backup-content', sections: [null] },
  ];
  for (const rule of rules) {
    const value = attr(tag, rule.attribute);
    const ref = value && /^@xml\/([A-Za-z0-9_]+)$/.exec(value);
    if (!ref) {
      problems.push(
        `android: ${rule.attribute} does not name an @xml file (found ${value ?? 'none'})`,
      );
      continue;
    }
    const file = path.join(main, 'res/xml', `${ref[1]}.xml`);
    const textRaw = readOptional(file);
    if (textRaw === undefined) {
      problems.push(`android: ${rule.attribute} names ${value}, but ${file} does not exist`);
      continue;
    }
    const text = stripComments(textRaw);
    if (!new RegExp(`<${rule.root}\\b`).test(text)) {
      problems.push(`android: ${file} has no <${rule.root}> element`);
      continue;
    }
    for (const section of rule.sections) {
      const body = section === null ? text : sectionOf(text, section);
      for (const need of missingExcludes(body)) {
        const where = section === null ? ref[1] : `${ref[1]} (${section})`;
        problems.push(`android: ${where} does not exclude ${need.label}`);
      }
    }
  }
  return problems;
}

function infoPlistsUnder(iosDir) {
  const found = [];
  const entries = fs.existsSync(iosDir) ? fs.readdirSync(iosDir, { withFileTypes: true }) : [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'Pods' || entry.name === 'build') continue;
    const file = path.join(iosDir, entry.name, 'Info.plist');
    if (fs.existsSync(file)) found.push(file);
  }
  return found;
}

/** @returns {string[]} the failed checks, empty when the iOS project is fine */
export function verifyIos(iosDir, { dev = false } = {}) {
  const plists = infoPlistsUnder(iosDir);
  if (plists.length === 0) return [`ios: no Info.plist found under ${iosDir}`];
  const problems = [];
  for (const file of plists) {
    const text = stripComments(fs.readFileSync(file, 'utf8'));
    for (const key of INSECURE_ATS_KEYS) {
      if (new RegExp(`<key>${key}</key>\\s*<true\\s*/>`).test(text)) {
        problems.push(`ios: ${file} sets ${key}`);
      }
    }
    if (!dev && /<key>NSAllowsLocalNetworking<\/key>/.test(text)) {
      problems.push(`ios: ${file} has NSAllowsLocalNetworking outside a dev build`);
    }
  }
  return problems;
}

function usage(message) {
  process.stderr.write(
    `${message}\nusage: verify-backup.mjs [--dev] [--android <dir>] [--ios <dir>]\n`,
  );
  process.exit(2);
}

function main(argv) {
  let dev = false;
  let androidDir;
  let iosDir;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dev') dev = true;
    else if (arg === '--android' || arg === '--ios') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) usage(`${arg} needs a directory`);
      if (arg === '--android') androidDir = value;
      else iosDir = value;
      i += 1;
    } else usage(`unknown argument ${arg}`);
  }
  if (!androidDir && !iosDir) usage('give at least one of --android and --ios');

  const problems = [
    ...(androidDir ? verifyAndroid(androidDir, { dev }) : []),
    ...(iosDir ? verifyIos(iosDir, { dev }) : []),
  ];
  if (problems.length > 0) {
    process.stderr.write(`${problems.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write('verify-backup: ok\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
