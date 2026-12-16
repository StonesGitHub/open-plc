import { defineConfig } from '@playwright/test'
process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',')
export default defineConfig({
  testDir: 'e2e',
  timeout: 35000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:4197',
    viewport: { width: 1366, height: 830 },
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node server/main.ts --production',
      env: {
        PORT: '4197',
        PLC_DATA_DIR: '.data/ui-' + Date.now(),
        PLC_MODEL_URL: '',
        PLC_MQTT_URL: '',
        PLC_BRIDGE_URL: '',
        PLC_SIL_URL: '',
        PLC_LAB_ENABLED: '',
      },
      url: 'http://127.0.0.1:4197/api/status',
      reuseExistingServer: false,
    },
    {
      command: 'node scripts/demo-lab.ts',
      env: { OPENPLC_DEMO_PORT: '4198' },
      url: 'http://127.0.0.1:4198/api/status',
      reuseExistingServer: false,
    },
  ],
})
