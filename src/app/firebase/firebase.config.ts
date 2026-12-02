/** true = eigenes Test-Projekt, false = gemeinsames Projekt (Abgabe). */
const USE_OWN_PROJECT = false;

/** Gemeinsames Projekt aus firebasedata.json. */
const sharedConfig = {
    apiKey: 'AIzaSyBjOdTyfdiL9JX2lepSTmV56-c7Fn1_yfY',
    authDomain: 'hschat-31800.firebaseapp.com',
    projectId: 'hschat-31800',
    storageBucket: 'hschat-31800.firebasestorage.app',
    messagingSenderId: '825046035556',
    appId: '1:825046035556:web:4096e52e8d3d506f550371',
};

/** Eigenes Test-Projekt: Werte aus der Firebase-Konsole. */
const ownConfig = {
  apiKey: "AIzaSyD6achqnmkXxPqHLXVFSCR74Du-_xpfVA8",
  authDomain: "tapwar-test-b59d3.firebaseapp.com",
  projectId: "tapwar-test-b59d3",
  storageBucket: "tapwar-test-b59d3.firebasestorage.app",
  messagingSenderId: "697936089306",
  appId: "1:697936089306:web:1ec13d5306ab2c98c1d5e3"
};

export const firebaseConfig = USE_OWN_PROJECT ? ownConfig : sharedConfig;

/**
 * Standard-Raumcode zum Testen: room_<deine Benutzerkennung>.
 * TODO: "mmustermann" durch deine Kennung ersetzen.
 */
export const DEFAULT_ROOM = 'room_nambrosi';