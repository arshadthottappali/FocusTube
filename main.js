// ========================================
// FocusTube — Main Application Logic
// ========================================

let player;
let progressTracker = null;
let currentPlaylistId = "";
let currentVideoIndex = 0;
let playlistLoaded = false;
let studySessionInterval = null;
let lastSoughtId = "";
let cloudSyncTimer = null; // Debounce cloud sync
let checkPlaylistRetries = 0; // Retry counter for playlist loading
let playerSessionId = 0; // Incremented on each player init to cancel stale retries

// UI Filter & Workspace State
let dashboardFilter = "all"; // 'all' | 'active' | 'completed'
let dashboardSearchQuery = "";
let lessonSearchQuery = "";
let notesScope = "lesson"; // 'lesson' | 'course'

// --- Data Layer ---
let savedData;
let dataRecoveryRequired = false;
try {
    const raw = localStorage.getItem('playlearn_data');
    savedData = FocusTubeSecurity.normalizeData(raw ? JSON.parse(raw) : { courses: {} });
} catch (err) {
    dataRecoveryRequired = true;
    // Keep the original storage untouched so a malformed backup can be recovered.
    savedData = FocusTubeSecurity.normalizeData({ courses: {} });
    window.addEventListener('DOMContentLoaded', () => alert('Saved data could not be read safely. The original browser data has not been overwritten. Restore a valid backup before making changes.'));
}

let courseData = { id: "", title: "", videos: [], videosProgress: {}, notes: {} };

// --- Non-Blocking Toast Notifications ---
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast${type === 'error' ? ' toast-error' : type === 'success' ? ' toast-success' : ''}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.2s ease';
        setTimeout(() => toast.remove(), 220);
    }, 2800);
}

// --- Firebase Config Object ---
// Loaded via config.js from window.__FIREBASE_CONFIG__ (see DEVELOPMENT.md and SECURITY.md)
const resolvedConfig = typeof FocusTubeConfig !== 'undefined'
    ? FocusTubeConfig.resolveFirebaseConfig()
    : {
        firebaseConfig: {
            apiKey: window.__FIREBASE_CONFIG__?.apiKey,
            authDomain: window.__FIREBASE_CONFIG__?.authDomain,
            projectId: window.__FIREBASE_CONFIG__?.projectId,
            storageBucket: window.__FIREBASE_CONFIG__?.storageBucket,
            messagingSenderId: window.__FIREBASE_CONFIG__?.messagingSenderId,
            appId: window.__FIREBASE_CONFIG__?.appId,
            measurementId: window.__FIREBASE_CONFIG__?.measurementId,
        },
        isFirebaseConfigured: ['apiKey', 'authDomain', 'projectId', 'appId'].every(
            key => typeof window.__FIREBASE_CONFIG__?.[key] === 'string' && window.__FIREBASE_CONFIG__[key].trim().length > 0
        )
    };
const { firebaseConfig, isFirebaseConfigured } = resolvedConfig;

if (isFirebaseConfigured) {
    try {
        firebase.initializeApp(firebaseConfig);
    } catch (err) {
        if (!/already exists/.test(err.message)) {
            console.error('Firebase initialization error', err.stack);
        }
    }
} else {
    console.warn('ℹ️ Firebase is not configured. Cloud sync will be disabled. See SECURITY.md for setup instructions.');
}

function getCurrentFirebaseUser() {
    try {
        if (typeof firebase !== 'undefined' && typeof firebase.auth === 'function') {
            return firebase.auth().currentUser || null;
        }
    } catch (err) {
        // Default Firebase app is not initialized when running in offline mode.
    }
    return null;
}

const AuthService = {
    loginWithGoogle: async () => {
        if (!isFirebaseConfigured) {
            showToast("Cloud sync is not configured on this deployment. Local storage works automatically.", "info");
            return;
        }
        const provider = new firebase.auth.GoogleAuthProvider();
        try {
            await firebase.auth().signInWithPopup(provider);
            // onAuthStateChanged handles merging data and routing
        } catch (error) {
            console.error("Login failed", error);
            if (error.code !== 'auth/popup-closed-by-user') {
                showToast("Sign-in failed: " + error.message, "error");
            }
        }
    },
    logout: async () => {
        if (!isFirebaseConfigured) return;
        try {
            await firebase.auth().signOut();
        } catch (error) {
            console.error("Logout failed", error);
        }
    },
    syncDataToCloud: async (uid) => {
        if (!isFirebaseConfigured) return;
        if (dataRecoveryRequired) return;
        try {
            await firebase.firestore().collection("users").doc(uid).set(savedData);
        } catch (err) {
            console.error("Error syncing to cloud:", err);
        }
    },
    fetchDataFromCloud: async (uid) => {
        if (!isFirebaseConfigured) return null;
        try {
            const doc = await firebase.firestore().collection("users").doc(uid).get();
            if (doc.exists) return FocusTubeSecurity.normalizeData(doc.data());
        } catch (err) {
            console.error("Error fetching from cloud:", err);
        }
        return null;
    }
};

function mergeCourseData(localCourse = {}, cloudCourse = {}) {
    const merged = {
        ...cloudCourse,
        ...localCourse,
        videos: [],
        videosProgress: {},
        notes: {}
    };

    const videosById = new Map();
    [...(cloudCourse.videos || []), ...(localCourse.videos || [])].forEach(video => {
        if (video && video.id && !videosById.has(video.id)) {
            videosById.set(video.id, video);
        }
    });
    merged.videos = Array.from(videosById.values());

    const progressById = new Set([
        ...Object.keys(cloudCourse.videosProgress || {}),
        ...Object.keys(localCourse.videosProgress || {})
    ]);
    progressById.forEach(videoId => {
        const cloudProgress = cloudCourse.videosProgress?.[videoId] || {};
        const localProgress = localCourse.videosProgress?.[videoId] || {};
        merged.videosProgress[videoId] = {
            ...cloudProgress,
            ...localProgress,
            watchTime: Math.max(cloudProgress.watchTime || 0, localProgress.watchTime || 0),
            completed: Boolean(cloudProgress.completed || localProgress.completed)
        };
    });

    [...(cloudCourse.videos || []), ...(localCourse.videos || [])].forEach(video => {
        if (!video?.id) return;
        const notes = [
            ...(cloudCourse.notes?.[video.id] || []),
            ...(localCourse.notes?.[video.id] || [])
        ];
        if (notes.length > 0) {
            merged.notes[video.id] = Array.from(new Map(
                notes.map(note => [`${note.time}:${note.text}`, note])
            ).values()).sort((a, b) => a.time - b.time);
        }
    });

    merged.lastVideoIndex = Math.max(
        cloudCourse.lastVideoIndex || 0,
        localCourse.lastVideoIndex || 0
    );
    merged.isCompleted = merged.videos.length > 0 &&
        merged.videos.every(video => merged.videosProgress[video.id]?.completed);

    return merged;
}

// Global Auth State Observer
if (isFirebaseConfigured) {
    firebase.auth().onAuthStateChanged(async (user) => {
        if (user) {
            savedData.authLevel = 'cloud';
            let cloudDataLoaded = false;

            try {
                const cloudData = await AuthService.fetchDataFromCloud(user.uid);
                cloudDataLoaded = true;
                if (cloudData) {
                    if (!savedData.userName && cloudData.userName) {
                        savedData.userName = cloudData.userName;
                    }
                    const localCourses = savedData.courses || {};
                    const cloudCourses = cloudData.courses || {};
                    savedData.courses = {};
                    new Set([...Object.keys(cloudCourses), ...Object.keys(localCourses)]).forEach(courseId => {
                        savedData.courses[courseId] = mergeCourseData(
                            localCourses[courseId],
                            cloudCourses[courseId]
                        );
                    });
                    savedData.totalStudyTime = Math.max(savedData.totalStudyTime || 0, cloudData.totalStudyTime || 0);
                }
            } catch (err) {
                console.warn("Cloud sync warning:", err);
            }

            if (!savedData.userName) {
                savedData.userName = user.displayName || "User";
            }

            if (!dataRecoveryRequired) localStorage.setItem('playlearn_data', JSON.stringify(savedData));
            if (cloudDataLoaded) {
                await AuthService.syncDataToCloud(user.uid);
            }
            updateAuthUI(user);

            const isCreatorActive = document.getElementById('creator-panel')?.classList.contains('active');
            const isOnLanding = landingScreen?.classList.contains('active');

            if (isCreatorActive && isOnLanding) {
                initCreatorDashboard();
            } else {
                renderDashboard();
            }
        } else {
            if (savedData.authLevel === 'cloud') {
                savedData.authLevel = 'local';
            }
            updateAuthUI(null);
        }
    });
}

