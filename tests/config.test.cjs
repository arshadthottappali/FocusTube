const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { resolveFirebaseConfig } = require('../config.js');

const rootDir = path.resolve(__dirname, '..');

test('resolveFirebaseConfig accepts valid config even when optional measurementId is omitted', () => {
    const { firebaseConfig, isFirebaseConfigured } = resolveFirebaseConfig({
        browserConfig: {
            apiKey: 'test-api-key',
            authDomain: 'example.firebaseapp.com',
            projectId: 'example-project',
            appId: '1:123456:web:abcdef'
        },
        env: {}
    });
    assert.equal(isFirebaseConfigured, true);
    assert.equal(firebaseConfig.projectId, 'example-project');
    assert.equal(firebaseConfig.measurementId, undefined);
});

test('resolveFirebaseConfig rejects .env.example placeholder values', () => {
    const { isFirebaseConfigured } = resolveFirebaseConfig({
        browserConfig: {
            apiKey: 'your_api_key_here',
            authDomain: 'your_project.firebaseapp.com',
            projectId: 'your_project_id',
            appId: 'your_app_id'
        },
        env: {}
    });
    assert.equal(isFirebaseConfigured, false);
});

test('config.js executes cleanly in a browser global scope without process or module', () => {
    const code = fs.readFileSync(path.join(rootDir, 'config.js'), 'utf8');
    const windowObj = {
        __FIREBASE_CONFIG__: {
            apiKey: 'browser-key',
            authDomain: 'browser.firebaseapp.com',
            projectId: 'browser-proj',
            appId: '1:999:web:111'
        }
    };
    windowObj.globalThis = windowObj;
    windowObj.window = windowObj;
    vm.runInNewContext(code, windowObj);

    assert.ok(windowObj.FocusTubeConfig);
    assert.equal(windowObj.FocusTubeConfig.isFirebaseConfigured, true);
    assert.equal(windowObj.FocusTubeConfig.firebaseConfig.apiKey, 'browser-key');
});

test('repository docs and HTML omit exposed keys and legacy shared-course modal', () => {
    const securityMd = fs.readFileSync(path.join(rootDir, 'SECURITY.md'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    const firestoreRules = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');

    assert.equal(/AIzaSy/.test(securityMd), false);
    assert.equal(/focustube1-36ac7/.test(securityMd), false);
    assert.equal(indexHtml.includes('id="shared-course-modal"'), false);
    assert.equal(indexHtml.includes('src="config.js?v=1"'), true);
    assert.equal(firestoreRules.includes('match /shared_courses/{courseId}'), true);
    assert.equal(firestoreRules.includes('request.auth.uid == uid'), true);
});
