import { initializeApp } from 'firebase/app'
import { initializeFirestore } from 'firebase/firestore'
import { getAuth, GoogleAuthProvider } from 'firebase/auth'
import { getStorage } from 'firebase/storage'
import { getFunctions } from 'firebase/functions'

// Web config is public by design; access is enforced by security rules.
const app = initializeApp({
  apiKey: 'AIzaSyBg0fN2ORfCNfsi9AVa0fx90ZBQ2FAZ8Ag',
  authDomain: 'regal-park-crm.firebaseapp.com',
  projectId: 'regal-park-crm',
  storageBucket: 'regal-park-crm.firebasestorage.app',
  messagingSenderId: '804957731837',
  appId: '1:804957731837:web:2c568fd17404fb039fb794',
})

export { app }
export const db = initializeFirestore(app, { ignoreUndefinedProperties: true })
export const auth = getAuth(app)
export const googleProvider = new GoogleAuthProvider()
export const storage = getStorage(app)
export const functions = getFunctions(app, 'asia-south1')
