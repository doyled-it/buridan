import withDevNetwork from '../../plugins/with-dev-network';
import withNoBackup from '../../plugins/with-no-backup';
import {
  childProcess,
  fs,
  makeProject,
  nodeBinary,
  path,
  read,
  runPlugins,
  type Project,
} from './plugin-fixture';

declare const __dirname: string;

const SCRIPT = path.join(__dirname, '../../scripts/verify-backup.mjs');
const ORIGINAL = process.env.BURIDAN_DEV_RELAY;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.BURIDAN_DEV_RELAY;
  else process.env.BURIDAN_DEV_RELAY = ORIGINAL;
});

function verify(project: Project, extra: string[] = [], dirs = ['--android', '--ios']) {
  const args = [SCRIPT, ...extra];
  if (dirs.includes('--android')) args.push('--android', path.join(project.root, 'android'));
  if (dirs.includes('--ios')) args.push('--ios', path.join(project.root, 'ios'));
  const result = childProcess.spawnSync(nodeBinary, args, { encoding: 'utf8' });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

async function prebuilt(dev = false): Promise<Project> {
  if (dev) process.env.BURIDAN_DEV_RELAY = '1';
  else delete process.env.BURIDAN_DEV_RELAY;
  const project = makeProject();
  await runPlugins(project, (config) => withDevNetwork(withNoBackup(config)));
  return project;
}

function edit(file: string, from: string | RegExp, to: string): void {
  const before = read(file);
  const after = before.replace(from, to);
  expect(after).not.toBe(before);
  fs.writeFileSync(file, after);
}

const rulesFile = (project: Project, name: string) => path.join(project.xmlDir, name);

describe('verify-backup.mjs', () => {
  it('passes on the real output of the plugins for a release prebuild', async () => {
    const project = await prebuilt();
    const result = verify(project);
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
  });

  it('fails on a manifest lacking allowBackup="false"', async () => {
    const project = await prebuilt();
    edit(project.manifestPath, 'android:allowBackup="false"', 'android:allowBackup="true"');
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('allowBackup');
  });

  it('fails on a manifest with no allowBackup attribute at all', async () => {
    const project = await prebuilt();
    edit(project.manifestPath, ' android:allowBackup="false"', '');
    expect(verify(project).code).toBe(1);
  });

  it('fails when the manifest points at no extraction rules', async () => {
    const project = await prebuilt();
    edit(project.manifestPath, / android:dataExtractionRules="[^"]*"/, '');
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('dataExtractionRules');
  });

  it('fails when the extraction rules lack the database paths', async () => {
    const project = await prebuilt();
    fs.writeFileSync(
      rulesFile(project, 'buridan_data_extraction_rules.xml'),
      '<data-extraction-rules>\n  <cloud-backup>\n    <exclude domain="sharedpref" path="SecureStore.xml" />\n  </cloud-backup>\n  <device-transfer>\n    <exclude domain="sharedpref" path="SecureStore.xml" />\n  </device-transfer>\n</data-extraction-rules>\n',
    );
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('SQLite');
  });

  it('fails when only one of the two sections excludes the database', async () => {
    const project = await prebuilt();
    const file = rulesFile(project, 'buridan_data_extraction_rules.xml');
    const text = read(file);
    fs.writeFileSync(
      file,
      text.replace(/<device-transfer>[\s\S]*<\/device-transfer>/, '<device-transfer />'),
    );
    expect(verify(project).code).toBe(1);
  });

  it('does not count an exclude that sits inside an XML comment', async () => {
    const project = await prebuilt();
    const file = rulesFile(project, 'buridan_backup_rules.xml');
    fs.writeFileSync(
      file,
      '<full-backup-content>\n  <!-- <exclude domain="file" path="SQLite" /> -->\n  <exclude domain="database" path="." />\n  <exclude domain="sharedpref" path="SecureStore.xml" />\n</full-backup-content>\n',
    );
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('SQLite');
  });

  it('fails when the fullBackupContent file is missing', async () => {
    const project = await prebuilt();
    fs.rmSync(rulesFile(project, 'buridan_backup_rules.xml'));
    expect(verify(project).code).toBe(1);
  });

  it('fails when the secure-store preferences are not excluded', async () => {
    const project = await prebuilt();
    const file = rulesFile(project, 'buridan_backup_rules.xml');
    fs.writeFileSync(file, read(file).replace(/\s*<exclude domain="sharedpref"[^>]*>/, ''));
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('SecureStore');
  });

  it('fails a release manifest with usesCleartextTraffic', async () => {
    const project = await prebuilt();
    edit(
      project.manifestPath,
      '<application ',
      '<application android:usesCleartextTraffic="true" ',
    );
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('usesCleartextTraffic');
  });

  it('fails an iOS Info.plist with the dev ATS exception when this is not a dev build', async () => {
    const project = await prebuilt(true);
    const result = verify(project);
    expect(result.code).toBe(1);
    expect(result.err).toContain('NSAllowsLocalNetworking');
    expect(result.err).toContain('usesCleartextTraffic');
  });

  it('accepts the dev exceptions with --dev, and still demands the backup rules', async () => {
    const project = await prebuilt(true);
    expect(verify(project, ['--dev']).code).toBe(0);
    edit(project.manifestPath, 'android:allowBackup="false"', 'android:allowBackup="true"');
    expect(verify(project, ['--dev']).code).toBe(1);
  });

  it('always fails NSAllowsArbitraryLoads, dev build or not', async () => {
    const project = await prebuilt();
    edit(
      project.plistPath,
      '<dict>',
      '<dict>\n<key>NSAppTransportSecurity</key>\n<dict>\n<key>NSAllowsArbitraryLoads</key>\n<true/>\n</dict>',
    );
    for (const extra of [[], ['--dev']]) {
      const result = verify(project, extra);
      expect(result.code).toBe(1);
      expect(result.err).toContain('NSAllowsArbitraryLoads');
    }
  });

  it('fails an NSExceptionDomains entry that allows insecure HTTP loads', async () => {
    const project = await prebuilt();
    edit(
      project.plistPath,
      '<dict>',
      '<dict>\n<key>NSAppTransportSecurity</key>\n<dict>\n<key>NSExceptionDomains</key>\n<dict>\n<key>relay.example.com</key>\n<dict>\n<key>NSExceptionAllowsInsecureHTTPLoads</key>\n<true/>\n</dict>\n</dict>\n</dict>',
    );
    for (const extra of [[], ['--dev']]) {
      const result = verify(project, extra, ['--ios']);
      expect(result.code).toBe(1);
      expect(result.err).toContain('NSExceptionAllowsInsecureHTTPLoads');
    }
  });

  it('fails NSAllowsArbitraryLoadsInWebContent, dev build or not', async () => {
    const project = await prebuilt();
    edit(
      project.plistPath,
      '<dict>',
      '<dict>\n<key>NSAppTransportSecurity</key>\n<dict>\n<key>NSAllowsArbitraryLoadsInWebContent</key>\n<true/>\n</dict>',
    );
    for (const extra of [[], ['--dev']]) {
      const result = verify(project, extra, ['--ios']);
      expect(result.code).toBe(1);
      expect(result.err).toContain('NSAllowsArbitraryLoadsInWebContent');
    }
  });

  it('accepts the same ATS keys when they are false', async () => {
    const project = await prebuilt();
    edit(
      project.plistPath,
      '<dict>',
      '<dict>\n<key>NSAppTransportSecurity</key>\n<dict>\n<key>NSAllowsArbitraryLoadsInWebContent</key>\n<false/>\n<key>NSExceptionDomains</key>\n<dict>\n<key>relay.example.com</key>\n<dict>\n<key>NSExceptionAllowsInsecureHTTPLoads</key>\n<false/>\n</dict>\n</dict>\n</dict>',
    );
    expect(verify(project, [], ['--ios']).code).toBe(0);
  });

  it('checks only the directories it is given', async () => {
    const project = await prebuilt(true);
    expect(verify(project, [], ['--android']).code).toBe(1);
    expect(verify(project, ['--dev'], ['--ios']).code).toBe(0);
  });

  it('exits 2 for no directories or an unknown flag, and 1 for a missing manifest', async () => {
    const project = await prebuilt();
    expect(verify(project, [], []).code).toBe(2);
    expect(
      childProcess.spawnSync(nodeBinary, [SCRIPT, '--bogus'], { encoding: 'utf8' }).status,
    ).toBe(2);
    fs.rmSync(project.manifestPath);
    expect(verify(project, [], ['--android']).code).toBe(1);
  });
});
