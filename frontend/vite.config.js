import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  if (command !== 'build') return {};
  const { VITE_API_URL: origin } = loadEnv(mode, process.cwd());
  if (!origin || !/^https:\/\/[a-z0-9.-]+$/.test(origin) || new URL(origin).origin !== origin) {
    throw new Error('Set VITE_API_URL to the HTTPS API origin without a path or trailing slash.');
  }
  return {
    plugins: [{
      name: 'atlas-api-policy',
      transformIndexHtml() {
        return [{
          tag: 'meta', injectTo: 'head-prepend',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: "default-src 'self'; script-src 'self'; connect-src " + origin +
              "; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'"
          }
        }];
      }
    }]
  };
});
