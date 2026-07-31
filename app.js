/* app.js */
/* Main JS Controller for PBR VITS AI Face Verification & Attendance System */

// Configuration & Constants
const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/';
const DISTANCE_THRESHOLD = 0.53; // Lower means stricter matching
let db = null;
let currentStream = null;
let isModelsLoaded = false;
let isCameraActive = false;
let scanMode = 'verify'; // 'verify' or 'capture'
let scanIntervalId = null;
let registeredStudentsCached = [];
let faceMatcher = null;
let attendanceChartInstance = null;

// Liveness Tracking states
let livenessTracker = {}; // key: rollNo -> { blinked: false, smiled: false, lastActive: timestamp }

// Temporary storage for photo capture on registration
let tempCapturedImageBase64 = null;
let tempCapturedDescriptor = null;

// Settings Toggles
const elToggleLiveness = document.getElementById('toggle-liveness');
const elToggleMultiface = document.getElementById('toggle-multiface');
const elToggleVoice = document.getElementById('toggle-voice');
const elLivenessHud = document.getElementById('liveness-hud-overlay');
const elEarFill = document.getElementById('ear-fill');
const elEarVal = document.getElementById('ear-val');
const elMarFill = document.getElementById('mar-fill');
const elMarVal = document.getElementById('mar-val');
const elLivenessPrompt = document.getElementById('liveness-prompt-msg');

// HTML Elements
const elTime = document.getElementById('current-time');
const elDate = document.getElementById('current-date');
const elStatusPill = document.getElementById('system-status');
const elStatusDot = elStatusPill.querySelector('.status-dot');
const elStatusLabel = elStatusPill.querySelector('.status-label');
const elWebcam = document.getElementById('webcam');
const elOverlay = document.getElementById('overlay');
const elCameraLoading = document.getElementById('camera-loading');
const elResultCard = document.getElementById('result-card');
const elResultIcon = document.getElementById('result-icon');
const elResultTitle = document.getElementById('result-status-title');
const elResultDesc = document.getElementById('result-status-desc');
const elResultStudentInfo = document.getElementById('result-student-info');
const elResName = document.getElementById('res-name');
const elResRoll = document.getElementById('res-roll');
const elResBranch = document.getElementById('res-branch');

// Control Buttons
const elBtnModeScan = document.getElementById('btn-mode-scan');
const elBtnModeManual = document.getElementById('btn-mode-manual');
const elBtnCapture = document.getElementById('btn-capture-snapshot');
const elBtnUploadTrigger = document.getElementById('btn-file-upload-trigger');
const elFileInput = document.getElementById('reg-image-file');
const elCapturePreview = document.getElementById('capture-preview-img');
const elCaptureStatusOverlay = document.getElementById('capture-status-overlay');
const elRegForm = document.getElementById('registration-form');

// Tab Navigation
const tabButtons = document.querySelectorAll('.tab-btn');
const tabContents = document.querySelectorAll('.tab-content');

// Stats Counters
const elStatTotal = document.getElementById('stat-total-students');
const elStatPresent = document.getElementById('stat-present-today');
const elStatRate = document.getElementById('stat-attendance-rate');
const elBranchStatsBars = document.getElementById('branch-stats-bars');

// Table lists
const elDirectoryBody = document.getElementById('directory-table-body');
const elDirectoryEmpty = document.getElementById('directory-empty-state');
const elLogsBody = document.getElementById('logs-table-body');
const elLogsEmpty = document.getElementById('logs-empty-state');

// Search & Filters
const elDirSearch = document.getElementById('dir-search');
const elFilterDate = document.getElementById('filter-date');
const elFilterBranch = document.getElementById('filter-branch');
const elFilterSearch = document.getElementById('filter-search');
const elBtnExport = document.getElementById('btn-export-csv');

// --- Initialization ---
window.addEventListener('DOMContentLoaded', async () => {
    // 1. Initialize Date & Live Clock
    updateClock();
    setInterval(updateClock, 1000);
    
    // Set default date filter to today
    const todayStr = getTodayDateString();
    elFilterDate.value = todayStr;
    
    // 2. Initialize IndexedDB
    try {
        db = await initDB();
        console.log("IndexedDB initialized successfully.");
        // Load data from DB
        await refreshDirectory();
        await refreshAttendanceLogs();
        await updateDashboardStats();
    } catch (err) {
        console.error("Failed to initialize database:", err);
        showSystemStatus("Database Error", "error");
        return;
    }

    // 3. Initialize Lucide Icons
    lucide.createIcons();

    // 4. Set up Event Listeners
    setupEventListeners();

    // 5. Load face-api.js AI Models
    await loadAIModels();
});

// --- System Clock Utility ---
function updateClock() {
    const now = new Date();
    elTime.textContent = now.toLocaleTimeString('en-US', { hour12: true });
    
    const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
    elDate.textContent = now.toLocaleDateString('en-US', options);
}

function getTodayDateString() {
    const d = new Date();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const year = d.getFullYear();
    return `${year}-${month}-${day}`;
}

// --- IndexedDB Database Layer ---
function initDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('VITSFaceVerificationDB', 2);
        
        request.onupgradeneeded = (e) => {
            const dbInstance = e.target.result;
            // Store 1: Students Directory
            if (!dbInstance.objectStoreNames.contains('students')) {
                dbInstance.createObjectStore('students', { keyPath: 'rollNo' });
            }
            // Store 2: Attendance Logs
            if (!dbInstance.objectStoreNames.contains('attendance')) {
                const attStore = dbInstance.createObjectStore('attendance', { keyPath: 'id', autoIncrement: true });
                attStore.createIndex('date', 'date', { unique: false });
                attStore.createIndex('rollNo_date', ['rollNo', 'date'], { unique: false });
            }
        };

        request.onsuccess = (e) => resolve(e.target.result);
        request.onerror = (e) => reject(e.target.error);
    });
}

// DB Core Operations
function dbGetAll(storeName) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readonly');
        const store = transaction.objectStore(storeName);
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function dbGet(storeName, key) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readonly');
        const store = transaction.objectStore(storeName);
        const request = store.get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function dbPut(storeName, data) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readwrite');
        const store = transaction.objectStore(storeName);
        const request = store.put(data);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function dbDelete(storeName, key) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readwrite');
        const store = transaction.objectStore(storeName);
        const request = store.delete(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// Find attendance by roll number and date
function dbGetAttendanceForStudentToday(rollNo, dateStr) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction('attendance', 'readonly');
        const store = transaction.objectStore('attendance');
        const index = store.index('rollNo_date');
        const request = index.getAll([rollNo, dateStr]);
        request.onsuccess = () => {
            resolve(request.result.length > 0 ? request.result[0] : null);
        };
        request.onerror = () => reject(request.error);
    });
}

