import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signInWithCredential,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
} from "firebase/auth";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export const loginWithGoogle = async () => {
  const hgAndroid = (window as unknown as { HgAndroid?: { signInWithGoogle?: () => void } }).HgAndroid;
  if (hgAndroid?.signInWithGoogle) {
    return new Promise((resolve, reject) => {
      (window as unknown as Record<string, unknown>).__onNativeGoogleToken = async (idToken: string, errMsg: string) => {
        delete (window as unknown as Record<string, unknown>).__onNativeGoogleToken;
        if (errMsg || !idToken) {
          reject(new Error(errMsg || "Không lấy được tài khoản Google trên máy"));
          return;
        }
        try {
          const cred = GoogleAuthProvider.credential(idToken);
          resolve(await signInWithCredential(auth, cred));
        } catch (e) {
          reject(e);
        }
      };
      hgAndroid.signInWithGoogle!();
    });
  }
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (err) {
    const code = (err as { code?: string })?.code || "";
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
      return signInWithRedirect(auth, googleProvider);
    }
    throw err;
  }
};

export const loginWithEmail = (email: string, pass: string) =>
  signInWithEmailAndPassword(auth, email, pass);

export const registerWithEmail = async (email: string, pass: string, displayName: string) => {
  const cred = await createUserWithEmailAndPassword(auth, email, pass);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim() });
  }
  return cred;
};

export const logoutFirebase = () => signOut(auth);