function updateAuthUI(user) {
    const loginSyncBtn = document.getElementById('login-sync-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const profileAuthStat = document.getElementById('profile-auth-status');

    if (user) {
        if (loginSyncBtn) loginSyncBtn.style.display = 'none';
        if (logoutBtn) logoutBtn.style.display = 'flex';
        if (profileAuthStat) {
            profileAuthStat.innerText = 'Cloud Synced ✓';
            profileAuthStat.style.color = 'var(--green)';
        }
    } else {
        if (loginSyncBtn) loginSyncBtn.style.display = 'flex';
        if (logoutBtn) logoutBtn.style.display = 'none';
        if (profileAuthStat) {
            profileAuthStat.innerText = 'Local Session';
            profileAuthStat.style.color = 'var(--accent)';
        }
    }
}

// --- Screen & DOM Refs ---
const landingScreen      = document.getElementById('landing-screen');
const welcomeScreen      = document.getElementById('welcome-screen');
const courseScreen       = document.getElementById('course-screen');
const creatorScreen      = document.getElementById('creator-dashboard-screen');

const learnerTab         = document.getElementById('learner-tab');
const creatorTab         = document.getElementById('creator-tab');
const learnerPanel       = document.getElementById('learner-panel');
const creatorPanel       = document.getElementById('creator-panel');
const usernameInput      = document.getElementById('username-input');
const usernameError      = document.getElementById('username-error');
const saveNameBtn        = document.getElementById('save-name-btn');
const greetingText       = document.getElementById('greeting-text');
const startBtn           = document.getElementById('start-btn');
const backBtn            = document.getElementById('back-btn');
const playlistInput      = document.getElementById('playlist-input');
const courseTitleInput   = document.getElementById('course-title-input');
const importErrorMsg     = document.getElementById('import-error-msg');
const samplePlaylistBtn  = document.getElementById('sample-playlist-btn');
const videoListEl        = document.getElementById('video-list');
const totalProgressBar   = document.getElementById('total-progress-bar');
const progressText       = document.getElementById('progress-text');
const sidebarLessonCount = document.getElementById('sidebar-lesson-count');
const lessonSearchInput  = document.getElementById('lesson-search-input');
const currentVideoFill   = document.getElementById('current-video-fill');
const notesListEl        = document.getElementById('notes-list');
const notesInput         = document.getElementById('notes-input');
const saveNoteBtn        = document.getElementById('save-note-btn');
const addTimestampBtn    = document.getElementById('add-timestamp-btn');
const notesScopeLessonBtn = document.getElementById('notes-scope-lesson');
const notesScopeAllBtn   = document.getElementById('notes-scope-all');
const dashboardGrid      = document.getElementById('dashboard-course-grid');
const totalTimeStat      = document.getElementById('total-time-stat');
const focusMeterStat     = document.getElementById('focus-meter-stat');
const lastStudiedStat    = document.getElementById('last-studied-stat');
const toggleImportBtn    = document.getElementById('toggle-import-btn');
const importPanel        = document.getElementById('import-panel');
const cancelImportBtn    = document.getElementById('cancel-import-btn');
const userAvatar         = document.getElementById('user-avatar');
const sidebarTitle       = document.getElementById('sidebar-course-title');
const themeToggle        = document.getElementById('theme-toggle');
const landingThemeToggle = document.getElementById('landing-theme-toggle');
const creatorThemeToggle = document.getElementById('creator-theme-toggle');
const courseThemeToggle  = document.getElementById('course-theme-toggle');
const profileDropdown    = document.getElementById('profile-dropdown');
const profileName        = document.getElementById('profile-name');
const renameUserBtn      = document.getElementById('rename-user-btn');
const resetDataBtn       = document.getElementById('reset-data-btn');
const loginSyncBtn       = document.getElementById('login-sync-btn');
const logoutBtn          = document.getElementById('logout-btn');
const googleLoginBtn     = document.getElementById('google-login-btn');
const activityTime       = document.getElementById('activity-total-time');
const activityCount      = document.getElementById('activity-course-count');
const activityLast       = document.getElementById('activity-last-course');
const setFocusBtn        = document.getElementById('set-focus-btn');
const backupDataBtn      = document.getElementById('backup-data-btn');
const restoreDataBtn     = document.getElementById('restore-data-btn');
const restoreInput       = document.getElementById('restore-input');
const focusWarningModal  = document.getElementById('focus-warning-modal');
const focusWarningDesc   = document.getElementById('focus-warning-desc');
const focusCourseList    = document.getElementById('focus-course-list');
const closeFocusBtn      = document.getElementById('close-focus-warning-btn');
const footerSupportLink  = document.getElementById('footer-support-link');
const completionModal    = document.getElementById('completion-modal');
const closeCompletionBtn = document.getElementById('close-completion-btn');
const compTime           = document.getElementById('comp-time');
const compNotes          = document.getElementById('comp-notes');

// Study Topbar Controls
const toggleSidebarBtn     = document.getElementById('toggle-sidebar-btn');
const activeLessonBadge    = document.getElementById('active-lesson-badge');
const activeLessonTitle    = document.getElementById('active-lesson-title');
const prevVideoBtn         = document.getElementById('prev-video-btn');
const nextVideoBtn         = document.getElementById('next-video-btn');
const toggleCompleteBtn    = document.getElementById('toggle-complete-btn');
const toggleNotesLayoutBtn = document.getElementById('toggle-notes-layout-btn');

// Quick Resume & Filters
const continueBanner      = document.getElementById('continue-learning-banner');
const continueCourseTitle = document.getElementById('continue-course-title');
const continueCourseMeta  = document.getElementById('continue-course-meta');
const continueCoursePct   = document.getElementById('continue-course-pct');
const continueCourseFill  = document.getElementById('continue-course-fill');
const quickResumeBtn      = document.getElementById('quick-resume-btn');
const courseSearchInput   = document.getElementById('course-search-input');

const SAMPLE_PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLyzOVJj3bHQuloKGG59rS43e29ro7I57J";
const SAMPLE_PLAYLIST_TITLE = "MIT Missing Semester of CS";

// --- YouTube API Bootstrap ---
const tag = document.createElement('script');
tag.src = "https://www.youtube.com/iframe_api";
document.head.appendChild(tag);

function onYouTubeIframeAPIReady() {}

// ========================================
//  INIT
// ========================================
window.addEventListener('DOMContentLoaded', async () => {
    const savedTheme = localStorage.getItem('playlearn_theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    applyThemeUI(savedTheme);

    const savedNotesLayout = localStorage.getItem('playlearn_notes_layout') || 'side';
    if (savedNotesLayout === 'bottom') {
        courseScreen?.classList.add('notes-bottom');
        if (toggleNotesLayoutBtn) toggleNotesLayoutBtn.textContent = '◫ Side Notes';
    }

    const cloudHint = document.getElementById('cloud-config-hint');
    if (cloudHint && !isFirebaseConfigured) {
        cloudHint.style.display = 'block';
    }

    updateAuthUI(null);

    // Check for shared course link first (?course=XXXXX)
    const hasSharedCourse = await checkForSharedCourse();

    if (!hasSharedCourse) {
        if (!savedData.userName) {
            show(landingScreen);
        } else {
            renderDashboard();
        }
    }
});

function show(screen, pushHistory = true) {
    [landingScreen, welcomeScreen, courseScreen, creatorScreen].forEach(s => {
        if (s) s.classList.remove('active');
    });
    screen.classList.add('active');
    window.scrollTo(0, 0);

    const screenName = screen === landingScreen ? 'landing'
                     : screen === courseScreen ? 'course'
                     : screen === creatorScreen ? 'creator'
                     : 'dashboard';
    const currentState = history.state?.screen;
    if (pushHistory && currentState !== screenName) {
        history.pushState({ screen: screenName }, '', '');
    }
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
}

// Handle browser back button
window.addEventListener('popstate', (e) => {
    if (e.state && e.state.screen) {
        if (e.state.screen === 'dashboard') {
            if (player && typeof player.pauseVideo === 'function') player.pauseVideo();
            stopProgressTracker();
            saveCurrentProgress();
            saveToLocalStorage();
            show(welcomeScreen, false);
            renderDashboard();
        } else if (e.state.screen === 'landing') {
            show(landingScreen, false);
        } else if (e.state.screen === 'course') {
            show(courseScreen, false);
        }
    } else {
        if (savedData.userName) {
            show(welcomeScreen, false);
            renderDashboard();
        } else {
            show(landingScreen, false);
        }
    }
});

if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
}
history.replaceState({ screen: 'initial' }, '', '');

// Global Escape handler for dropdowns and modals
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        profileDropdown?.classList.remove('open');
        document.getElementById('creator-dropdown')?.classList.remove('open');
        focusWarningModal?.classList.remove('active');
        completionModal?.classList.remove('active');
    }
});

// ========================================
//  UNIFIED THEME TOGGLE (ALL 4 SCREENS)
// ========================================
function applyThemeUI(theme) {
    const label = theme === 'light' ? '🌙 Dark' : '☀️ Light';
    const compact = theme === 'light' ? '🌙' : '☀️';
    if (themeToggle) themeToggle.textContent = label;
    if (landingThemeToggle) landingThemeToggle.textContent = label;
    if (creatorThemeToggle) creatorThemeToggle.textContent = label;
    if (courseThemeToggle) courseThemeToggle.textContent = compact;
}

function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('playlearn_theme', next);
    applyThemeUI(next);
}

