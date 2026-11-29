import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // Reverse-Domain, nur Kleinbuchstaben; frei wählbar, aber nach der Veröffentlichung nicht mehr änderbar
  appId: 'com.nambrosi.tapwar',
  appName: 'Tap War',
  // TODO: Projektname anpassen. Der Ordner entsteht nach "ng build" unter dist/<projektname>/browser
  webDir: 'dist/webanwendungen_04/browser',
  backgroundColor: '#14141c',
};

export default config;