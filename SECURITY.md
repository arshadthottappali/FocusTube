# Security Guidelines

## Firebase Credentials

### ⚠️ Never Commit Credentials
Firebase API keys should **never** be committed to version control. They contain sensitive information that can be used to abuse your Firebase project.

### How to Securely Configure Firebase

#### Option 1: Local Development (Recommended for Development)
Since FocusTube runs directly in the browser without a bundler:
1. Define `window.__FIREBASE_CONFIG__` in an untracked local script (or copy `.env.example` to `.env` if using a build/injection script)
2. Fill in your Firebase credentials from [Firebase Console](https://console.firebase.google.com)
3. Both `.env` and `config.local.js` are listed in `.gitignore` — never commit real project credentials

```bash
# .env (local only, never committed)
VITE_FIREBASE_API_KEY=your_api_key_here
VITE_FIREBASE_AUTH_DOMAIN=your_project.firebaseapp.com
# ... other values from .env.example
```

#### Option 2: Environment Variables in Production
When deploying, inject `window.__FIREBASE_CONFIG__` at deploy time or set environment variables in your hosting platform:
- **Vercel**: Project Settings > Environment Variables
- **Netlify**: Site Settings > Build & Deploy > Environment
- **Firebase Hosting**: Serve Firebase config via hosting init or deploy-time config

#### Option 3: Firebase Security Rules Only (Required for All Deployments)
Firebase web configuration values identify your Firebase project to the client SDK and are **not** a substitute for server-side access control:
1. Deploy [`firestore.rules`](./firestore.rules) to restrict each `/users/{uid}` document strictly to its authenticated owner and deny `/shared_courses/{courseId}` plus unknown collections
2. Disable sensitive operations in client code
3. Monitor Firebase console for unusual activity
4. Set up billing alerts to catch abuse early

**Firestore Security Rules** (`firestore.rules`):
```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
    match /shared_courses/{courseId} {
      allow read, write: if false;
    }
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

### Checking if Your Credentials Are Exposed
1. **Regular Audits**: Search your git history for `VITE_FIREBASE` or `apiKey`
2. **Rotate Keys**: If credentials are exposed, regenerate them in Firebase Console
3. **Monitor Usage**: Check Firebase Analytics & Firestore usage for anomalies

```bash
# Check if credentials are in git history
git log -S "apiKey" --oneline
```

### What an API Key Can Do
Firebase API Keys allow:
- ✅ Viewing public data
- ✅ Authentication operations
- ❌ Cannot directly delete data (if Security Rules are properly set)
- ⚠️ Can trigger billing if misused

### Best Practices
1. **Use Environment Variables** — Never hardcode credentials
2. **Add .env to .gitignore** — Already configured, but verify
3. **Rotate Keys Regularly** — Especially if exposed
4. **Use Firebase Security Rules** — Your primary defense
5. **Monitor Billing** — Set up alerts for unusual costs
6. **Review Access Logs** — Firebase provides usage analytics
7. **Use Private Deployments** — Use Firebase Hosting or Vercel for automatic security

---

**Questions?** Refer to [Firebase Security Best Practices](https://firebase.google.com/docs/projects/best-practices)