themeToggle?.addEventListener('click', toggleTheme);
landingThemeToggle?.addEventListener('click', toggleTheme);
creatorThemeToggle?.addEventListener('click', toggleTheme);
courseThemeToggle?.addEventListener('click', toggleTheme);

// ========================================
//  PROFILE DROPDOWN
// ========================================
function toggleProfileDropdown(e) {
    e.stopPropagation();
    profileDropdown.classList.toggle('open');
}

userAvatar.addEventListener('click', toggleProfileDropdown);
userAvatar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleProfileDropdown(e);
    }
});

document.addEventListener('click', () => {
    profileDropdown?.classList.remove('open');
    document.getElementById('creator-dropdown')?.classList.remove('open');
});
profileDropdown.addEventListener('click', e => e.stopPropagation());

renameUserBtn.addEventListener('click', () => {
    const container = renameUserBtn.parentElement;
    renameUserBtn.style.display = 'none';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = savedData.userName;
    inp.className = 'inline-edit-input';
    inp.style.margin = '0.2rem 0';
    container.insertBefore(inp, renameUserBtn.nextSibling);
    inp.focus();
    inp.select();

    let committed = false;
    const commit = () => {
        if (committed) return;
        committed = true;
        const v = inp.value.trim();
        if (v && v !== savedData.userName) {
            savedData.userName = v;
            saveToLocalStorage();
            showToast(`Updated name to ${v}`, 'success');
        }
        inp.remove();
        renameUserBtn.style.display = '';
        profileDropdown.classList.remove('open');
        renderDashboard();
    };
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') commit();
        if (ev.key === 'Escape') {
            committed = true;
            inp.remove();
            renameUserBtn.style.display = '';
        }
    });
});

setFocusBtn.addEventListener('click', () => {
    const container = setFocusBtn.parentElement;
    setFocusBtn.style.display = 'none';
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.min = 1;
    inp.max = 50;
    inp.value = savedData.maxCourses || 5;
    inp.className = 'inline-edit-input';
    inp.style.margin = '0.2rem 0';
    container.insertBefore(inp, setFocusBtn.nextSibling);
    inp.focus();
    inp.select();

    let committed = false;
    const commit = () => {
        if (committed) return;
        committed = true;
        const v = parseInt(inp.value, 10);
        if (v && v > 0 && v <= 100) {
            savedData.maxCourses = v;
            saveToLocalStorage();
            showToast(`Focus limit set to ${v} active courses`, 'success');
        }
        inp.remove();
        setFocusBtn.style.display = '';
        profileDropdown.classList.remove('open');
        renderDashboard();
    };
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') commit();
        if (ev.key === 'Escape') {
            committed = true;
            inp.remove();
            setFocusBtn.style.display = '';
        }
    });
});

// Reset — two-click safety
let resetPending = false;
resetDataBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!resetPending) {
        resetPending = true;
        resetDataBtn.textContent = '⚠️ Click again to confirm';
        setTimeout(() => {
            resetPending = false;
            resetDataBtn.textContent = '🗑️ Reset All Data';
        }, 3000);
    } else {
        stopProgressTracker();
        if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
        savedData = {};
        localStorage.removeItem('playlearn_data');
        localStorage.removeItem('playlearn_theme');
        location.reload();
    }
});

