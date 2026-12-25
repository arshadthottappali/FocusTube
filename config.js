// ========================================
// Firebase Configuration Loader
// ========================================
// Shared by the browser (window.FocusTubeConfig) and Node tests (CommonJS).
(function (root) {
    'use strict';

    const REQUIRED_KEYS = ['apiKey', 'authDomain', 'projectId', 'appId'];
    const PLACEHOLDERS = new Set([
        'your_api_key_here',
        'your_project.firebaseapp.com',
        'your_project_id',
        'your_project.appspot.com',
        'your_sender_id',
        'your_app_id',
        'your_measurement_id'
    ]);

    function cleanValue(val) {
        if (typeof val !== 'string') return undefined;
        const trimmed = val.trim();
        if (!trimmed || PLACEHOLDERS.has(trimmed)) return undefined;
        return trimmed;
    }

    function resolveFirebaseConfig(options = {}) {
        const browserCfg = options.browserConfig ?? (root && root.__FIREBASE_CONFIG__) ?? {};
        const env = options.env ?? (typeof process !== 'undefined' && process && process.env ? process.env : {});

        const firebaseConfig = {
            apiKey: cleanValue(browserCfg.apiKey) || cleanValue(env.VITE_FIREBASE_API_KEY) || cleanValue(env.FIREBASE_API_KEY),
            authDomain: cleanValue(browserCfg.authDomain) || cleanValue(env.VITE_FIREBASE_AUTH_DOMAIN) || cleanValue(env.FIREBASE_AUTH_DOMAIN),
            projectId: cleanValue(browserCfg.projectId) || cleanValue(env.VITE_FIREBASE_PROJECT_ID) || cleanValue(env.FIREBASE_PROJECT_ID),
            storageBucket: cleanValue(browserCfg.storageBucket) || cleanValue(env.VITE_FIREBASE_STORAGE_BUCKET) || cleanValue(env.FIREBASE_STORAGE_BUCKET),
            messagingSenderId: cleanValue(browserCfg.messagingSenderId) || cleanValue(env.VITE_FIREBASE_MESSAGING_SENDER_ID) || cleanValue(env.FIREBASE_MESSAGING_SENDER_ID),
            appId: cleanValue(browserCfg.appId) || cleanValue(env.VITE_FIREBASE_APP_ID) || cleanValue(env.FIREBASE_APP_ID),
            measurementId: cleanValue(browserCfg.measurementId) || cleanValue(env.VITE_FIREBASE_MEASUREMENT_ID) || cleanValue(env.FIREBASE_MEASUREMENT_ID)
        };

        const isFirebaseConfigured = REQUIRED_KEYS.every(key => Boolean(firebaseConfig[key]));

        return { firebaseConfig, isFirebaseConfigured };
    }

    const resolved = resolveFirebaseConfig();
    const api = {
        ...resolved,
        REQUIRED_KEYS,
        resolveFirebaseConfig
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else if (root) {
        root.FocusTubeConfig = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
