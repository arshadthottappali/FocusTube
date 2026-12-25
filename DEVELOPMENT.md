# Development Setup Guide

## Quick Start

### 1. Clone & Open
```bash
git clone https://github.com/arshadthottappali/FocusTube.git
cd FocusTube
```

### 2. Configure Firebase (Optional, but recommended)
Cloud sync is **optional** — the app works 100% offline with localStorage.

To enable cloud sync:

1. **Get Firebase Config**
   - Go to [Firebase Console](https://console.firebase.google.com)
   - Create a new project or select existing one
   - Navigate to Project Settings > Your apps > Web app
   - Copy your config values

2. **Provide Browser Configuration (`window.__FIREBASE_CONFIG__`)**
   FocusTube runs directly in the browser with no bundler step, and [`config.js`](./config.js) resolves Firebase settings from `window.__FIREBASE_CONFIG__` (or `process.env.VITE_FIREBASE_*` in Node/build tooling).

   For local development, set `window.__FIREBASE_CONFIG__` before `config.js` loads (for example via a gitignored `config.local.js` included locally or injected by your hosting platform):

   ```javascript
   // config.local.js (gitignored — do not commit)
   window.__FIREBASE_CONFIG__ = {
     apiKey: "your_api_key_here",
     authDomain: "your_project.firebaseapp.com",
     projectId: "your_project_id",
     storageBucket: "your_project.appspot.com",
     messagingSenderId: "your_sender_id",
     appId: "your_app_id",
     measurementId: "your_measurement_id" // optional
   };
   ```

   If you use a build or deployment script that reads environment variables, copy `.env.example` to `.env` (also gitignored):
   ```bash
   cp .env.example .env
   ```

### 3. Run Locally

**Option A: VS Code Live Server** (Recommended)
1. Install [Live Server Extension](https://marketplace.visualstudio.com/items?itemName=ritwickdey.LiveServer)
2. Right-click `index.html` → "Open with Live Server"
3. Opens at `http://127.0.0.1:5500`

**Option B: Python HTTP Server**
```bash
python -m http.server 8000
# Opens at http://localhost:8000
```

**Option C: Node HTTP Server**
```bash
npx http-server
# Opens at http://localhost:8080
```

## Testing the Setup

1. **Offline Mode** (No Setup Required)
   - Open app in browser
   - Import a YouTube playlist
   - Take notes, check offline works

2. **Cloud Sync** (If Firebase configured)
   - Look for "Sign in with Google" button
   - Login and verify data syncs
   - Check browser console for Firebase initialization message

## Security Checklist

- [ ] Never commit `.env` or `config.local.js` (already in `.gitignore`)
- [ ] Don't share Firebase credentials in PRs or issues
- [ ] Rotate Firebase keys if accidentally exposed
- [ ] Review `.env.example` — it contains only placeholders
- [ ] Deploy `firestore.rules` and read `SECURITY.md` for best practices

## Troubleshooting

### Firebase Not Initializing
- Check browser console (F12) for errors
- Verify `window.__FIREBASE_CONFIG__` (or `config.local.js`) defines `apiKey`, `authDomain`, `projectId`, and `appId`
- Firebase is optional — app still works without it

### Playlist Import Fails
- Verify YouTube playlist is public
- Check browser console for CORS errors
- Try a different playlist to isolate issue

### Notes Not Saving
- Check if localStorage is enabled
- Verify browser allows local storage for this site
- Open DevTools > Application > LocalStorage

## Project Structure

```
FocusTube/
├── index.html          Main app file
├── config.js           Browser/Node Firebase config loader
├── security.js         Input & backup data validation
├── main.js             Core application logic
├── style.css           Styling
├── firestore.rules     Firestore security rules (owner-only sync, sharing denied)
├── firebase.json       Firebase CLI configuration for rules deployment
├── tests/              Unit and browser security regression tests
├── .env.example        Template for environment variables
├── .gitignore          Git ignore rules (protects .env & config.local.js)
├── SECURITY.md         Security guidelines
├── README.md           Feature documentation
└── DEVELOPMENT.md      This file
```

## Next Steps

- **Customize**: Modify `style.css` for branding
- **Deploy**: See deployment guides below
- **Contribute**: Create issues or PRs for improvements

## Deployment

### Vercel (Recommended)
1. Push repo to GitHub
2. Connect to [Vercel](https://vercel.com)
3. Add environment variables in project settings
4. Deploy automatically on push

### Firebase Hosting
```bash
npm install -g firebase-tools
firebase init
firebase deploy
```

### Netlify
1. Connect GitHub repo
2. Set environment variables in Netlify UI
3. Deploy automatically on push

### Self-Hosted
- Use any static hosting (Apache, Nginx, etc.)
- Copy all files to web root
- Set environment variables via `.env` or server headers

---

**Need help?** Check [SECURITY.md](./SECURITY.md) or open an [issue](https://github.com/arshadthottappali/FocusTube/issues)
