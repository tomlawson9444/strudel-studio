import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * @strudel/web is a self-contained bundle. @strudel/soundfonts (the General MIDI orchestra:
 * strings, brass, choir…) normally imports its own @strudel/core and @strudel/webaudio, which
 * would start a second audio engine. Point those imports at the bundle so there is only one.
 */
const oneStrudel = (): Plugin => ({
  name: 'one-strudel',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    if (importer && /[\\/]@strudel[\\/]soundfonts[\\/]/.test(importer) && (source === '@strudel/core' || source === '@strudel/webaudio')) {
      return this.resolve('@strudel/web', importer, { ...options, skipSelf: true });
    }
    return null;
  },
});

export default defineConfig({
  plugins: [oneStrudel(), react()],
  // Keep soundfonts out of dependency pre-bundling so the rule above applies to it.
  optimizeDeps: { exclude: ['@strudel/soundfonts'], include: ['@strudel/soundfonts > sfumato'] },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
