import withNoTelemetry from '../../plugins/with-no-telemetry';
import { makeProject, read, runPlugins } from './plugin-fixture';

const BACKEND = 'com.google.android.datatransport.runtime.backends.TransportBackendDiscovery';

describe('the no-telemetry plugin', () => {
  it('removes the datatransport backend service from the merged manifest and declares the tools namespace', async () => {
    const project = makeProject();
    await runPlugins(project, (config) => withNoTelemetry(config));
    const manifest = read(project.manifestPath);
    expect(manifest).toContain('xmlns:tools="http://schemas.android.com/tools"');
    expect(manifest).toMatch(
      new RegExp(`<service[^>]*android:name="${BACKEND}"[^>]*tools:node="remove"`),
    );
  });

  it('is idempotent', async () => {
    const project = makeProject();
    await runPlugins(project, (config) => withNoTelemetry(config));
    const once = read(project.manifestPath);
    await runPlugins(project, (config) => withNoTelemetry(withNoTelemetry(config)));
    expect(read(project.manifestPath)).toBe(once);
    expect(once.match(new RegExp(BACKEND, 'g'))).toHaveLength(1);
  });
});