// Backup & Restore
backupDataBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const dataStr = JSON.stringify(savedData, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `focustube_backup_${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
    profileDropdown.classList.remove('open');
    showToast('Backup exported as JSON', 'success');
});

restoreDataBtn.addEventListener('click', () => {
    restoreInput.click();
});

restoreInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > FocusTubeSecurity.MAX_BACKUP_BYTES) {
        alert('Backup is too large. Maximum size is 10 MB.');
        restoreInput.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            const importedData = FocusTubeSecurity.normalizeData(JSON.parse(event.target.result));
            // A backup cannot choose authentication state or an executable support link.
            importedData.authLevel = getCurrentFirebaseUser() ? 'cloud' : 'local';

            if (confirm("⚠️ This will OVERWRITE all your current courses and notes. Are you sure you want to restore this backup?")) {
                savedData = importedData;
                dataRecoveryRequired = false;
                saveToLocalStorage();
                location.reload();
            }
        } catch (err) {
            alert("Error: " + err.message);
        }
    };
    reader.readAsText(file);
    profileDropdown.classList.remove('open');
});

// ========================================
//  LANDING PAGE
// ========================================
learnerTab.addEventListener('click', () => {
    if (savedData.userName) {
        renderDashboard();
    } else {
        learnerTab.classList.add('active');
        learnerTab.setAttribute('aria-selected', 'true');
        creatorTab.classList.remove('active');
        creatorTab.setAttribute('aria-selected', 'false');
        learnerPanel.classList.add('active');
        creatorPanel.classList.remove('active');
    }
});

creatorTab.addEventListener('click', () => {
    creatorTab.classList.add('active');
    creatorTab.setAttribute('aria-selected', 'true');
    learnerTab.classList.remove('active');
    learnerTab.setAttribute('aria-selected', 'false');
    creatorPanel.classList.add('active');
    learnerPanel.classList.remove('active');
});

document.getElementById('open-creator-dashboard-btn').addEventListener('click', () => {
    profileDropdown.classList.remove('open');
    initCreatorDashboard();
});

saveNameBtn.addEventListener('click', handleSaveName);
usernameInput.addEventListener('keypress', e => { if (e.key === 'Enter') handleSaveName(); });
usernameInput.addEventListener('input', () => {
    usernameError?.classList.remove('visible');
});

if (googleLoginBtn) googleLoginBtn.addEventListener('click', AuthService.loginWithGoogle);
if (loginSyncBtn) loginSyncBtn.addEventListener('click', AuthService.loginWithGoogle);
if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
        AuthService.logout().then(() => {
            localStorage.removeItem('playlearn_data');
            location.reload();
        });
    });
}

function handleSaveName() {
    const name = usernameInput.value.trim();
    if (!name) {
        usernameError?.classList.add('visible');
        usernameInput.focus();
        return;
    }
    usernameError?.classList.remove('visible');
    savedData.userName = name;

    const limitInp = document.getElementById('focus-limit-input');
    if (limitInp) {
        const parsed = parseInt(limitInp.value, 10);
        savedData.maxCourses = parsed > 0 && parsed <= 100 ? parsed : 5;
    }

    saveToLocalStorage();
    renderDashboard();
}

// ========================================
//  CREATOR MODE (CONTAINMENT)
// ========================================
const SHARING_PAUSED_MESSAGE = 'Shared courses are temporarily unavailable while access protection is updated. Your personal courses and cloud sync still work.';
const CreatorService = {
    extractPlaylistId: (url) => {
        const match = url.match(/[?&]list=([a-zA-Z0-9_-]+)/);
        return match ? match[1] : null;
    },

    generateCourseId: () => {
        return 'ft_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 7);
    },

    createCourse: async () => {
        throw new Error(SHARING_PAUSED_MESSAGE);
    },

    fetchPlaylistVideos: async (playlistId) => {
        return [{ id: playlistId, title: "Playlist" }];
    },

    loadSharedCourse: async () => {
        throw new Error(SHARING_PAUSED_MESSAGE);
    },

    incrementAccess: async () => {}
};

const creatorGoogleBtn = document.getElementById('creator-google-btn');
const createCourseBtn  = document.getElementById('create-course-btn');
const shareLinkOutput  = document.getElementById('share-link-output');
const copyLinkBtn      = document.getElementById('copy-link-btn');

if (creatorGoogleBtn) creatorGoogleBtn.disabled = true;

async function initCreatorDashboard() {
    const user = getCurrentFirebaseUser();
    if (!user) {
        show(landingScreen);
        creatorTab.click();
        return;
    }

    show(creatorScreen);

    const creatorAvatar = document.getElementById('creator-avatar');
    const creatorDropdownName = document.getElementById('creator-dropdown-name');
    const creatorGreeting = document.getElementById('creator-greeting');

    const userName = user.displayName || 'Creator';
    if (creatorAvatar) creatorAvatar.textContent = userName.charAt(0).toUpperCase();
    if (creatorDropdownName) creatorDropdownName.textContent = userName;
    if (creatorGreeting) creatorGreeting.textContent = `Welcome, ${userName.split(' ')[0]}`;

    document.getElementById('creator-existing-course').style.display = 'none';
    document.getElementById('creator-new-form').style.display = 'none';
    document.getElementById('creator-content-title').textContent = 'Shared courses temporarily unavailable';
    document.getElementById('creator-stat-courses').textContent = 'Paused';
    document.getElementById('creator-stat-privacy').textContent = 'Unavailable';
}

const creatorAvatar = document.getElementById('creator-avatar');
const creatorDropdown = document.getElementById('creator-dropdown');
if (creatorAvatar && creatorDropdown) {
    creatorAvatar.addEventListener('click', (e) => {
        e.stopPropagation();
        creatorDropdown.classList.toggle('open');
    });
    creatorDropdown.addEventListener('click', e => e.stopPropagation());
}

document.getElementById('creator-switch-learner-btn')?.addEventListener('click', () => {
    creatorDropdown?.classList.remove('open');
    if (savedData.userName) {
        renderDashboard();
    } else {
        show(landingScreen);
        learnerTab.click();
    }
});

const creatorLogoutBtn = document.getElementById('creator-logout-btn');
if (creatorLogoutBtn) {
    creatorLogoutBtn.addEventListener('click', async () => {
        creatorDropdown?.classList.remove('open');
        await AuthService.logout();
        localStorage.removeItem('playlearn_data');
        location.reload();
    });
}

if (createCourseBtn) {
    createCourseBtn.disabled = true;
    createCourseBtn.textContent = 'Sharing Temporarily Unavailable';
}

if (copyLinkBtn && shareLinkOutput) {
    copyLinkBtn.addEventListener('click', () => {
        shareLinkOutput.select();
        navigator.clipboard.writeText(shareLinkOutput.value);
    });
}

async function checkForSharedCourse() {
    const params = new URLSearchParams(window.location.search);
    if (!params.get('course')) return false;
    alert(SHARING_PAUSED_MESSAGE);
    window.history.replaceState({}, '', window.location.pathname);
    return false;
}

// ========================================
//  DASHBOARD & COURSE HELPERS
// ========================================
function getCourseMetrics(course) {
    const videos = Array.isArray(course?.videos) ? course.videos : [];
    const progressMap = course?.videosProgress || {};
    const notesMap = course?.notes || {};
    const totalVids = videos.length;
    let completed = 0;
    videos.forEach(v => {
        if (v && progressMap[v.id]?.completed) completed++;
    });
    let noteCount = 0;
    Object.values(notesMap).forEach(arr => {
        if (Array.isArray(arr)) noteCount += arr.length;
    });
    const percent = totalVids > 0 ? Math.round((completed / totalVids) * 100) : 0;
    const isDone = Boolean(course?.isCompleted || (totalVids > 0 && completed === totalVids));
    const resumeIdx = Number.isInteger(course?.lastVideoIndex) && course.lastVideoIndex >= 0 && course.lastVideoIndex < totalVids
        ? course.lastVideoIndex
        : 0;
    const nextVideo = totalVids > 0 ? videos[resumeIdx] : null;
    return { totalVids, completed, noteCount, percent, isDone, resumeIdx, nextVideo };
}

function getActiveCoursesCount() {
    return Object.values(savedData.courses || {}).filter(c => c && !getCourseMetrics(c).isDone).length;
}

function openImportDrawer(prefillSample = false) {
    importErrorMsg?.classList.remove('visible');
    importPanel.style.display = 'block';
    if (prefillSample) {
        playlistInput.value = SAMPLE_PLAYLIST_URL;
        courseTitleInput.value = SAMPLE_PLAYLIST_TITLE;
    }
    playlistInput.focus();
}

toggleImportBtn.addEventListener('click', () => {
    const isHidden = importPanel.style.display === 'none';
    if (isHidden) {
        openImportDrawer(false);
    } else {
        importPanel.style.display = 'none';
        importErrorMsg?.classList.remove('visible');
    }
});

cancelImportBtn.addEventListener('click', () => {
    importPanel.style.display = 'none';
    playlistInput.value = '';
    courseTitleInput.value = '';
    importErrorMsg?.classList.remove('visible');
});

samplePlaylistBtn?.addEventListener('click', () => {
    playlistInput.value = SAMPLE_PLAYLIST_URL;
    if (!courseTitleInput.value.trim()) {
        courseTitleInput.value = SAMPLE_PLAYLIST_TITLE;
    }
    importErrorMsg?.classList.remove('visible');
    courseTitleInput.focus();
});

playlistInput.addEventListener('input', () => importErrorMsg?.classList.remove('visible'));
startBtn.addEventListener('click', handleNewImport);
playlistInput.addEventListener('keypress', e => { if (e.key === 'Enter') handleNewImport(); });
courseTitleInput.addEventListener('keypress', e => { if (e.key === 'Enter') handleNewImport(); });

// Course Filters & Search
document.querySelectorAll('.filter-pill').forEach(pill => {
    pill.addEventListener('click', () => {
        dashboardFilter = pill.dataset.filter || 'all';
        document.querySelectorAll('.filter-pill').forEach(p => p.classList.toggle('active', p === pill));
        renderCourseGrid();
    });
});

courseSearchInput?.addEventListener('input', () => {
    dashboardSearchQuery = courseSearchInput.value.trim().toLowerCase();
    renderCourseGrid();
});

backBtn.addEventListener('click', () => {
    if (player && typeof player.pauseVideo === 'function') player.pauseVideo();
    stopProgressTracker();
    saveCurrentProgress();
    saveToLocalStorage();
    forceCloudSync();
    renderDashboard();
});

function getGreeting() {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
}

function renderContinueBanner() {
    if (!continueBanner) return;
    const entries = Object.entries(savedData.courses || {});
    const inProgress = entries.filter(([, c]) => {
        if (!c) return false;
        const m = getCourseMetrics(c);
        return m.totalVids > 0 && !m.isDone;
    });

    if (inProgress.length === 0) {
        continueBanner.classList.remove('visible');
        return;
    }

    // Prefer the course matching lastAccessedCourseTitle
    const preferred = inProgress.find(([, c]) => c.title === savedData.lastAccessedCourseTitle) || inProgress[0];
    const [targetId, targetCourse] = preferred;
    const metrics = getCourseMetrics(targetCourse);

    continueCourseTitle.textContent = targetCourse.title || 'Untitled Course';
    const lessonTitle = metrics.nextVideo?.title || `Lesson ${metrics.resumeIdx + 1}`;
    continueCourseMeta.textContent = `Lesson ${metrics.resumeIdx + 1} of ${metrics.totalVids} · ${lessonTitle}`;
    continueCoursePct.textContent = `${metrics.percent}%`;
    continueCourseFill.style.width = `${metrics.percent}%`;
    quickResumeBtn.onclick = () => resumeCourse(targetId);
    continueBanner.classList.add('visible');
}

function updateFilterPillCounts() {
    const allCourses = Object.values(savedData.courses || {}).filter(Boolean);
    const completedCount = allCourses.filter(c => getCourseMetrics(c).isDone).length;
    const activeCount = allCourses.length - completedCount;

    document.querySelectorAll('.filter-pill').forEach(pill => {
        const type = pill.dataset.filter;
        if (type === 'all') pill.textContent = allCourses.length > 0 ? `All (${allCourses.length})` : 'All';
        if (type === 'active') pill.textContent = activeCount > 0 ? `In Progress (${activeCount})` : 'In Progress';
        if (type === 'completed') pill.textContent = completedCount > 0 ? `Completed (${completedCount})` : 'Completed';
    });
}

function renderDashboard() {
    show(welcomeScreen);
    greetingText.innerText = `${getGreeting()}, ${savedData.userName}`;
    userAvatar.innerText = (savedData.userName || 'U').charAt(0).toUpperCase();
    profileName.innerText = savedData.userName;

    // Support Link Footer (always show hardcoded developer link)
    footerSupportLink.href = FocusTubeSecurity.SUPPORT_URL;
    footerSupportLink.textContent = '☕ Support the Developer';

    // Topbar stats
    const maxLimit = savedData.maxCourses || 5;
    const activeCount = getActiveCoursesCount();
    if (focusMeterStat) {
        focusMeterStat.textContent = `${activeCount} / ${maxLimit} active`;
    }
    totalTimeStat.innerText = formatHoursMins(savedData.totalStudyTime) + ' studied';
    const lastTitle = savedData.lastAccessedCourseTitle;
    lastStudiedStat.innerText = lastTitle ? `Last studied: ${lastTitle}` : 'Import a YouTube playlist to begin your first course.';

    // Activity insight cards
    const courseCount = Object.keys(savedData.courses).filter(k => savedData.courses[k]?.videos?.length > 0).length;
    activityTime.innerText = formatHoursMins(savedData.totalStudyTime);
    activityCount.innerText = courseCount;
    activityLast.innerText = lastTitle || '—';

    // Reset import panel
    importPanel.style.display = 'none';
    playlistInput.value = '';
    courseTitleInput.value = '';
    importErrorMsg?.classList.remove('visible');

    renderContinueBanner();
    updateFilterPillCounts();
    renderCourseGrid();
}

function renderCourseGrid() {
    dashboardGrid.innerHTML = '';
    const courseIds = Object.keys(savedData.courses || {});
    const controlsEl = document.getElementById('courses-controls');

    if (courseIds.length === 0) {
        if (controlsEl) controlsEl.style.display = 'none';
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.innerHTML = `
            <h3>Your study workspace is ready</h3>
            <p>Import any public YouTube playlist to watch distraction-free, track progress per lesson, and capture timestamped notes.</p>
            <div class="empty-state-actions">
                <button type="button" class="btn-primary empty-import-btn">+ Import Playlist</button>
                <button type="button" class="btn-ghost empty-sample-btn">✨ Load Sample Course</button>
            </div>
        `;
        empty.querySelector('.empty-import-btn').addEventListener('click', () => openImportDrawer(false));
        empty.querySelector('.empty-sample-btn').addEventListener('click', () => openImportDrawer(true));
        dashboardGrid.appendChild(empty);
        return;
    }

    if (controlsEl) controlsEl.style.display = 'flex';

    const filteredIds = courseIds.filter(cId => {
        const c = savedData.courses[cId];
        if (!c) return false;
        const metrics = getCourseMetrics(c);
        if (dashboardFilter === 'active' && metrics.isDone) return false;
        if (dashboardFilter === 'completed' && !metrics.isDone) return false;
        if (dashboardSearchQuery) {
            const titleMatch = (c.title || '').toLowerCase().includes(dashboardSearchQuery);
            const videoMatch = (c.videos || []).some(v => (v.title || '').toLowerCase().includes(dashboardSearchQuery));
            if (!titleMatch && !videoMatch) return false;
        }
        return true;
    });

    if (filteredIds.length === 0) {
        const noMatch = document.createElement('div');
        noMatch.className = 'empty-state';
        noMatch.innerHTML = `
            <h3>No matching courses</h3>
            <p>Try clearing your search or switching the status filter.</p>
            <div class="empty-state-actions">
                <button type="button" class="btn-ghost reset-filter-btn">Reset Filters</button>
            </div>
        `;
        noMatch.querySelector('.reset-filter-btn').addEventListener('click', () => {
            dashboardFilter = 'all';
            dashboardSearchQuery = '';
            if (courseSearchInput) courseSearchInput.value = '';
            document.querySelectorAll('.filter-pill').forEach(p => p.classList.toggle('active', p.dataset.filter === 'all'));
            renderCourseGrid();
        });
        dashboardGrid.appendChild(noMatch);
        return;
    }

    filteredIds.forEach(cId => {
        const c = savedData.courses[cId];
        if (!c) return;
        if (!c.videos) c.videos = [];
        if (!c.videosProgress) c.videosProgress = {};
        if (!c.notes) c.notes = {};
        if (!c.title) c.title = 'Untitled Course';

        const { totalVids, completed, noteCount, percent, isDone, resumeIdx, nextVideo } = getCourseMetrics(c);
        const title = c.title || 'Untitled Course';
        const thumbnailId = totalVids > 0 && c.videos[0] && FocusTubeSecurity.safeId(c.videos[0].id) ? c.videos[0].id : null;

        const card = document.createElement('div');
        card.className = `course-card${isDone ? ' completed' : ''}`;
        card.innerHTML = `
            <div class="course-card-thumb">
                <div class="card-thumb-badges">
                    <span class="thumb-pill status-pill"></span>
                    <span class="thumb-pill count-pill"></span>
                </div>
            </div>
            <div class="course-card-body">
                <h3 class="course-card-title"></h3>
                <p class="course-card-next"></p>
                <div class="course-card-meta">
                    <span class="meta-summary"></span>
                    <span class="meta-pct">${percent}%</span>
                </div>
                <div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${percent}%"></div></div>
                <div class="card-actions-bar">
                    <span class="card-resume-label"></span>
                    <div class="card-utility-btns">
                        <button type="button" class="overlay-btn rename" title="Rename course">Rename</button>
                        <button type="button" class="overlay-btn export-btn" title="Export Markdown notes">Export</button>
                        <button type="button" class="overlay-btn delete-btn" title="Remove course">Delete</button>
                    </div>
                </div>
            </div>
        `;

        const thumbEl = card.querySelector('.course-card-thumb');
        if (thumbnailId) {
            thumbEl.style.backgroundImage = `url("https://img.youtube.com/vi/${thumbnailId}/mqdefault.jpg")`;
        }

        const statusPill = card.querySelector('.status-pill');
        if (isDone) {
            statusPill.textContent = '✓ Completed';
            statusPill.classList.add('done-pill');
        } else if (completed > 0 || percent > 0) {
            statusPill.textContent = 'In Progress';
        } else {
            statusPill.textContent = 'Ready';
        }

        card.querySelector('.count-pill').textContent = `${totalVids} ${totalVids === 1 ? 'lesson' : 'lessons'}`;

        const titleEl = card.querySelector('.course-card-title');
        titleEl.textContent = title;
        titleEl.title = title;

        const nextEl = card.querySelector('.course-card-next');
        if (isDone) {
            nextEl.textContent = 'All lessons completed';
        } else if (nextVideo) {
            nextEl.textContent = `Lesson ${resumeIdx + 1}: ${nextVideo.title || 'Untitled Video'}`;
        } else {
            nextEl.textContent = 'Open to load playlist lessons';
        }

        const notesSuffix = noteCount > 0 ? ` · ${noteCount} ${noteCount === 1 ? 'note' : 'notes'}` : '';
        card.querySelector('.meta-summary').textContent = `${completed}/${totalVids} done${notesSuffix}`;
        card.querySelector('.card-resume-label').textContent = isDone ? 'Review →' : (completed > 0 ? 'Continue →' : 'Start →');

        // Delete — two-click safety
        const delBtn = card.querySelector('.delete-btn');
        let confirmPending = false;
        delBtn.addEventListener('click', e => {
            e.stopPropagation();
            e.preventDefault();
            if (!confirmPending) {
                confirmPending = true;
                delBtn.textContent = 'Sure?';
                delBtn.classList.add('confirming');
                setTimeout(() => {
                    if (confirmPending) {
                        confirmPending = false;
                        delBtn.textContent = 'Delete';
                        delBtn.classList.remove('confirming');
                    }
                }, 3000);
            } else {
                const removedTitle = c.title;
                delete savedData.courses[cId];
                if (savedData.lastAccessedCourseTitle === removedTitle) {
                    savedData.lastAccessedCourseTitle = '';
                }
                saveToLocalStorage();
                forceCloudSync();
                renderDashboard();
                showToast(`Removed "${removedTitle}"`, 'info');
            }
        });

        const exportBtn = card.querySelector('.export-btn');
        exportBtn.addEventListener('click', e => {
            e.stopPropagation();
            exportCourseNotes(cId);
        });

        const renameBtn = card.querySelector('.rename');
        renameBtn.addEventListener('click', e => {
            e.stopPropagation();
            if (titleEl.querySelector('input')) return;
            const original = savedData.courses[cId].title;
            titleEl.innerHTML = '';
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'inline-edit-input';
            inp.value = original;
            titleEl.appendChild(inp);
            inp.focus();
            inp.select();

            let committed = false;
            const commit = () => {
                if (committed) return;
                committed = true;
                const v = inp.value.trim();
                if (v && v !== original) {
                    savedData.courses[cId].title = v;
                    if (savedData.lastAccessedCourseTitle === original) {
                        savedData.lastAccessedCourseTitle = v;
                    }
                    saveToLocalStorage();
                    showToast('Course renamed', 'success');
                }
                renderDashboard();
            };
            inp.addEventListener('blur', commit);
            inp.addEventListener('keydown', ev => {
                if (ev.key === 'Enter') commit();
                if (ev.key === 'Escape') {
                    committed = true;
                    renderDashboard();
                }
            });
            inp.addEventListener('click', ev => ev.stopPropagation());
        });

        card.addEventListener('click', () => resumeCourse(cId));
        dashboardGrid.appendChild(card);
    });
}

// ========================================
//  IMPORT / LOAD COURSE
// ========================================
function extractPlaylistIdFromInput(rawInput) {
    const trimmed = rawInput.trim();
    if (!trimmed) return '';
    if (trimmed.includes('list=')) {
        try {
            return new URL(trimmed).searchParams.get('list') || '';
        } catch (e) {
            return trimmed.split('list=')[1]?.split('&')[0] || '';
        }
    }
    return trimmed;
}

function showImportError(message) {
    if (importErrorMsg) {
        importErrorMsg.textContent = message;
        importErrorMsg.classList.add('visible');
    } else {
        showToast(message, 'error');
    }
}

function handleNewImport() {
    const inputVal = playlistInput.value.trim();
    const courseName = courseTitleInput.value.trim();
    if (!inputVal) {
        showImportError('Paste a YouTube playlist URL or playlist ID to import.');
        playlistInput.focus();
        return;
    }

    const playlistId = extractPlaylistIdFromInput(inputVal);
    if (!FocusTubeSecurity.safeId(playlistId)) {
        showImportError('Invalid YouTube playlist URL or ID. Look for a URL containing "?list=PL...".');
        playlistInput.focus();
        return;
    }

    // If course already exists, resume it directly without counting against focus limit
    if (!savedData.courses[playlistId]) {
        const activeCount = getActiveCoursesCount();
        if (activeCount >= (savedData.maxCourses || 5)) {
            showFocusWarning();
            return;
        }
    }

    importErrorMsg?.classList.remove('visible');
    loadCourseUI(playlistId, courseName);
}

function resumeCourse(playlistId) {
    loadCourseUI(playlistId, null);
}

function loadCourseUI(playlistId, optionalName) {
    if (!FocusTubeSecurity.safeId(playlistId)) {
        showImportError('Invalid YouTube playlist ID.');
        return;
    }
    currentPlaylistId = playlistId;
    lastSoughtId = "";
    lessonSearchQuery = "";
    notesScope = "lesson";
    if (lessonSearchInput) lessonSearchInput.value = "";
    notesScopeLessonBtn?.classList.add('active');
    notesScopeAllBtn?.classList.remove('active');

    if (savedData.courses[playlistId]) {
        courseData = savedData.courses[playlistId];
        currentVideoIndex = courseData.lastVideoIndex || 0;
        if (optionalName) courseData.title = optionalName;
    } else {
        courseData = {
            id: playlistId,
            title: optionalName || 'Untitled Course',
            videos: [],
            videosProgress: {},
            notes: {},
            lastVideoIndex: 0
        };
        savedData.courses[playlistId] = courseData;
    }

    savedData.lastAccessedCourseTitle = courseData.title;
    syncCurrentCourseToStorage();

    sidebarTitle.innerText = courseData.title;
    updateActiveLessonHeader();
    show(courseScreen);
    videoListEl.innerHTML = '<li class="video-item" style="justify-content:center;color:var(--text-tertiary);padding:2rem;">Loading playlist…</li>';
    initPlaylistPlayer(playlistId);
}

// ========================================
//  STUDY WORKSPACE CONTROLS
// ========================================
toggleSidebarBtn?.addEventListener('click', () => {
    const collapsed = courseScreen.classList.toggle('sidebar-collapsed');
    toggleSidebarBtn.textContent = collapsed ? '☰ Show Lessons' : '☰ Lessons';
});

toggleNotesLayoutBtn?.addEventListener('click', () => {
    const isBottom = courseScreen.classList.toggle('notes-bottom');
    localStorage.setItem('playlearn_notes_layout', isBottom ? 'bottom' : 'side');
    toggleNotesLayoutBtn.textContent = isBottom ? '◫ Side Notes' : '◫ Bottom Notes';
});

prevVideoBtn?.addEventListener('click', () => {
    if (currentVideoIndex > 0) {
        loadSpecificVideo(currentVideoIndex - 1);
    }
});

nextVideoBtn?.addEventListener('click', () => {
    if (courseData.videos && currentVideoIndex < courseData.videos.length - 1) {
        loadSpecificVideo(currentVideoIndex + 1);
    }
});

toggleCompleteBtn?.addEventListener('click', () => {
    if (!courseData.videos || !courseData.videos[currentVideoIndex]) return;
    const vid = courseData.videos[currentVideoIndex];
    if (!courseData.videosProgress[vid.id]) {
        courseData.videosProgress[vid.id] = { watchTime: 0, completed: false };
    }
    const nextDone = !courseData.videosProgress[vid.id].completed;
    courseData.videosProgress[vid.id].completed = nextDone;
    if (!nextDone) {
        courseData.isCompleted = false;
    }
    syncCurrentCourseToStorage();
    renderSidebar();
    updateActiveLessonHeader();
    if (nextDone) {
        showToast('Lesson marked complete', 'success');
        checkCourseCompletion();
    } else {
        showToast('Lesson marked in progress', 'info');
    }
});

lessonSearchInput?.addEventListener('input', () => {
    lessonSearchQuery = lessonSearchInput.value.trim().toLowerCase();
    renderSidebar();
});

notesScopeLessonBtn?.addEventListener('click', () => {
    notesScope = 'lesson';
    notesScopeLessonBtn.classList.add('active');
    notesScopeAllBtn?.classList.remove('active');
    renderNotes();
});

notesScopeAllBtn?.addEventListener('click', () => {
    notesScope = 'course';
    notesScopeAllBtn.classList.add('active');
    notesScopeLessonBtn?.classList.remove('active');
    renderNotes();
});

function updateActiveLessonHeader() {
    const videos = courseData.videos || [];
    const total = videos.length;
    const currentVid = videos[currentVideoIndex];

    if (activeLessonBadge) {
        activeLessonBadge.textContent = total > 0
            ? `Lesson ${currentVideoIndex + 1} of ${total}`
            : 'Loading Playlist';
    }
    if (activeLessonTitle) {
        activeLessonTitle.textContent = currentVid?.title || courseData.title || 'Loading lesson…';
    }
    if (prevVideoBtn) {
        prevVideoBtn.disabled = currentVideoIndex <= 0;
    }
    if (nextVideoBtn) {
        nextVideoBtn.disabled = total === 0 || currentVideoIndex >= total - 1;
    }
    if (toggleCompleteBtn) {
        const isDone = Boolean(currentVid && courseData.videosProgress?.[currentVid.id]?.completed);
        toggleCompleteBtn.disabled = total === 0;
        toggleCompleteBtn.textContent = isDone ? '✓ Completed' : '○ Mark Done';
        toggleCompleteBtn.classList.toggle('is-complete', isDone);
    }
}

// ========================================
//  YOUTUBE PLAYER
// ========================================
function initPlaylistPlayer(playlistId) {
    playerSessionId++;
    if (player && typeof player.destroy === 'function') player.destroy();

    if (!document.getElementById('player')) {
        const wrapper = document.querySelector('.aspect-ratio-wrapper');
        const div = document.createElement('div');
        div.id = 'player';
        wrapper.insertBefore(div, wrapper.firstChild);
    }

    playlistLoaded = false;
    if (typeof YT !== 'undefined' && typeof YT.Player === 'function') {
        player = new YT.Player('player', {
            height: '100%',
            width: '100%',
            host: 'https://www.youtube.com',
            playerVars: {
                playsinline: 1,
                rel: 0,
                modestbranding: 1,
                listType: 'playlist',
                list: playlistId,
                origin: window.location.origin
            },
            events: {
                onReady: onPlayerReady,
                onStateChange: onPlayerStateChange,
                onError: (e) => {
                    console.error("YouTube Player Error:", e.data);
                    const msg = (e.data === 150 || e.data === 101)
                        ? "Embedding restricted. This playlist is private or disabled for external playback by its creator."
                        : "Unable to load playlist. Check your internet connection or verify the playlist URL.";
                    videoListEl.innerHTML = '';
                    const errLi = document.createElement('li');
                    errLi.className = 'video-item error';
                    errLi.style.cssText = 'justify-content:center;color:var(--red);padding:2rem 1rem;text-align:center;';
                    errLi.textContent = msg;
                    videoListEl.appendChild(errLi);
                }
            }
        });
    }

    if (courseData.videos && courseData.videos.length > 0) {
        playlistLoaded = true;
        renderSidebar();
        renderNotes();
        updateActiveLessonHeader();
        setTimeout(() => loadSpecificVideo(currentVideoIndex), 1000);
    }
}

function checkPlaylist() {
    if (playlistLoaded || !player || typeof player.getPlaylist !== 'function') return;
    const pList = player.getPlaylist();
    if (pList && pList.length > 0) {
        playlistLoaded = true;
        checkPlaylistRetries = 0;
        buildCourseData(pList);
    } else if (checkPlaylistRetries < 20) {
        checkPlaylistRetries++;
        const capturedSession = playerSessionId;
        setTimeout(() => {
            if (playerSessionId === capturedSession) checkPlaylist();
        }, 500);
    } else {
        console.warn("Playlist failed to load after 20 retries");
        checkPlaylistRetries = 0;
    }
}

function onPlayerReady() { checkPlaylist(); }

function onPlayerStateChange(event) {
    checkPlaylist();
    if (typeof YT !== 'undefined' && YT.PlayerState && event.data === YT.PlayerState.PLAYING) {
        syncVideoIndex();
        startProgressTracker();
    } else {
        stopProgressTracker();
        saveCurrentProgress();
    }
}

function syncVideoIndex() {
    if (!player || typeof player.getVideoData !== 'function') return;
    const currentId = player.getVideoData()?.video_id;
    const index = courseData.videos.findIndex(v => v.id === currentId);
    if (index !== -1 && index !== currentVideoIndex) {
        currentVideoIndex = index;
        courseData.lastVideoIndex = index;
        syncCurrentCourseToStorage();
        renderSidebar();
        renderNotes();
        updateActiveLessonHeader();
    }

    if (currentId && currentId !== lastSoughtId) {
        lastSoughtId = currentId;
        const progress = courseData.videosProgress[currentId];
        if (progress && progress.watchTime > 0 && !progress.completed) {
            setTimeout(() => {
                if (player && typeof player.seekTo === 'function') {
                    player.seekTo(progress.watchTime, true);
                }
            }, 600);
        }
    }
    if (index !== -1 && (!courseData.videos[index].title || courseData.videos[index].title.startsWith('Video '))) {
        const vData = player.getVideoData();
        if (vData && vData.title) {
            courseData.videos[index].title = vData.title;
            syncCurrentCourseToStorage();
            renderSidebar();
            updateActiveLessonHeader();
        }
    }
}

async function buildCourseData(videoIdsList) {
    if (courseData.videos && courseData.videos.length > 0) return;
    courseData.videos = videoIdsList.map((id, i) => ({ id, title: `Video ${i + 1}` }));
    currentVideoIndex = 0;

    const hasCustomTitle = courseData.title && courseData.title !== 'Untitled Course';
    if (!hasCustomTitle) courseData.title = 'Untitled Course';

    savedData.lastAccessedCourseTitle = courseData.title;
    sidebarTitle.innerText = courseData.title;
    syncCurrentCourseToStorage();
    renderSidebar();
    renderNotes();
    updateActiveLessonHeader();

    const fetchTitle = async (vid, idx) => {
        try {
            const r = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${vid.id}`);
            const data = await r.json();
            if (data?.title) courseData.videos[idx].title = data.title;
        } catch (e) {}
    };
    for (let i = 0; i < courseData.videos.length; i += 3) {
        const batch = courseData.videos.slice(i, i + 3);
        await Promise.all(batch.map((vid, j) => fetchTitle(vid, i + j)));
        renderSidebar();
        updateActiveLessonHeader();
        if (i + 3 < courseData.videos.length) {
            await new Promise(r => setTimeout(r, 150));
        }
    }
    syncCurrentCourseToStorage();
}