// --- Text-to-Speech Engine (Web Speech API) ---
function speakAnnouncement(text) {
    if (!elToggleVoice.checked) return;
    try {
        if ('speechSynthesis' in window) {
            // Cancel current speech to prevent queue build up
            window.speechSynthesis.cancel();
            
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.rate = 1.05;
            utterance.pitch = 1.0;
            
            // Try to set a premium sounding system voice
            const voices = window.speechSynthesis.getVoices();
            const preferredVoice = voices.find(v => v.lang.startsWith('en') && (v.name.includes('Google') || v.name.includes('Natural') || v.name.includes('Zira')));
            if (preferredVoice) {
                utterance.voice = preferredVoice;
            }
            
            window.speechSynthesis.speak(utterance);
        }
    } catch (e) {
        console.warn("TTS Speech Synthesis failed:", e);
    }
}

// --- Sound Effects Generator (Web Audio API) ---
function playBeep(type) {
    try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        const ctx = new AudioContext();
        
        switch (type) {
            case 'success':
                // High double beep
                beep(ctx, 523.25, 0.08, 0);       // C5
                beep(ctx, 659.25, 0.12, 0.09);    // E5
                break;
            case 'already':
                // Neutral triple notification beep
                beep(ctx, 440, 0.07, 0);          // A4
                beep(ctx, 440, 0.07, 0.10);       // A4
                break;
            case 'denied':
                // Deep buzzer sound
                beep(ctx, 130.81, 0.35, 0, 'sawtooth'); // C3
                break;
        }
    } catch (e) {
        console.warn("Audio Context not allowed or failed to play beep:", e);
    }
}

function beep(ctx, freq, duration, startTime, type = 'sine') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime + startTime);
    
    gain.gain.setValueAtTime(0.12, ctx.currentTime + startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startTime + duration);
    
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    osc.start(ctx.currentTime + startTime);
    osc.stop(ctx.currentTime + startTime + duration);
}

// --- Face AI Model Loader ---
async function loadAIModels() {
    try {
        showSystemStatus("Loading AI Models...", "connecting");
        
        // Load SSD Mobilenet, Landmarks, and Face Recognition Models
        await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL);
        await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
        await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
        
        isModelsLoaded = true;
        console.log("AI Models loaded successfully from CDN.");
        showSystemStatus("System Ready", "ready");
        
        // Start camera feed once models are loaded
        await startCamera();
        
        // Start automatic verification loop
        startVerificationLoop();
    } catch (err) {
        console.error("Error loading face-api models:", err);
        showSystemStatus("AI Models Load Error", "error");
        alert("Failed to load AI face recognition models from the CDN. Please check your internet connection.");
    }
}

function showSystemStatus(text, state) {
    elStatusLabel.textContent = text;
    elStatusPill.className = `status-pill status-${state}`;
}

// --- Camera Controller ---
async function startCamera() {
    elCameraLoading.style.display = 'flex';
    try {
        if (currentStream) {
            stopCamera();
        }
        
        const constraints = {
            video: {
                width: { ideal: 640 },
                height: { ideal: 480 },
                facingMode: 'user'
            },
            audio: false
        };
        
        currentStream = await navigator.mediaDevices.getUserMedia(constraints);
        elWebcam.srcObject = currentStream;
        
        // Wait for video meta to load
        await new Promise((resolve) => {
            elWebcam.onloadedmetadata = () => {
                resolve();
            };
        });
        
        elWebcam.play();
        isCameraActive = true;
        elCameraLoading.style.display = 'none';
        
        // Resize overlay canvas to match video
        resizeOverlayCanvas();
        window.addEventListener('resize', resizeOverlayCanvas);
    } catch (err) {
        console.error("Error opening webcam stream:", err);
        elCameraLoading.style.display = 'flex';
        elCameraLoading.querySelector('p').textContent = "Camera Access Denied or Missing. Check browser permissions.";
        elCameraLoading.querySelector('.loader-spinner').style.display = 'none';
        showSystemStatus("Camera Offline", "error");
    }
}

function stopCamera() {
    if (currentStream) {
        currentStream.getTracks().forEach(track => track.stop());
        currentStream = null;
    }
    elWebcam.srcObject = null;
    isCameraActive = false;
    window.removeEventListener('resize', resizeOverlayCanvas);
}

function resizeOverlayCanvas() {
    if (!elWebcam || !elOverlay) return;
    const width = elWebcam.clientWidth;
    const height = elWebcam.clientHeight;
    elOverlay.width = width;
    elOverlay.height = height;
}

// --- TAB NAVIGATION EVENT ---
function setupEventListeners() {
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tabId = btn.getAttribute('data-tab');
            
            // Switch tabs active classes
            tabButtons.forEach(b => b.classList.remove('active'));
            tabContents.forEach(c => c.classList.remove('active'));
            
            btn.classList.add('active');
            const targetContent = document.getElementById(tabId);
            if (targetContent) {
                targetContent.classList.add('active');
            }
            
            // If returning to dashboard/scanner, ensure verification loop is active
            if (tabId === 'tab-dashboard') {
                setScanMode('verify');
                // Re-render trend chart in case logs were updated
                setTimeout(renderTrendChart, 100);
            } else if (tabId === 'tab-registration') {
                setScanMode('capture');
            } else {
                // Other tabs don't need real-time scan running
                stopVerificationLoop();
            }
        });
    });

    // Scan Mode selectors
    elBtnModeScan.addEventListener('click', () => setScanMode('verify'));
    elBtnModeManual.addEventListener('click', () => setScanMode('capture'));

    // Settings switches listeners
    elToggleLiveness.addEventListener('change', () => {
        elLivenessHud.style.display = elToggleLiveness.checked && scanMode === 'verify' ? 'flex' : 'none';
    });

    // Capture Buttons
    elBtnCapture.addEventListener('click', captureSnapshot);
    elBtnUploadTrigger.addEventListener('click', () => elFileInput.click());
    elFileInput.addEventListener('change', handleFileImageUpload);

    // Registration Form submit
    elRegForm.addEventListener('submit', handleRegistrationSubmit);

    // Directory Search filter
    elDirSearch.addEventListener('input', () => filterDirectoryList(elDirSearch.value));

    // Logs filters
    elFilterDate.addEventListener('change', refreshAttendanceLogs);
    elFilterBranch.addEventListener('change', refreshAttendanceLogs);
    elFilterSearch.addEventListener('input', refreshAttendanceLogs);
    
    // Export logs button
    elBtnExport.addEventListener('click', exportLogsToCSV);
}

