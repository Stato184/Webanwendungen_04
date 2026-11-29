import { initializeApp } from 'firebase/app';
import { getAuth, indexedDBLocalPersistence, initializeAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { firebaseConfig } from './firebase.config';

export const app = initializeApp(firebaseConfig);

function createAuth() {
  try {
    return initializeAuth(app, { persistence: indexedDBLocalPersistence });
  } catch {
    // bereits initialisiert (z. B. nach Hot Reload)
    return getAuth(app);
  }
}

export const auth = createAuth();
export const db = getFirestore(app);