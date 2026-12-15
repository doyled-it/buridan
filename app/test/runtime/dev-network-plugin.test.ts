import withDevNetwork from '../../plugins/with-dev-network';
import { makeProject, read, runPlugins } from './plugin-fixture';

const ORIGINAL = process.env.BURIDAN_DEV_RELAY;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.BURIDAN_DEV_RELAY;
  else process.env.BURIDAN_DEV_RELAY = ORIGINAL;
});

describe('the dev-network plugin', () => {
  it('with BURIDAN_DEV_RELAY=1 the iOS Info.plist gets the local-network ATS exception and the Android manifest gets usesCleartextTraffic', async () => {
    process.env.BURIDAN_DEV_RELAY = '1';
    const project = makeProject();
    await runPlugins(project, (config) => withDevNetwork(config));

    const plist = read(project.plistPath);
    expect(plist).toContain('<key>NSAppTransportSecurity</key>');
    expect(plist).toMatch(/<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);
    // The narrow exception only: never the blanket one.
    expect(plist).not.toContain('NSAllowsArbitraryLoads');
    expect(plist).toContain('<key>CFBundleName</key>');
    expect(read(project.manifestPath)).toContain('android:usesCleartextTraffic="true"');
  });

  it('without the variable neither is present', async () => {
    delete process.env.BURIDAN_DEV_RELAY;
    const project = makeProject();
    await runPlugins(project, (config) => withDevNetwork(config));
    expect(read(project.plistPath)).not.toContain('NSAppTransportSecurity');
    expect(read(project.plistPath)).not.toContain('NSAllowsLocalNetworking');
    expect(read(project.manifestPath)).not.toContain('usesCleartextTraffic');
  });

  it.each(['0', '', 'true', 'yes'])('BURIDAN_DEV_RELAY=%j does not enable it', async (value) => {
    process.env.BURIDAN_DEV_RELAY = value;
    const project = makeProject();
    await runPlugins(project, (config) => withDevNetwork(config));
    expect(read(project.plistPath)).not.toContain('NSAllowsLocalNetworking');
    expect(read(project.manifestPath)).not.toContain('usesCleartextTraffic');
  });

  it('is idempotent with the variable set', async () => {
    process.env.BURIDAN_DEV_RELAY = '1';
    const project = makeProject();
    await runPlugins(project, (config) => withDevNetwork(config));
    const plist = read(project.plistPath);
    const manifest = read(project.manifestPath);
    await runPlugins(project, (config) => withDevNetwork(withDevNetwork(config)));
    expect(read(project.plistPath)).toBe(plist);
    expect(read(project.manifestPath)).toBe(manifest);
    expect(manifest.match(/usesCleartextTraffic/g)).toHaveLength(1);
  });

  it('a later prebuild without the variable removes what a dev prebuild left behind', async () => {
    process.env.BURIDAN_DEV_RELAY = '1';
    const project = makeProject();
    await runPlugins(project, (config) => withDevNetwork(config));
    delete process.env.BURIDAN_DEV_RELAY;
    await runPlugins(project, (config) => withDevNetwork(config));
    expect(read(project.plistPath)).not.toContain('NSAllowsLocalNetworking');
    expect(read(project.plistPath)).not.toContain('NSAppTransportSecurity');
    expect(read(project.manifestPath)).not.toContain('usesCleartextTraffic');
  });
});