// ========================================
//  CURRICULUM SIDEBAR
// ========================================
function renderSidebar() {
    if (!courseData.videos || !courseData.videos.length) return;
    videoListEl.innerHTML = '';
    let completedCount = 0;

    courseData.videos.forEach((vid, index) => {
        const progress = courseData.videosProgress[vid.id];
        const done = Boolean(progress && progress.completed);
        if (done) completedCount++;

        if (lessonSearchQuery && !(vid.title || '').toLowerCase().includes(lessonSearchQuery)) {
            return;
        }

        const lessonNotes = courseData.notes?.[vid.id]?.length || 0;
        const li = document.createElement('li');
        li.className = `video-item${index === currentVideoIndex ? ' active' : ''}`;
        li.innerHTML = `
            <span class="video-index">${String(index + 1).padStart(2, '0')}</span>
            <div class="video-thumbnail"></div>
            <div class="video-info">
                <span class="video-title"></span>
                <div class="video-meta-row">
                    <span class="video-status${done ? ' is-done' : ''}">${done ? '✓ Done' : (progress && progress.watchTime > 0 ? '◔ In progress' : '○ Not started')}</span>
                    <span class="video-note-pill" style="display:none;"></span>
                </div>
            </div>
        `;
        const videoTitle = li.querySelector('.video-title');
        videoTitle.textContent = vid.title;
        videoTitle.title = vid.title;

        if (lessonNotes > 0) {
            const notePill = li.querySelector('.video-note-pill');
            notePill.textContent = `${lessonNotes} ${lessonNotes === 1 ? 'note' : 'notes'}`;
            notePill.style.display = 'inline-block';
        }

        if (FocusTubeSecurity.safeId(vid.id)) {
            li.querySelector('.video-thumbnail').style.backgroundImage = `url("https://img.youtube.com/vi/${vid.id}/default.jpg")`;
        }
        li.addEventListener('click', () => loadSpecificVideo(index));
        videoListEl.appendChild(li);
    });

    if (videoListEl.children.length === 0 && lessonSearchQuery) {
        const emptyLi = document.createElement('li');
        emptyLi.style.cssText = 'padding:1.5rem 1rem;text-align:center;color:var(--text-tertiary);font-size:0.8rem;';
        emptyLi.textContent = 'No lessons match your filter.';
        videoListEl.appendChild(emptyLi);
    }

    const total = courseData.videos.length;
    const pct = Math.round((completedCount / total) * 100);
    totalProgressBar.style.width = `${pct}%`;
    progressText.innerText = `${pct}%`;
    if (sidebarLessonCount) {
        sidebarLessonCount.textContent = `${completedCount} / ${total} completed`;
    }
}

