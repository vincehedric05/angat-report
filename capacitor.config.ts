import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.angat.report',
  appName: 'Angat Report',
  webDir: 'www',
  plugins: {
    // show staff alerts also while the app is open
    PushNotifications: { presentationOptions: ['alert', 'sound'] },
  },
};

export default config;