// Change scanning mode
function setScanMode(mode) {
    scanMode = mode;
    
    // UI states
    if (mode === 'verify') {
        elBtnModeScan.className = "btn btn-primary active";
        elBtnModeManual.className = "btn btn-outline";
        elBtnCapture.style.display = 'none';
        elBtnUploadTrigger.style.display = 'none';
        document.querySelector('.scan-laser').style.display = 'block';
        
        // Show liveness HUD if toggle is checked
        elLivenessHud.style.display = elToggleLiveness.checked ? 'flex' : 'none';
        resetResultCard();
        
        startVerificationLoop();
    } else {
        elBtnModeScan.className = "btn btn-outline";
        elBtnModeManual.className = "btn btn-primary active";
        elBtnCapture.style.display = 'inline-flex';
        elBtnUploadTrigger.style.display = 'inline-flex';
        document.querySelector('.scan-laser').style.display = 'none';
        elLivenessHud.style.display = 'none';
        
        // Stop recognition and clear canvas
        stopVerificationLoop();
        clearOverlay();
        
        elResultCard.className = "verification-display result-ready";
        elResultTitle.textContent = "Photo Capture Mode";
        elResultDesc.textContent = "Position student and click 'Capture Snapshot' or upload a photo below.";
        elResultStudentInfo.style.display = 'none';
    }
}