function loadSpecificVideo(index) {
    if (!courseData.videos || index < 0 || index >= courseData.videos.length) return;
    currentVideoIndex = index;
    courseData.lastVideoIndex = index;
    currentVideoFill.style.width = '0%';
    syncCurrentCourseToStorage();
    renderSidebar();
    renderNotes();
    updateActiveLessonHeader();
    const activeItem = videoListEl.querySelector('.video-item.active');
    activeItem?.scrollIntoView({ block: 'nearest' });
    if (player && typeof player.playVideoAt === 'function') player.playVideoAt(index);
}

// ========================================
//  PROGRESS TRACKING
// ========================================
function startProgressTracker() {
    stopProgressTracker();
    progressTracker = setInterval(() => {
        saveCurrentProgress();
        updateCurrentVideoBar();
        savedData.totalStudyTime += 1;
        totalTimeStat.innerText = formatHoursMins(savedData.totalStudyTime) + ' studied';
        activityTime.innerText = formatHoursMins(savedData.totalStudyTime);
    }, 1000);
    studySessionInterval = setInterval(saveToLocalStorage, 30000);
}

function stopProgressTracker() {
    if (progressTracker) { clearInterval(progressTracker); progressTracker = null; }
    if (studySessionInterval) { clearInterval(studySessionInterval); studySessionInterval = null; }
}

function saveCurrentProgress() {
    if (!player || typeof player.getCurrentTime !== 'function' || !courseData.videos || !courseData.videos.length) return;
    const currentVid = courseData.videos[currentVideoIndex];
    if (!currentVid) return;
    const t = Math.floor(player.getCurrentTime());
    const d = Math.floor(player.getDuration());
    const vid = currentVid.id;
    if (!courseData.videosProgress[vid]) courseData.videosProgress[vid] = { watchTime: 0, completed: false };
    courseData.videosProgress[vid].watchTime = t;
    if (d > 0 && t / d > 0.9) {
        if (!courseData.videosProgress[vid].completed) {
            courseData.videosProgress[vid].completed = true;
            renderSidebar();
            updateActiveLessonHeader();
            checkCourseCompletion();
        }
    }
}

function checkCourseCompletion() {
    if (courseData.isCompleted) return;
    if (!courseData.videos || courseData.videos.length === 0) return;

    const allDone = courseData.videos.every(v =>
        courseData.videosProgress[v.id] && courseData.videosProgress[v.id].completed
    );

    if (allDone) {
        courseData.isCompleted = true;
        syncCurrentCourseToStorage();
        triggerCelebration();
    }
}

function triggerCelebration() {
    if (typeof confetti === 'function') {
        const duration = 2600;
        const end = Date.now() + duration;

        (function frame() {
            confetti({
                particleCount: 4,
                angle: 60,
                spread: 55,
                origin: { x: 0 },
                colors: ['#128396', '#10b981', '#f59e0b']
            });
            confetti({
                particleCount: 4,
                angle: 120,
                spread: 55,
                origin: { x: 1 },
                colors: ['#128396', '#10b981', '#f59e0b']
            });

            if (Date.now() < end) {
                requestAnimationFrame(frame);
            }
        }());
    }

    let totalSecs = 0;
    Object.values(courseData.videosProgress).forEach(p => { totalSecs += (p.watchTime || 0); });
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    compTime.innerText = `${h}h ${m}m`;

    let noteCount = 0;
    Object.values(courseData.notes).forEach(cat => { noteCount += cat.length; });
    compNotes.innerText = noteCount;

    setTimeout(() => {
        completionModal.classList.add('active');
    }, 800);
}

function showFocusWarning() {
    const max = savedData.maxCourses || 5;
    focusWarningDesc.innerText = `You set an active focus limit of ${max} courses to prevent tutorial overload. Select an active course below to resume and finish it, or remove one from your workspace.`;

    focusCourseList.innerHTML = '';
    Object.entries(savedData.courses).forEach(([cId, c]) => {
        if (!c) return;
        const { percent, isDone } = getCourseMetrics(c);
        if (isDone && Object.keys(savedData.courses).length > max) return;

        const item = document.createElement('div');
        item.className = 'focus-course-item';
        item.innerHTML = `
            <span class="course-dot"></span>
            <span class="focus-course-title"></span>
            <span class="course-pct">${percent}% done</span>
        `;
        item.querySelector('.focus-course-title').textContent = c.title || 'Untitled Course';
        item.addEventListener('click', () => {
            focusWarningModal.classList.remove('active');
            resumeCourse(cId);
        });
        focusCourseList.appendChild(item);
    });

    focusWarningModal.classList.add('active');
}

closeFocusBtn.addEventListener('click', () => {
    focusWarningModal.classList.remove('active');
});

closeCompletionBtn.addEventListener('click', () => {
    completionModal.classList.remove('active');
    renderDashboard();
});

function updateCurrentVideoBar() {
    if (!player || typeof player.getCurrentTime !== 'function') return;
    const t = player.getCurrentTime();
    const d = player.getDuration();
    if (d > 0) currentVideoFill.style.width = `${(t / d) * 100}%`;
}

// ========================================
//  NOTES (TIMESTAMPED, EDITABLE, DUAL-SCOPE)
// ========================================
function parseTimestampPrefix(rawText) {
    const hms = rawText.match(/^\[(\d+):(\d{2}):(\d{2})\]\s*/);
    if (hms) {
        return {
            seconds: parseInt(hms[1], 10) * 3600 + parseInt(hms[2], 10) * 60 + parseInt(hms[3], 10),
            cleanedText: rawText.slice(hms[0].length)
        };
    }
    const ms = rawText.match(/^\[(\d+):(\d{2})\]\s*/);
    if (ms) {
        return {
            seconds: parseInt(ms[1], 10) * 60 + parseInt(ms[2], 10),
            cleanedText: rawText.slice(ms[0].length)
        };
    }
    return null;
}