// --- Face Verification Scanning Loop ---
function startVerificationLoop() {
    if (!isModelsLoaded || !isCameraActive) return;
    
    if (scanIntervalId) {
        clearInterval(scanIntervalId);
    }
    
    // Clear status cards
    resetResultCard();

    let isProcessing = false;

    scanIntervalId = setInterval(async () => {
        // Prevent overlapping runs
        if (isProcessing) return;
        
        // In Single-Face mode, if we are showing a success/duplicate message, hold scanning briefly
        if (!elToggleMultiface.checked && (elResultCard.classList.contains('result-success') || elResultCard.classList.contains('result-already'))) {
            return;
        }

        isProcessing = true;

        try {
            // Get Canvas Display Details
            const displaySize = { width: elOverlay.width, height: elOverlay.height };
            
            // Check Multi-Face toggle
            if (elToggleMultiface.checked) {
                // MULTI-FACE CONCURRENT SCANNING
                const detections = await faceapi.detectAllFaces(elWebcam, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
                    .withFaceLandmarks()
                    .withFaceDescriptors();

                clearOverlay();

                if (detections && detections.length > 0) {
                    const resizedDetections = faceapi.resizeResults(detections, displaySize);
                    
                    for (const detection of resizedDetections) {
                        const bestMatch = matchFaceDescriptor(detection.descriptor);
                        
                        if (bestMatch && bestMatch.distance < DISTANCE_THRESHOLD) {
                            const student = bestMatch.student;
                            const rollNo = student.rollNo;
                            
                            // Check liveness if toggled
                            let livenessPassed = true;
                            if (elToggleLiveness.checked) {
                                livenessPassed = processLivenessMetrics(rollNo, detection.landmarks);
                            }
                            
                            drawMultiFaceBoundingBox(detection, student.name, livenessPassed);
                            
                            if (livenessPassed) {
                                // Silent automatic logger in multi-face mode to prevent overlapping alert prompts
                                await processAttendanceVerificationSilent(student);
                            }
                        } else {
                            // Unrecognized multi-face bounding box
                            drawMultiFaceBoundingBox(detection, "Unknown Face", false);
                        }
                    }
                }
            } else {
                // SINGLE-FACE SCANNING (With advanced HUD and full audio prompts)
                const detection = await faceapi.detectSingleFace(elWebcam, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
                    .withFaceLandmarks()
                    .withFaceDescriptor();

                clearOverlay();

                if (detection) {
                    const resizedDetection = faceapi.resizeResults(detection, displaySize);
                    
                    // Draw bounding box
                    drawCustomBoundingBox(resizedDetection);
                    
                    // Perform Match
                    if (registeredStudentsCached.length > 0) {
                        const bestMatch = matchFaceDescriptor(detection.descriptor);
                        
                        if (bestMatch && bestMatch.distance < DISTANCE_THRESHOLD) {
                            const student = bestMatch.student;
                            const rollNo = student.rollNo;
                            
                            // Check liveness
                            let livenessPassed = true;
                            if (elToggleLiveness.checked) {
                                // Update liveness HUD bars
                                updateLivenessHudBars(detection.landmarks);
                                livenessPassed = processLivenessMetrics(rollNo, detection.landmarks);
                            }
                            
                            if (livenessPassed) {
                                await processAttendanceVerification(student);
                            } else {
                                // Liveness Test Pending
                                elResultCard.className = "verification-display result-scanning";
                                elResultIcon.setAttribute('data-lucide', 'scan-face');
                                lucide.createIcons();
                                elResultTitle.textContent = "Liveness Scan Pending";
                                elResultDesc.textContent = `Identified: ${student.name}. Please blink eyes or smile to log.`;
                                elLivenessPrompt.textContent = "Action Required: Blink Eyes or Smile";
                                elLivenessPrompt.style.color = "var(--status-warning)";
                            }
                        } else {
                            // Unrecognized
                            elResultCard.className = "verification-display result-denied";
                            elResultIcon.setAttribute('data-lucide', 'user-x');
                            lucide.createIcons();
                            elResultTitle.textContent = "Access Denied / Unrecognized";
                            elResultDesc.textContent = "No matching student record found. Register profile first.";
                            elResultStudentInfo.style.display = 'none';
                            
                            // Throttle buzzer voice
                            if (!elResultCard.dataset.voiced || Date.now() - elResultCard.dataset.voiced > 4000) {
                                playBeep('denied');
                                speakAnnouncement("Access denied. Face unrecognized.");
                                elResultCard.dataset.voiced = Date.now();
                            }
                            
                            // Reset state after 2 seconds
                            setTimeout(() => {
                                if (elResultCard.classList.contains('result-denied')) {
                                    resetResultCard();
                                }
                            }, 2000);
                        }
                    } else {
                        // Registry Empty
                        elResultCard.className = "verification-display result-scanning";
                        elResultTitle.textContent = "Registry Empty";
                        elResultDesc.textContent = "Please go to 'Student Directory' to register student face profiles.";
                    }
                } else {
                    // No face in frame
                    resetResultCard();
                    resetLivenessHudValues();
                }
            }
        } catch (err) {
            console.error("Error during face verification loop:", err);
        } finally {
            isProcessing = false;
        }
    }, 280); // scanning loop runs every 280ms for fast recognition
}

function stopVerificationLoop() {
    if (scanIntervalId) {
        clearInterval(scanIntervalId);
        scanIntervalId = null;
    }
}

function clearOverlay() {
    const ctx = elOverlay.getContext('2d');
    ctx.clearRect(0, 0, elOverlay.width, elOverlay.height);
}

function resetResultCard() {
    if (scanMode === 'capture') return;
    elResultCard.className = "verification-display result-ready";
    elResultIcon.setAttribute('data-lucide', 'scan');
    lucide.createIcons();
    elResultTitle.textContent = "Awaiting Face Scan";
    elResultDesc.textContent = "Stand in front of the camera to verify attendance.";
    elResultStudentInfo.style.display = 'none';
    clearOverlay();
}

// Reset Liveness Overlay Text
function resetLivenessHudValues() {
    if (!elToggleLiveness.checked) return;
    elEarFill.style.width = "0%";
    elEarVal.textContent = "0.00";
    elMarFill.style.width = "0%";
    elMarVal.textContent = "0.00";
    elLivenessPrompt.textContent = "Blink Eyes or Smile to Verify";
    elLivenessPrompt.style.color = "var(--accent-gold)";
}

// --- Face Bounding Box Renderers ---

// Single Face box (Glow neon style)
function drawCustomBoundingBox(detection) {
    const ctx = elOverlay.getContext('2d');
    const { x, y, width, height } = detection.detection.box;
    
    ctx.strokeStyle = '#00f5d4';
    ctx.lineWidth = 2.5;
    ctx.shadowBlur = 12;
    ctx.shadowColor = '#00f5d4';
    
    // Rounded corners box path
    const r = 12; 
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.stroke();
    
    // Target Dots
    ctx.fillStyle = '#00f5d4';
    ctx.beginPath();
    ctx.arc(x + width/2, y, 3.5, 0, 2*Math.PI);
    ctx.arc(x + width/2, y + height, 3.5, 0, 2*Math.PI);
    ctx.arc(x, y + height/2, 3.5, 0, 2*Math.PI);
    ctx.arc(x + width, y + height/2, 3.5, 0, 2*Math.PI);
    ctx.fill();

    ctx.shadowBlur = 0;
}

// Multi-Face Box Renderer (Concurrently labeling names and checking liveness)
function drawMultiFaceBoundingBox(detection, name, livenessPassed) {
    const ctx = elOverlay.getContext('2d');
    const { x, y, width, height } = detection.detection.box;
    
    const color = livenessPassed ? '#06d6a0' : (name === "Unknown Face" ? '#ef476f' : '#e9c46a');
    
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.shadowBlur = 6;
    ctx.shadowColor = color;
    
    // Bounding Box
    ctx.strokeRect(x, y, width, height);
    
    // Label Box Background
    ctx.fillStyle = 'rgba(7, 12, 22, 0.85)';
    ctx.shadowBlur = 0;
    ctx.fillRect(x, y - 22, width, 22);
    ctx.strokeStyle = color;
    ctx.strokeRect(x, y - 22, width, 22);
    
    // Label Text
    ctx.fillStyle = '#f8f9fa';
    ctx.font = 'bold 0.68rem Outfit';
    
    // Mirror adjustment since text gets mirrored
    ctx.save();
    ctx.translate(x + width/2, y - 11);
    ctx.scale(-1, 1); // Flip text back horizontally so it reads normally
    
    const livenessText = elToggleLiveness.checked ? (livenessPassed ? "[LIVE]" : "[PENDING]") : "";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${name} ${livenessText}`, 0, 0);
    ctx.restore();
}

// --- Face Landmarks Liveness Core ---

function getDistance(p1, p2) {
    return Math.sqrt(Math.pow(p1.x - p2.x, 2) + Math.pow(p1.y - p2.y, 2));
}

// Eye Aspect Ratio (Blink check)
function calculateEAR(eye) {
    if (!eye || eye.length < 6) return 0.3; // Default normal open eye EAR
    
    const p1 = eye[0];
    const p2 = eye[1];
    const p3 = eye[2];
    const p4 = eye[3];
    const p5 = eye[4];
    const p6 = eye[5];
    
    const v1 = getDistance(p2, p6);
    const v2 = getDistance(p3, p5);
    const h = getDistance(p1, p4);
    
    return (v1 + v2) / (2.0 * h);
}

// Mouth Aspect Ratio (Smile / Mouth open check)
function calculateMAR(mouth) {
    if (!mouth || mouth.length < 20) return 0.15; // Default closed mouth MAR
    
    // Inner lips are indices 12 to 19 of standard 20 mouth points
    const p60 = mouth[12];
    const p61 = mouth[13];
    const p62 = mouth[14];
    const p63 = mouth[15];
    const p64 = mouth[16];
    const p65 = mouth[17];
    const p66 = mouth[18];
    const p67 = mouth[19];
    
    const v1 = getDistance(p61, p67);
    const v2 = getDistance(p62, p66);
    const v3 = getDistance(p63, p65);
    const h = getDistance(p60, p64);
    
    return (v1 + v2 + v3) / (2.0 * h);
}

// Real-time update values in HUD bars
function updateLivenessHudBars(landmarks) {
    const leftEye = landmarks.getLeftEye();
    const rightEye = landmarks.getRightEye();
    const mouth = landmarks.getMouth();
    
    const ear = (calculateEAR(leftEye) + calculateEAR(rightEye)) / 2.0;
    const mar = calculateMAR(mouth);
    
    // Set EAR Progress bar (normal bounds 0.18 to 0.38)
    const earPercent = Math.min(Math.max((ear - 0.15) / 0.23, 0), 1) * 100;
    elEarFill.style.width = `${earPercent}%`;
    elEarVal.textContent = ear.toFixed(2);
    
    // Set MAR Progress bar (normal bounds 0.1 to 0.6)
    const marPercent = Math.min(Math.max((mar - 0.05) / 0.55, 0), 1) * 100;
    elMarFill.style.width = `${marPercent}%`;
    elMarVal.textContent = mar.toFixed(2);
    
    // Color coding based on status
    if (ear < 0.21) {
        elEarFill.style.backgroundColor = "var(--status-success)"; // Blink passed
    } else {
        elEarFill.style.backgroundColor = "var(--accent-cyan)";
    }
    
    if (mar > 0.35) {
        elMarFill.style.backgroundColor = "var(--status-success)"; // Smile passed
    } else {
        elMarFill.style.backgroundColor = "var(--accent-cyan)";
    }
}

// Process Liveness tracker maps
function processLivenessMetrics(rollNo, landmarks) {
    const leftEye = landmarks.getLeftEye();
    const rightEye = landmarks.getRightEye();
    const mouth = landmarks.getMouth();
    
    const ear = (calculateEAR(leftEye) + calculateEAR(rightEye)) / 2.0;
    const mar = calculateMAR(mouth);
    
    // Init session if needed
    if (!livenessTracker[rollNo] || (Date.now() - livenessTracker[rollNo].lastActive > 15000)) {
        livenessTracker[rollNo] = { blinked: false, smiled: false, lastActive: Date.now() };
    }
    
    const session = livenessTracker[rollNo];
    session.lastActive = Date.now();
    
    // Check threshold conditions
    if (ear < 0.22) {
        session.blinked = true;
    }
    if (mar > 0.35) {
        session.smiled = true;
    }
    
    // Liveness passes if student either blinked or smiled during scanning window
    return session.blinked || session.smiled;
}

// Clear old liveness records (called regularly)
function cleanLivenessTracker() {
    const now = Date.now();
    for (const rollNo in livenessTracker) {
        if (now - livenessTracker[rollNo].lastActive > 12000) {
            delete livenessTracker[rollNo];
        }
    }
}
setInterval(cleanLivenessTracker, 10000);

// Cache student list to speed up recognition matching
async function cacheStudents() {
    try {
        const list = await dbGetAll('students');
        registeredStudentsCached = list.map(student => {
            return {
                student: student,
                // Deserialize array back to Float32Array for face recognition
                descriptor: new Float32Array(student.descriptor)
            };
        });
        console.log(`Cached ${registeredStudentsCached.length} student face profiles.`);
    } catch (err) {
        console.error("Error caching students:", err);
    }
}

// Find closest matching student face descriptor using Euclidean distance
function matchFaceDescriptor(liveDescriptor) {
    if (registeredStudentsCached.length === 0) return null;
    
    let bestMatch = null;
    let minDistance = 10; // start high
    
    for (const cached of registeredStudentsCached) {
        const distance = faceapi.euclideanDistance(liveDescriptor, cached.descriptor);
        if (distance < minDistance) {
            minDistance = distance;
            bestMatch = { student: cached.student, distance: distance };
        }
    }
    
    return bestMatch;
}

// --- Attendance Logger Engine ---

// Single Face Logger (With full visual displays and voice)
async function processAttendanceVerification(student) {
    const today = getTodayDateString();
    
    try {
        // Check duplicate check-in today
        const existingRecord = await dbGetAttendanceForStudentToday(student.rollNo, today);
        
        if (existingRecord) {
            // ALREADY PRESENT TODAY
            elResultCard.className = "verification-display result-already";
            elResultIcon.setAttribute('data-lucide', 'alert-circle');
            lucide.createIcons();
            elResultTitle.textContent = "Attendance Already Logged";
            elResultDesc.textContent = `Scanned at ${existingRecord.timestamp} today. Verification success.`;
            
            // Show badge
            elResName.textContent = student.name;
            elResRoll.textContent = student.rollNo;
            elResBranch.textContent = student.branch;
            elResultStudentInfo.style.display = 'block';
            
            if (elToggleLiveness.checked) {
                elLivenessPrompt.textContent = "Liveness Verified!";
                elLivenessPrompt.style.color = "var(--status-success)";
            }

            // Speak and beep
            if (!elResultCard.dataset.voiced || Date.now() - elResultCard.dataset.voiced > 8000 || elResultCard.dataset.roll !== student.rollNo) {
                playBeep('already');
                speakAnnouncement(`${student.name}, you are already marked present today.`);
                elResultCard.dataset.voiced = Date.now();
                elResultCard.dataset.roll = student.rollNo;
            }
            
            // Auto reset screen after 3.5 seconds
            setTimeout(() => {
                resetResultCard();
            }, 3500);
            
        } else {
            // FIRST SCANNED SUCCESS TODAY - LOG ATTENDANCE
            const now = new Date();
            const timeStr = now.toLocaleTimeString('en-US', { hour12: true });
            
            const logEntry = {
                rollNo: student.rollNo,
                name: student.name,
                branch: student.branch,
                year: student.year,
                date: today,
                timestamp: timeStr,
                status: 'Present'
            };
            
            await dbPut('attendance', logEntry);
            console.log("Logged attendance:", logEntry);
            
            // Reset liveness check for next time
            if (livenessTracker[student.rollNo]) {
                livenessTracker[student.rollNo].blinked = false;
                livenessTracker[student.rollNo].smiled = false;
            }

            // Update UI
            elResultCard.className = "verification-display result-success";
            elResultIcon.setAttribute('data-lucide', 'check-circle');
            lucide.createIcons();
            elResultTitle.textContent = "Verification & Entry Success";
            elResultDesc.textContent = `Attendance recorded successfully.`;
            
            elResName.textContent = student.name;
            elResRoll.textContent = student.rollNo;
            elResBranch.textContent = student.branch;
            elResultStudentInfo.style.display = 'block';
            
            if (elToggleLiveness.checked) {
                elLivenessPrompt.textContent = "Liveness Verified!";
                elLivenessPrompt.style.color = "var(--status-success)";
            }

            playBeep('success');
            speakAnnouncement(`Welcome ${student.name}, attendance marked successfully.`);
            
            // Refresh logs list, dashboard statistics and directory low-attendance flags
            await refreshAttendanceLogs();
            await updateDashboardStats();
            await refreshDirectory(); // reload list to update attendance thresholds
            
            // Auto reset screen after 3.5 seconds
            setTimeout(() => {
                resetResultCard();
            }, 3500);
        }
    } catch (err) {
        console.error("Error processing attendance logging:", err);
    }
}

// Multi-Face Silent Logger (Doesn't block loop / play overlapping chimes)
async function processAttendanceVerificationSilent(student) {
    const today = getTodayDateString();
    
    try {
        const existingRecord = await dbGetAttendanceForStudentToday(student.rollNo, today);
        
        if (!existingRecord) {
            // LOG ENTRY
            const now = new Date();
            const timeStr = now.toLocaleTimeString('en-US', { hour12: true });
            
            const logEntry = {
                rollNo: student.rollNo,
                name: student.name,
                branch: student.branch,
                year: student.year,
                date: today,
                timestamp: timeStr,
                status: 'Present'
            };
            
            await dbPut('attendance', logEntry);
            console.log("Multi-face silent log:", student.rollNo);
            
            // Reset liveness
            if (livenessTracker[student.rollNo]) {
                livenessTracker[student.rollNo].blinked = false;
                livenessTracker[student.rollNo].smiled = false;
            }

            playBeep('success');
            speakAnnouncement(`${student.name} marked present.`);
            
            await refreshAttendanceLogs();
            await updateDashboardStats();
            await refreshDirectory();
        }
    } catch (err) {
        console.error("Error in multi-face verification:", err);
    }
}

// --- Snapshot & Image Handling (Registration) ---
async function captureSnapshot() {
    if (!isCameraActive) return;
    
    // Draw current video frame to capture canvas
    const canvas = document.createElement('canvas');
    canvas.width = elWebcam.videoWidth || 640;
    canvas.height = elWebcam.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(elWebcam, 0, 0, canvas.width, canvas.height);
    
    // Get Base64 image
    const base64Img = canvas.toDataURL('image/jpeg', 0.85);
    
    // Update preview
    elCapturePreview.src = base64Img;
    elCaptureStatusOverlay.style.display = 'none';
    tempCapturedImageBase64 = base64Img;
    
    // Process image to detect face profile
    showCaptureFormStatus("Analyzing face profile...", "info");
    
    try {
        const detection = await faceapi.detectSingleFace(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
            .withFaceLandmarks()
            .withFaceDescriptor();
            
        if (detection) {
            // Save descriptor temporarily
            tempCapturedDescriptor = Array.from(detection.descriptor);
            showCaptureFormStatus("Face Detected! Ready to register.", "success");
            playBeep('success');
        } else {
            tempCapturedDescriptor = null;
            showCaptureFormStatus("Error: No face detected. Position yourself clearly and recapture.", "error");
            playBeep('denied');
        }
    } catch (err) {
        console.error("Error analyzing capture image:", err);
        showCaptureFormStatus("Error analyzing image landmarks.", "error");
    }
}

// Upload local photo file
async function handleFileImageUpload(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async (event) => {
        const base64Img = event.target.result;
        elCapturePreview.src = base64Img;
        elCaptureStatusOverlay.style.display = 'none';
        tempCapturedImageBase64 = base64Img;
        
        showCaptureFormStatus("Analyzing uploaded face profile...", "info");
        
        // Build image element to parse with face-api
        const img = new Image();
        img.src = base64Img;
        img.onload = async () => {
            try {
                const detection = await faceapi.detectSingleFace(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
                    .withFaceLandmarks()
                    .withFaceDescriptor();
                
                if (detection) {
                    tempCapturedDescriptor = Array.from(detection.descriptor);
                    showCaptureFormStatus("Uploaded face profile approved. Ready to register.", "success");
                    playBeep('success');
                } else {
                    tempCapturedDescriptor = null;
                    showCaptureFormStatus("Error: No face detected in image. Upload a clear portrait.", "error");
                    playBeep('denied');
                }
            } catch (err) {
                console.error("Error analyzing uploaded photo:", err);
                showCaptureFormStatus("Error analyzing image landmarks.", "error");
            }
        };
    };
    reader.readAsDataURL(file);
}

function showCaptureFormStatus(msg, type) {
    let color = 'var(--text-muted)';
    if (type === 'success') color = 'var(--status-success)';
    if (type === 'error') color = 'var(--status-danger)';
    if (type === 'info') color = 'var(--accent-gold)';
    
    elCaptureStatusOverlay.style.display = 'flex';
    elCaptureStatusOverlay.style.backgroundColor = 'rgba(3, 6, 12, 0.9)';
    elCaptureStatusOverlay.innerHTML = `<p style="color: ${color}; font-weight: bold; font-size: 0.72rem; padding: 5px;">${msg}</p>`;
}

// --- Submit Face Registration ---
async function handleRegistrationSubmit(e) {
    e.preventDefault();
    
    const rollNo = document.getElementById('reg-roll').value.trim().toUpperCase();
    const name = document.getElementById('reg-name').value.trim();
    const branch = document.getElementById('reg-branch').value;
    const year = document.getElementById('reg-year').value;
    
    if (!rollNo || !name || !branch || !year) {
        alert("Please fill in all student details.");
        return;
    }
    
    if (!tempCapturedImageBase64 || !tempCapturedDescriptor) {
        alert("Please capture or upload a valid student face photo profile first.");
        return;
    }
    
    const registerBtn = document.getElementById('btn-submit-register');
    registerBtn.disabled = true;
    registerBtn.textContent = "Saving Profile...";

    try {
        // Save to IndexedDB
        const studentProfile = {
            rollNo: rollNo,
            name: name,
            branch: branch,
            year: year,
            descriptor: tempCapturedDescriptor, // Saved as array representation
            image: tempCapturedImageBase64
        };
        
        await dbPut('students', studentProfile);
        console.log("Student profile saved to IndexedDB:", rollNo);
        
        alert(`Face Profile for ${name} (${rollNo}) registered successfully!`);
        
        // Reset Form & Temporary states
        elRegForm.reset();
        tempCapturedImageBase64 = null;
        tempCapturedDescriptor = null;
        elCapturePreview.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='100' viewBox='0 0 24 24' fill='none' stroke='%233a4f66' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='3' width='18' height='18' rx='2' ry='2'%3E%3C/rect%3E%3Ccircle cx='8.5' cy='8.5' r='1.5'%3E%3C/circle%3E%3Cpolyline points='21 15 16 10 5 21'%3E%3C/polyline%3E%3C/svg%3E";
        elCaptureStatusOverlay.style.display = 'flex';
        elCaptureStatusOverlay.innerHTML = '<p>No snapshot captured</p>';
        
        // Refresh directory data
        await refreshDirectory();
        await updateDashboardStats();
        
        // Switch back to verification/scanning tab
        tabButtons[0].click();
        
    } catch (err) {
        console.error("Error registering student profile:", err);
        alert("Database error: Could not complete registration. Ensure the Roll Number is unique.");
    } finally {
        registerBtn.disabled = false;
        registerBtn.innerHTML = '<i data-lucide="user-check"></i> Register Student Face Profile';
        lucide.createIcons();
    }
}

// --- Refresh Directory Views ---
async function refreshDirectory() {
    try {
        const studentList = await dbGetAll('students');
        const attendanceLogs = await dbGetAll('attendance');
        
        // Update local memory cache for face verification matching
        await cacheStudents();
        
        // Populate HTML Table including attendance threshold rates
        populateDirectoryTable(studentList, attendanceLogs);
    } catch (err) {
        console.error("Failed to load directory list:", err);
    }
}

function populateDirectoryTable(studentList, attendanceLogs) {
    elDirectoryBody.innerHTML = '';
    
    if (studentList.length === 0) {
        elDirectoryEmpty.style.display = 'flex';
        return;
    }
    
    elDirectoryEmpty.style.display = 'none';
    
    // Find unique active date count in the system
    const activeDates = [...new Set(attendanceLogs.map(log => log.date))];
    const totalSchoolDays = Math.max(activeDates.length, 1); // default to 1 day if empty

    studentList.forEach(student => {
        // Calculate student's personal rate
        const studentLogs = attendanceLogs.filter(log => log.rollNo === student.rollNo);
        const presentDays = studentLogs.length;
        const ratePercent = Math.round((presentDays / totalSchoolDays) * 100);
        
        // Flag warnings under 75%
        let badgeHtml = '';
        if (ratePercent < 75) {
            badgeHtml = `<span class="badge badge-low-attendance"><i data-lucide="alert-triangle" style="width: 10px; height: 10px; display: inline; vertical-align: middle; margin-right: 2px;"></i> ${ratePercent}% (Low)</span>`;
        } else {
            badgeHtml = `<span class="badge badge-good-attendance">${ratePercent}%</span>`;
        }

        const row = document.createElement('tr');
        row.innerHTML = `
            <td><img src="${student.image}" class="tbl-student-photo" alt="Photo"></td>
            <td class="highlight-gold">${student.rollNo}</td>
            <td><strong>${student.name}</strong></td>
            <td><span class="badge" style="background: rgba(0, 245, 212, 0.08); color: var(--primary); border: 1px solid rgba(0, 245, 212, 0.2);">${student.branch}</span></td>
            <td>${student.year}</td>
            <td>${badgeHtml} <span style="font-size:0.68rem; color:var(--text-muted); display:block; margin-top:2px;">(${presentDays}/${totalSchoolDays} Days)</span></td>
            <td>
                <button class="btn btn-outline btn-danger btn-sm el-delete-btn" data-roll="${student.rollNo}">
                    <i data-lucide="trash-2"></i>
                </button>
            </td>
        `;
        
        // Attach delete listener
        row.querySelector('.el-delete-btn').addEventListener('click', async (e) => {
            const rollToDelete = e.currentTarget.getAttribute('data-roll');
            if (confirm(`Are you sure you want to delete the registered profile for ${rollToDelete}?`)) {
                await deleteStudentProfile(rollToDelete);
            }
        });
        
        elDirectoryBody.appendChild(row);
    });
    
    lucide.createIcons();
}

async function deleteStudentProfile(rollNo) {
    try {
        await dbDelete('students', rollNo);
        console.log(`Deleted face profile: ${rollNo}`);
        await refreshDirectory();
        await updateDashboardStats();
    } catch (err) {
        console.error("Error deleting profile:", err);
    }
}

// Filter Directory table on search input
function filterDirectoryList(query) {
    const q = query.toLowerCase().trim();
    const rows = elDirectoryBody.querySelectorAll('tr');
    let visibleCount = 0;
    
    rows.forEach(row => {
        const text = row.textContent.toLowerCase();
        if (text.includes(q)) {
            row.style.display = '';
            visibleCount++;
        } else {
            row.style.display = 'none';
        }
    });
    
    if (rows.length > 0 && visibleCount === 0) {
        elDirectoryEmpty.style.display = 'flex';
        elDirectoryEmpty.querySelector('p').textContent = "No matching registered students found.";
    } else {
        elDirectoryEmpty.style.display = 'none';
    }
}

// --- Refresh Attendance Logs View ---
async function refreshAttendanceLogs() {
    const targetDate = elFilterDate.value;
    const targetBranch = elFilterBranch.value;
    const searchVal = elFilterSearch.value.toLowerCase().trim();
    
    try {
        const allLogs = await dbGetAll('attendance');
        
        // Filter array in memory
        const filteredLogs = allLogs.filter(log => {
            // Match Date
            const matchDate = !targetDate || log.date === targetDate;
            
            // Match Branch
            const matchBranch = targetBranch === 'ALL' || log.branch === targetBranch;
            
            // Match Search (Name or Roll number)
            const matchSearch = !searchVal || 
                                log.name.toLowerCase().includes(searchVal) || 
                                log.rollNo.toLowerCase().includes(searchVal);
                                
            return matchDate && matchBranch && matchSearch;
        });
        
        // Sort logs: latest scanned first
        filteredLogs.reverse();

        populateLogsTable(filteredLogs);
    } catch (err) {
        console.error("Error fetching logs:", err);
    }
}

function populateLogsTable(logs) {
    elLogsBody.innerHTML = '';
    
    if (logs.length === 0) {
        elLogsEmpty.style.display = 'flex';
        return;
    }
    
    elLogsEmpty.style.display = 'none';
    
    logs.forEach(log => {
        const row = document.createElement('tr');
        
        row.innerHTML = `
            <td class="highlight">${log.rollNo}</td>
            <td><strong>${log.name}</strong></td>
            <td>${log.branch}</td>
            <td>${log.year}</td>
            <td>${log.date}</td>
            <td class="highlight-gold">${log.timestamp}</td>
            <td><span class="badge badge-present">${log.status}</span></td>
        `;
        
        elLogsBody.appendChild(row);
    });
}

// --- Update Dashboard Stats & Charts ---
async function updateDashboardStats() {
    const today = getTodayDateString();
    
    try {
        const allStudents = await dbGetAll('students');
        const allAttendance = await dbGetAll('attendance');
        
        // Filter attendance present today
        const attendanceToday = allAttendance.filter(log => log.date === today);
        
        // Count totals
        const totalCount = allStudents.length;
        const presentCount = attendanceToday.length;
        
        // Calculate rate
        let ratePercent = 0;
        if (totalCount > 0) {
            ratePercent = Math.round((presentCount / totalCount) * 100);
        }
        
        // Update DOM stats numbers
        elStatTotal.textContent = totalCount;
        elStatPresent.textContent = presentCount;
        elStatRate.textContent = `${ratePercent}%`;
        
        // Calculate branch-wise stats for today
        const branches = ['CSE', 'ECE', 'EEE', 'MECH', 'CIVIL', 'AIML'];
        const branchCounts = {};
        branches.forEach(b => branchCounts[b] = { registered: 0, present: 0 });
        
        // Accumulate registrations per branch
        allStudents.forEach(st => {
            if (branchCounts[st.branch]) {
                branchCounts[st.branch].registered++;
            }
        });
        
        // Accumulate attendance present today per branch
        attendanceToday.forEach(log => {
            if (branchCounts[log.branch]) {
                branchCounts[log.branch].present++;
            }
        });
        
        // Redraw Branch Progress Bars on Dashboard
        renderBranchBars(branchCounts);
        
        // Draw 7-Day Trend Line Chart
        renderTrendChart(allAttendance);
        
    } catch (err) {
        console.error("Error computing dashboard statistics:", err);
    }
}

function renderBranchBars(branchCounts) {
    elBranchStatsBars.innerHTML = '';
    
    const branches = Object.keys(branchCounts);
    let hasData = false;
    
    branches.forEach(branch => {
        const data = branchCounts[branch];
        if (data.registered > 0) {
            hasData = true;
            
            const rate = Math.round((data.present / data.registered) * 100) || 0;
            
            const barRow = document.createElement('div');
            barRow.className = 'branch-row';
            barRow.innerHTML = `
                <div class="branch-info">
                    <span class="branch-name">${branch} Department</span>
                    <span class="branch-count">${data.present} / ${data.registered} Present (${rate}%)</span>
                </div>
                <div class="branch-bar-bg">
                    <div class="branch-bar-fill" style="width: ${rate}%"></div>
                </div>
            `;
            elBranchStatsBars.appendChild(barRow);
        }
    });
    
    if (!hasData) {
        elBranchStatsBars.innerHTML = '<p class="no-data-msg">No student profiles registered in any branch yet.</p>';
    }
}

// --- Chart.js 7-Day Trend Chart ---
function renderTrendChart(allAttendanceLogs = null) {
    const canvas = document.getElementById('attendance-trend-chart');
    if (!canvas) return;
    
    const getLogs = async () => {
        if (allAttendanceLogs) return allAttendanceLogs;
        return await dbGetAll('attendance');
    };
    
    getLogs().then(logs => {
        // Calculate last 7 dates ending today
        const labels = [];
        const dataValues = [];
        
        for (let i = 6; i >= 0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            const dateStr = `${y}-${m}-${day}`;
            
            // Format labels for readable charts: "Jul 15"
            const labelStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            labels.push(labelStr);
            
            // Count unique student scans present on this date
            const count = logs.filter(log => log.date === dateStr).length;
            dataValues.push(count);
        }
        
        // Destroy old Chart instance if exists
        if (attendanceChartInstance) {
            attendanceChartInstance.destroy();
        }
        
        // Draw Chart.js Line Chart
        const ctx = canvas.getContext('2d');
        
        // Create premium glowing gradient
        const gradient = ctx.createLinearGradient(0, 0, 0, 200);
        gradient.addColorStop(0, 'rgba(0, 245, 212, 0.25)');
        gradient.addColorStop(1, 'rgba(0, 245, 212, 0.00)');
        
        attendanceChartInstance = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Students Checked In',
                    data: dataValues,
                    borderColor: '#00f5d4',
                    borderWidth: 3,
                    pointBackgroundColor: '#e9c46a',
                    pointBorderColor: '#070c16',
                    pointBorderWidth: 2,
                    pointRadius: 5,
                    pointHoverRadius: 7,
                    backgroundColor: gradient,
                    fill: true,
                    tension: 0.35 // smooth curves
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        display: false // hide legend since single dataset
                    },
                    tooltip: {
                        backgroundColor: '#0d1b2a',
                        titleColor: '#e9c46a',
                        bodyColor: '#f8f9fa',
                        borderColor: 'rgba(255, 255, 255, 0.08)',
                        borderWidth: 1,
                        padding: 10,
                        displayColors: false
                    }
                },
                scales: {
                    x: {
                        grid: {
                            color: 'rgba(255, 255, 255, 0.03)'
                        },
                        ticks: {
                            color: '#8b9bb4',
                            font: { family: 'Plus Jakarta Sans', size: 10 }
                        }
                    },
                    y: {
                        grid: {
                            color: 'rgba(255, 255, 255, 0.03)'
                        },
                        ticks: {
                            color: '#8b9bb4',
                            font: { family: 'Plus Jakarta Sans', size: 10 },
                            stepSize: 1,
                            precision: 0
                        },
                        min: 0
                    }
                }
            }
        });
    });
}

// --- Attendance CSV Exporter ---
async function exportLogsToCSV() {
    const targetDate = elFilterDate.value;
    const targetBranch = elFilterBranch.value;
    const searchVal = elFilterSearch.value.toLowerCase().trim();
    
    try {
        const allLogs = await dbGetAll('attendance');
        
        // Filter in memory just like logs table
        const filteredLogs = allLogs.filter(log => {
            const matchDate = !targetDate || log.date === targetDate;
            const matchBranch = targetBranch === 'ALL' || log.branch === targetBranch;
            const matchSearch = !searchVal || 
                                log.name.toLowerCase().includes(searchVal) || 
                                log.rollNo.toLowerCase().includes(searchVal);
            return matchDate && matchBranch && matchSearch;
        });
        
        if (filteredLogs.length === 0) {
            alert("No attendance records match the selected filters. Export cancelled.");
            return;
        }
        
        // Create CSV Content
        let csvContent = "Roll Number,Student Name,Branch,Year,Date,Timestamp,Status\n";
        
        filteredLogs.forEach(log => {
            // Escape names containing commas
            const escapedName = `"${log.name.replace(/"/g, '""')}"`;
            csvContent += `${log.rollNo},${escapedName},${log.branch},${log.year},${log.date},${log.timestamp},${log.status}\n`;
        });
        
        // Trigger file download
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        
        // Set filename based on filters
        let filename = "VITS_Attendance";
        if (targetDate) filename += `_${targetDate}`;
        if (targetBranch !== 'ALL') filename += `_${targetBranch}`;
        filename += ".csv";
        
        link.setAttribute("href", url);
        link.setAttribute("download", filename);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        
    } catch (err) {
        console.error("Failed to export logs:", err);
        alert("Failed to export attendance sheet.");
    }
}