addTimestampBtn.addEventListener('click', () => {
    if (!player || typeof player.getCurrentTime !== 'function') return;
    const time = Math.floor(player.getCurrentTime() || 0);
    const cleaned = notesInput.value.replace(/^\[\d+(?::\d{2}){1,2}\]\s*/, '');
    notesInput.value = `[${formatTime(time)}] ` + cleaned;
    notesInput.focus();
    if (typeof player.pauseVideo === 'function') player.pauseVideo();
});

function handleSaveNote() {
    const raw = notesInput.value.trim();
    if (!raw || !courseData.videos || !courseData.videos.length) return;

    const parsed = parseTimestampPrefix(raw);
    const time = parsed
        ? parsed.seconds
        : Math.floor(player?.getCurrentTime?.() || 0);
    const bodyText = parsed ? parsed.cleanedText.trim() : raw;
    if (!bodyText) return;

    const videoId = courseData.videos[currentVideoIndex].id;
    if (!courseData.notes[videoId]) courseData.notes[videoId] = [];
    courseData.notes[videoId].push({ time, text: bodyText });
    courseData.notes[videoId].sort((a, b) => a.time - b.time);
    syncCurrentCourseToStorage();
    renderNotes();
    renderSidebar();
    notesInput.value = '';
    showToast(`Saved note at ${formatTime(time)}`, 'success');
}

saveNoteBtn.addEventListener('click', handleSaveNote);
notesInput.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleSaveNote();
    }
});

function renderNotes() {
    notesListEl.innerHTML = '';
    if (!courseData.videos || !courseData.videos.length) return;

    const entries = [];
    if (notesScope === 'course') {
        courseData.videos.forEach((vid, vIdx) => {
            const vidNotes = courseData.notes[vid.id] || [];
            vidNotes.forEach((note, nIdx) => {
                entries.push({ videoId: vid.id, videoIndex: vIdx, videoTitle: vid.title, note, noteIndex: nIdx });
            });
        });
    } else {
        const currentVid = courseData.videos[currentVideoIndex];
        if (currentVid) {
            (courseData.notes[currentVid.id] || []).forEach((note, nIdx) => {
                entries.push({
                    videoId: currentVid.id,
                    videoIndex: currentVideoIndex,
                    videoTitle: currentVid.title,
                    note,
                    noteIndex: nIdx
                });
            });
        }
    }

    if (!entries.length) {
        const emptyMsg = document.createElement('p');
        emptyMsg.className = 'notes-empty';
        emptyMsg.textContent = notesScope === 'course'
            ? 'No notes captured in this course yet. Click Timestamp while watching to anchor notes to key moments.'
            : 'No notes for this lesson yet. Click Timestamp or press Ctrl/⌘ + Enter to save a note.';
        notesListEl.appendChild(emptyMsg);
        return;
    }

    entries.forEach(({ videoId, videoIndex, videoTitle, note, noteIndex }) => {
        const div = document.createElement('div');
        div.className = 'note-item';
        div.innerHTML = `
            <div class="note-item-top">
                <div class="note-meta-left">
                    <span class="note-timestamp"></span>
                    <span class="note-lesson-tag" style="display:none;"></span>
                </div>
                <div class="note-item-actions">
                    <button type="button" class="note-edit-btn" title="Edit note">Edit</button>
                    <button type="button" class="note-delete-btn" title="Delete note">×</button>
                </div>
            </div>
            <p class="note-text"></p>
        `;

        const timestamp = div.querySelector('.note-timestamp');
        const safeTime = typeof note.time === 'number' && Number.isFinite(note.time) && note.time >= 0 ? note.time : 0;
        timestamp.textContent = formatTime(safeTime);
        timestamp.addEventListener('click', () => {
            if (videoIndex !== currentVideoIndex) {
                loadSpecificVideo(videoIndex);
                setTimeout(() => jumpToTime(safeTime), 700);
            } else {
                jumpToTime(safeTime);
            }
        });

        if (notesScope === 'course') {
            const lessonTag = div.querySelector('.note-lesson-tag');
            lessonTag.textContent = `L${videoIndex + 1} · ${videoTitle || ''}`;
            lessonTag.style.display = 'inline';
        }

        const textEl = div.querySelector('.note-text');
        textEl.textContent = note.text;

        div.querySelector('.note-edit-btn').addEventListener('click', () => {
            if (div.querySelector('textarea')) return;
            const editor = document.createElement('textarea');
            editor.value = note.text;
            editor.style.marginTop = '0.25rem';
            textEl.style.display = 'none';
            div.appendChild(editor);
            editor.focus();

            const finishEdit = (save) => {
                if (save) {
                    const updated = editor.value.trim();
                    if (updated && courseData.notes[videoId]?.[noteIndex]) {
                        courseData.notes[videoId][noteIndex].text = updated;
                        syncCurrentCourseToStorage();
                        showToast('Note updated', 'success');
                    }
                }
                renderNotes();
            };

            editor.addEventListener('blur', () => finishEdit(true));
            editor.addEventListener('keydown', ev => {
                if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                    ev.preventDefault();
                    editor.blur();
                } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    finishEdit(false);
                }
            });
        });

        div.querySelector('.note-delete-btn').addEventListener('click', () => {
            if (!courseData.notes[videoId]) return;
            courseData.notes[videoId].splice(noteIndex, 1);
            syncCurrentCourseToStorage();
            renderNotes();
            renderSidebar();
            showToast('Note deleted', 'info');
        });

        notesListEl.appendChild(div);
    });
}

function jumpToTime(time) {
    if (player && typeof player.seekTo === 'function') {
        player.seekTo(time, true);
        if (typeof player.playVideo === 'function') player.playVideo();
    }
}

// ========================================
//  STORAGE
// ========================================
function syncCurrentCourseToStorage() {
    savedData.courses[currentPlaylistId] = courseData;
    saveToLocalStorage();
}

function saveToLocalStorage() {
    if (dataRecoveryRequired) return;
    try {
        localStorage.setItem('playlearn_data', JSON.stringify(savedData));
    } catch (e) {
        console.warn("localStorage quota exceeded", e);
    }
    if (savedData.authLevel === 'cloud' && isFirebaseConfigured) {
        if (!cloudSyncTimer) {
            cloudSyncTimer = setTimeout(() => {
                cloudSyncTimer = null;
                const user = getCurrentFirebaseUser();
                if (user) {
                    AuthService.syncDataToCloud(user.uid);
                }
            }, 60000);
        }
    }
}

function forceCloudSync() {
    if (dataRecoveryRequired) return;
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    if (savedData.authLevel === 'cloud' && isFirebaseConfigured) {
        const user = getCurrentFirebaseUser();
        if (user) AuthService.syncDataToCloud(user.uid);
    }
}

// ========================================
//  STUDY GUIDE EXPORT & UTILS
// ========================================
document.getElementById('export-notes-btn').addEventListener('click', () => {
    exportCourseNotes(currentPlaylistId);
});

function exportCourseNotes(courseId) {
    const course = savedData.courses[courseId];
    if (!course) return;

    const { totalVids, completed, percent } = getCourseMetrics(course);
    let md = `# ${course.title}\n`;
    md += `*Generated by FocusTube Study Guide — ${new Date().toLocaleDateString()}*  \n`;
    md += `*Progress: ${completed}/${totalVids} lessons completed (${percent}%)*\n\n---\n\n`;

    let hasNotes = false;
    (course.videos || []).forEach((vid, idx) => {
        const notes = course.notes?.[vid.id];
        if (notes && notes.length > 0) {
            hasNotes = true;
            const isDone = course.videosProgress?.[vid.id]?.completed;
            md += `## ${isDone ? '[x]' : '[ ]'} Lesson ${idx + 1}: ${vid.title}\n\n`;
            notes.forEach(note => {
                const safeSecs = Math.max(0, Math.floor(Number(note.time) || 0));
                const ytLink = FocusTubeSecurity.safeId(vid.id)
                    ? `https://www.youtube.com/watch?v=${vid.id}&t=${safeSecs}s`
                    : '';
                const stamp = ytLink
                    ? `[**${formatTime(safeSecs)}**](${ytLink})`
                    : `**[${formatTime(safeSecs)}]**`;
                md += `- ${stamp} — ${note.text}\n`;
            });
            md += `\n`;
        }
    });

    if (!hasNotes) {
        showToast("No notes captured for this course yet.", "info");
        return;
    }

    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(course.title || 'Course').replace(/[^a-z0-9]/gi, '_')}_Study_Guide.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported Markdown study guide", "success");
}

function formatTime(s) {
    const total = Math.max(0, Math.floor(Number(s) || 0));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = String(total % 60).padStart(2, '0');
    if (hrs > 0) {
        return `${hrs}:${String(mins).padStart(2, '0')}:${secs}`;
    }
    return `${mins}:${secs}`;
}

function formatHoursMins(s) {
    const total = Math.max(0, Math.floor(Number(s) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${total}s`;
}
