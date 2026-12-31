/**
 * 手势控制宇宙探索器 - 主程序
 * 优化为游戏级响应速度
 */

// ==================== DOM 元素 ====================
const universeContainer = document.getElementById('universe-container');
const videoElement = document.getElementById('webcam');
const canvasElement = document.getElementById('output_canvas');
const canvasCtx = canvasElement.getContext('2d');
const loadingScreen = document.getElementById('loading-screen');
const loadingTitle = document.getElementById('loading-title');
const loadingMessage = document.getElementById('loading-message');

const cameraStatus = document.getElementById('camera-status');
const handStatus = document.getElementById('hand-status');
const grabStatus = document.getElementById('grab-status');
const zoomLevelDisplay = document.getElementById('zoom-level');
const rotationSpeedDisplay = document.getElementById('rotation-speed');
const fpsCounter = document.getElementById('fps-counter');
const loadingActions = document.getElementById('loading-actions');
const loadingRetryBtn = document.getElementById('loading-retry-btn');
const loadingSkipBtn = document.getElementById('loading-skip-btn');
const retryCameraBtn = document.getElementById('retry-camera-btn');

// MediaPipe 固定版本与多 CDN 回退
const MEDIAPIPE_HANDS_VERSION = '0.4.1675469240';
const MEDIAPIPE_DRAWING_VERSION = '0.3.1675466124';
const MEDIAPIPE_CDN_BASES = [
    'https://cdn.jsdelivr.net/npm',
    'https://fastly.jsdelivr.net/npm',
    'https://unpkg.com'
];

const FALLBACK_HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]
];

// ==================== 全局状态 ====================
let universeScene = null;
let handsInstance = null;
let activeStream = null;
let isHandDetected = false;
let isModelReady = false;
let isFirstResultReceived = false;
let isProcessingFrame = false;
let isLoopRunning = false;
let loopRafId = null;
let lastVideoTime = -1;
let consecutiveSendErrors = 0;
let activeHandsCdnBase = null;
let permissionHintTimer = null;

// 手部数据
let currentLandmarks = null;
let prevLandmarks = null;

// 控制参数 - 连续输入，低延迟但保留一点抗抖
let rotationVelocity = { x: 0, y: 0 };
let smoothedRotation = { x: 0, y: 0 };
let currentZoom = 1.0;
let targetZoom = 1.0;
let lastGestureTime = performance.now();
let isPinchDragging = false;
let lastPinchPoint = null;
let isTwoHandPinching = false;
let lastTwoHandGesture = null;

const CONTROL = {
    minZoom: 0.35,
    maxZoom: 3.2,
    zoomSpeed: 1.25,
    openThreshold: 1.02,
    closedThreshold: 0.72,
    openPalmMinLongFingers: 3,
    openPalmSpreadThreshold: 0.23,
    openPalmThumbGapThreshold: 0.44,
    closedHandCurledFingers: 4,
    closedHandOpennessThreshold: 0.88,
    closedFingerClusterThreshold: 0.42,
    closedTipPalmThreshold: 0.72,
    closedTipBaseThreshold: 0.58,
    pinchCloseThreshold: 0.38,
    pinchReleaseThreshold: 0.52,
    panSensitivity: 1250,
    twoHandZoomSensitivity: 5.8,
    twoHandRollSensitivity: 1.25,
    pointDeadzone: 0.18,
    rotationSensitivity: 8.5,
    rotationSmoothing: 0.48
};

const FINGER_DEFS = [
    { name: '拇指', tip: 4, base: 2, joint: 3 },
    { name: '食指', tip: 8, base: 5, joint: 6 },
    { name: '中指', tip: 12, base: 9, joint: 10 },
    { name: '无名指', tip: 16, base: 13, joint: 14 },
    { name: '小指', tip: 20, base: 17, joint: 18 }
];

// FPS
let frameCount = 0;
let lastFpsTime = performance.now();

// ==================== 初始化 ====================
async function init() {
    bindUiActions();
    try {
        updateLoading('正在创建 3D 宇宙场景...');
        universeScene = new UniverseScene(universeContainer);
        universeScene.start();
        updateFps();
        await delay(200);

        if (new URLSearchParams(window.location.search).get('demo') === '1') {
            setStatus(cameraStatus, '演示模式', 'warning');
            setStatus(handStatus, '未启用摄像头', '');
            setStatus(grabStatus, '3D 场景预览', '');
            loadingScreen.classList.add('hidden');
            return;
        }

        await startTrackingFlow();
    } catch (error) {
        console.error('初始化失败:', error);
        handleTrackingError(error);
    }
}

function bindUiActions() {
    if (loadingSkipBtn) {
        loadingSkipBtn.addEventListener('click', () => {
            loadingScreen.classList.add('hidden');
        });
    }
    if (loadingRetryBtn) {
        loadingRetryBtn.addEventListener('click', () => {
            startTrackingFlow();
        });
    }
    if (retryCameraBtn) {
        retryCameraBtn.addEventListener('click', () => {
            startTrackingFlow();
        });
    }
}

function setStatus(element, text, stateClass) {
    if (!element) return;
    element.textContent = text;
    element.classList.remove('active', 'warning', 'error');
    if (stateClass) element.classList.add(stateClass);
}

function showRetryControls(show) {
    if (retryCameraBtn) retryCameraBtn.classList.toggle('visible', show);
    if (loadingActions) loadingActions.classList.toggle('visible', show);
}

function clearPermissionHintTimer() {
    if (permissionHintTimer) {
        clearTimeout(permissionHintTimer);
        permissionHintTimer = null;
    }
}

// ==================== 摄像头与 MediaPipe 初始化 ====================
async function startTrackingFlow() {
    stopTracking();
    showRetryControls(false);
    isModelReady = false;
    isFirstResultReceived = false;
    consecutiveSendErrors = 0;

    setStatus(cameraStatus, '正在请求权限...', '');
    setStatus(handStatus, '准备加载模型...', 'warning');
    setStatus(grabStatus, '待命', '');
    loadingScreen.classList.remove('hidden', 'is-error');
    if (loadingTitle) loadingTitle.textContent = '正在初始化宇宙探索器';

    if (!window.isSecureContext) {
        const err = new Error('浏览器要求通过 HTTPS 或 localhost 访问才能使用摄像头');
        err.statusLabel = '需 HTTPS 访问';
        handleTrackingError(err);
        return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const err = new Error('当前浏览器不支持摄像头 API，请使用最新版 Chrome / Edge / Safari');
        err.statusLabel = '浏览器不支持';
        handleTrackingError(err);
        return;
    }

    // 1. 先请求摄像头并显示实时画面，避免黑框等待
    updateLoading('正在请求摄像头权限...');
    permissionHintTimer = setTimeout(() => {
        updateLoading('等待摄像头权限中，请在浏览器地址栏或弹窗中点击“允许”');
        if (loadingActions) loadingActions.classList.add('visible');
    }, 6000);

    try {
        await startCameraStream();
    } catch (error) {
        clearPermissionHintTimer();
        handleTrackingError(error);
        return;
    }

    clearPermissionHintTimer();
    setStatus(cameraStatus, '已连接', 'active');
    setStatus(handStatus, '模型加载中...', 'warning');
    startFrameLoop();

    // 摄像头已通，先淡出遮罩让用户立即看到实时画面与 3D 场景
    loadingScreen.classList.add('hidden');

    // 2. 加载 MediaPipe 脚本与模型（支持多 CDN 回退）
    try {
        await initMediaPipe();
    } catch (error) {
        console.error('手部识别模型加载失败:', error);
        setStatus(handStatus, '模型加载失败', 'error');
        setStatus(grabStatus, error.message || '请检查网络后重试', 'warning');
        if (retryCameraBtn) retryCameraBtn.classList.add('visible');
    }
}

async function startCameraStream() {
    const constraintList = [
        { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
        { video: { facingMode: 'user' }, audio: false },
        { video: true, audio: false }
    ];

    let lastError = null;
    for (const constraints of constraintList) {
        try {
            const stream = await navigator.mediaDevices.getUserMedia(constraints);
            activeStream = stream;
            videoElement.srcObject = stream;
            videoElement.setAttribute('playsinline', '');
            videoElement.setAttribute('webkit-playsinline', '');
            videoElement.muted = true;

            await waitForVideoMetadata(videoElement);
            await videoElement.play();
            syncCanvasSize();
            return;
        } catch (err) {
            lastError = err;
            // 用户拒绝权限或无设备时直接终止，不重复弹窗
            if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
                break;
            }
        }
    }

    throw lastError || new Error('无法开启摄像头');
}

function waitForVideoMetadata(video) {
    if (video.readyState >= 1 && video.videoWidth > 0) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            cleanup();
            resolve();
        }, 5000);
        const onLoaded = () => {
            cleanup();
            resolve();
        };
        const onError = (event) => {
            cleanup();
            reject(event instanceof Error ? event : new Error('视频流加载失败'));
        };
        const cleanup = () => {
            clearTimeout(timeout);
            video.removeEventListener('loadedmetadata', onLoaded);
            video.removeEventListener('error', onError);
        };
        video.addEventListener('loadedmetadata', onLoaded, { once: true });
        video.addEventListener('error', onError, { once: true });
    });
}

function syncCanvasSize() {
    const width = videoElement.videoWidth || 640;
    const height = videoElement.videoHeight || 480;
    if (canvasElement.width !== width || canvasElement.height !== height) {
        canvasElement.width = width;
        canvasElement.height = height;
    }
}

function loadScript(url, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.crossOrigin = 'anonymous';
        script.async = true;

        const timer = setTimeout(() => {
            script.remove();
            reject(new Error(`加载超时: ${url}`));
        }, timeoutMs);

        script.onload = () => {
            clearTimeout(timer);
            resolve(url);
        };
        script.onerror = () => {
            clearTimeout(timer);
            script.remove();
            reject(new Error(`加载失败: ${url}`));
        };
        document.head.appendChild(script);
    });
}

async function ensureMediaPipeScripts() {
    if (typeof window.Hands === 'function' && activeHandsCdnBase) {
        return activeHandsCdnBase;
    }

    let lastError = null;
    for (const cdnBase of MEDIAPIPE_CDN_BASES) {
        const handsBase = `${cdnBase}/@mediapipe/hands@${MEDIAPIPE_HANDS_VERSION}`;
        const drawingBase = `${cdnBase}/@mediapipe/drawing_utils@${MEDIAPIPE_DRAWING_VERSION}`;
        try {
            if (typeof window.Hands !== 'function') {
                await loadScript(`${handsBase}/hands.js`, 12000);
            }
            if (typeof window.Hands !== 'function') {
                throw new Error('Hands 脚本未正确初始化');
            }
            if (typeof window.drawConnectors !== 'function' || typeof window.drawLandmarks !== 'function') {
                try {
                    await loadScript(`${drawingBase}/drawing_utils.js`, 8000);
                } catch (drawErr) {
                    console.warn('drawing_utils 加载失败，将使用内置骨架绘制:', drawErr);
                }
            }
            activeHandsCdnBase = handsBase;
            return handsBase;
        } catch (err) {
            console.warn(`CDN 不可用 (${cdnBase}):`, err);
            lastError = err;
        }
    }

    throw lastError || new Error('无法从 CDN 加载 MediaPipe Hands');
}

async function initMediaPipe() {
    syncCanvasSize();
    const handsBase = await ensureMediaPipeScripts();

    const hands = new window.Hands({
        locateFile: (file) => `${handsBase}/${file}`
    });

    hands.setOptions({
        maxNumHands: 2,
        modelComplexity: 0,  // lite 模型：下载更快、桌面/移动端帧率更稳
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5
    });

    hands.onResults(onHandResults);
    handsInstance = hands;

    if (typeof hands.initialize === 'function') {
        await hands.initialize();
    }

    isModelReady = true;
    if (!isFirstResultReceived) {
        setStatus(handStatus, '已就绪 · 未识别到手', 'warning');
    }
}

function startFrameLoop() {
    if (isLoopRunning) return;
    isLoopRunning = true;
    lastVideoTime = -1;

    const tick = () => {
        if (!isLoopRunning) return;

        if (videoElement.readyState >= 2 && videoElement.videoWidth > 0) {
            syncCanvasSize();

            // 模型就绪前先直接渲染实时摄像头画面，方便用户确认取景和光线
            if (!isModelReady || !handsInstance) {
                drawCameraFrame(videoElement);
            } else if (!isProcessingFrame && videoElement.currentTime !== lastVideoTime) {
                lastVideoTime = videoElement.currentTime;
                isProcessingFrame = true;
                handsInstance.send({ image: videoElement })
                    .then(() => {
                        consecutiveSendErrors = 0;
                    })
                    .catch((err) => {
                        consecutiveSendErrors++;
                        console.error('手势帧处理异常:', err);
                        drawCameraFrame(videoElement);
                        if (consecutiveSendErrors >= 10) {
                            setStatus(handStatus, '识别异常 · 请重试', 'error');
                            if (retryCameraBtn) retryCameraBtn.classList.add('visible');
                        }
                    })
                    .finally(() => {
                        isProcessingFrame = false;
                    });
            }
        }

        loopRafId = requestAnimationFrame(tick);
    };

    loopRafId = requestAnimationFrame(tick);
}

function stopTracking() {
    isLoopRunning = false;
    isProcessingFrame = false;
    clearPermissionHintTimer();

    if (loopRafId !== null) {
        cancelAnimationFrame(loopRafId);
        loopRafId = null;
    }

    if (handsInstance && typeof handsInstance.close === 'function') {
        try {
            handsInstance.close();
        } catch (e) {
            console.warn('关闭 Hands 实例时出错:', e);
        }
    }
    handsInstance = null;

    if (activeStream) {
        activeStream.getTracks().forEach(track => track.stop());
        activeStream = null;
    }
    videoElement.srcObject = null;
}

function handleTrackingError(error) {
    console.error('摄像头/手势初始化失败:', error);
    let label = error && error.statusLabel ? error.statusLabel : '连接失败';
    let message = error && error.message ? error.message : String(error);

    if (error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')) {
        label = '权限被拒绝';
        message = '请在浏览器地址栏允许访问摄像头，然后点击“重试摄像头”';
    } else if (error && (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError')) {
        label = '未检测到摄像头';
        message = '未找到可用摄像头设备，请连接摄像头或先预览 3D 场景';
    } else if (error && (error.name === 'NotReadableError' || error.name === 'TrackStartError')) {
        label = '摄像头被占用';
        message = '摄像头正被其他应用占用，关闭后点击“重试摄像头”';
    }

    setStatus(cameraStatus, label, 'error');
    setStatus(handStatus, '未启动', 'warning');
    setStatus(grabStatus, '可先手动切换视角', '');
    loadingScreen.classList.add('is-error');
    if (loadingTitle) loadingTitle.textContent = label;
    updateLoading(message);
    showRetryControls(true);
}

// ==================== 手部检测结果 ====================
function drawCameraFrame(imageSource) {
    canvasCtx.save();
    canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);
    if (imageSource) {
        canvasCtx.drawImage(imageSource, 0, 0, canvasElement.width, canvasElement.height);
        canvasCtx.fillStyle = 'rgba(2, 3, 10, 0.24)';
    } else {
        canvasCtx.fillStyle = 'rgba(2, 3, 10, 0.56)';
    }
    canvasCtx.fillRect(0, 0, canvasElement.width, canvasElement.height);
    canvasCtx.restore();
}

function onHandResults(results) {
    isFirstResultReceived = true;
    drawCameraFrame(results && results.image ? results.image : videoElement);

    canvasCtx.save();

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const hands = results.multiHandLandmarks.slice(0, 2);
        hands.forEach((landmarks, index) => drawHandSkeleton(landmarks, index));

        if (!isHandDetected) {
            isHandDetected = true;
        }
        setStatus(handStatus, `已识别到 ${hands.length} 只手`, 'active');

        // 处理手势
        processGestures(hands);

        prevLandmarks = hands;
        currentLandmarks = hands;
    } else {
        if (isHandDetected) {
            isHandDetected = false;
        }
        setStatus(handStatus, '已就绪 · 未识别到手', 'warning');
        rotationVelocity = { x: 0, y: 0 };
        smoothedRotation.x *= 0.7;
        smoothedRotation.y *= 0.7;
        if (universeScene) {
            universeScene.setRotation(smoothedRotation.x, smoothedRotation.y);
        }
        isPinchDragging = false;
        lastPinchPoint = null;
        isTwoHandPinching = false;
        lastTwoHandGesture = null;
        setStatus(grabStatus, '待命', '');
        currentLandmarks = null;
    }

    canvasCtx.restore();
}

function drawHandSkeleton(landmarks, handIndex) {
    const connectorColor = handIndex === 0 ? 'rgba(134, 248, 255, 0.88)' : 'rgba(255, 210, 138, 0.88)';
    const pointColor = handIndex === 0 ? '#86f8ff' : '#ffd28a';
    const connections = window.HAND_CONNECTIONS || FALLBACK_HAND_CONNECTIONS;

    if (typeof window.drawConnectors === 'function' && typeof window.drawLandmarks === 'function') {
        window.drawConnectors(canvasCtx, landmarks, connections, {
            color: connectorColor,
            lineWidth: 2.5
        });
        window.drawLandmarks(canvasCtx, landmarks, {
            color: pointColor,
            lineWidth: 1,
            radius: 3
        });
    } else {
        canvasCtx.strokeStyle = connectorColor;
        canvasCtx.lineWidth = 2.5;
        connections.forEach(([startIdx, endIdx]) => {
            const a = landmarks[startIdx];
            const b = landmarks[endIdx];
            if (!a || !b) return;
            canvasCtx.beginPath();
            canvasCtx.moveTo(a.x * canvasElement.width, a.y * canvasElement.height);
            canvasCtx.lineTo(b.x * canvasElement.width, b.y * canvasElement.height);
            canvasCtx.stroke();
        });
        canvasCtx.fillStyle = pointColor;
        landmarks.forEach(pt => {
            canvasCtx.beginPath();
            canvasCtx.arc(pt.x * canvasElement.width, pt.y * canvasElement.height, 3, 0, Math.PI * 2);
            canvasCtx.fill();
        });
    }

    [4, 8].forEach(idx => {
        const p = landmarks[idx];
        canvasCtx.beginPath();
        canvasCtx.arc(p.x * canvasElement.width, p.y * canvasElement.height, 7, 0, Math.PI * 2);
        canvasCtx.fillStyle = pointColor;
        canvasCtx.shadowColor = pointColor;
        canvasCtx.shadowBlur = 12;
        canvasCtx.fill();
        canvasCtx.shadowBlur = 0;
    });
}

// ==================== 核心手势处理 - 游戏级响应 ====================
function processGestures(handLandmarksList) {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.008, (now - lastGestureTime) / 1000));
    lastGestureTime = now;
    const handStates = handLandmarksList.map(getHandState);
    const pinchThreshold = (isPinchDragging || isTwoHandPinching)
        ? CONTROL.pinchReleaseThreshold
        : CONTROL.pinchCloseThreshold;
    const pinchedHands = handStates.filter(hand => hand.isPinchGesture && hand.pinchDistance <= pinchThreshold);

    if (pinchedHands.length >= 2) {
        handleTwoHandPinch(pinchedHands[0], pinchedHands[1]);
        updateSceneAndHud();
        return;
    }

    isTwoHandPinching = false;
    lastTwoHandGesture = null;

    if (pinchedHands.length === 1) {
        handlePinchDrag(pinchedHands[0].pinchPoint);
        updateSceneAndHud();
        return;
    }

    const closedHand = handStates.find(hand => hand.isClosedHand);
    if (closedHand) {
        handleClosedHandShrink(dt);
        updateSceneAndHud();
        return;
    }

    isPinchDragging = false;
    lastPinchPoint = null;

    const primaryHand = handStates.find(hand => hand.isOpenPalm) || handStates[0];
    processOpenCloseAndPointing(primaryHand, dt);
    updateSceneAndHud();
}

function getHandState(landmarks) {
    // 手掌中心（使用多个点平均，更稳定）
    const wrist = landmarks[0];
    const palmCenter = {
        x: (wrist.x + landmarks[5].x + landmarks[9].x + landmarks[13].x + landmarks[17].x) / 5,
        y: (wrist.y + landmarks[5].y + landmarks[9].y + landmarks[13].y + landmarks[17].y) / 5,
        z: (wrist.z + landmarks[5].z + landmarks[9].z + landmarks[13].z + landmarks[17].z) / 5
    };

    const palmSize = Math.max(
        getDistance3D(landmarks[5], landmarks[17]),
        getDistance3D(wrist, landmarks[9]),
        0.001
    );

    const handOpenness = getHandOpenness(landmarks, palmCenter, palmSize);
    const openFingers = getOpenFingerCount(landmarks, palmSize);
    const pinchDistance = getDistance3D(landmarks[4], landmarks[8]) / palmSize;
    const pinchPoint = getMidpoint(landmarks[4], landmarks[8]);
    const isOpenPalm = getOpenPalmState(landmarks, palmCenter, palmSize, handOpenness, openFingers, pinchDistance);
    const isClosedHand = getClosedHandState(landmarks, palmCenter, palmSize, handOpenness, openFingers, pinchDistance);
    const isPinchGesture = pinchDistance <= CONTROL.pinchReleaseThreshold && !isClosedHand;

    return {
        landmarks,
        palmCenter,
        palmSize,
        handOpenness,
        openFingers,
        pinchDistance,
        pinchPoint,
        isOpenPalm,
        isClosedHand,
        isPinchGesture
    };
}

function processOpenCloseAndPointing(hand, dt) {
    if (!hand) return;

    const pointing = getPointingVector(hand.landmarks, hand.palmSize, hand.openFingers, hand.isOpenPalm || hand.isClosedHand);
    rotationVelocity.x = pointing.x * CONTROL.rotationSensitivity;
    rotationVelocity.y = pointing.y * CONTROL.rotationSensitivity;
    smoothedRotation.x += (rotationVelocity.x - smoothedRotation.x) * CONTROL.rotationSmoothing;
    smoothedRotation.y += (rotationVelocity.y - smoothedRotation.y) * CONTROL.rotationSmoothing;

    let zoomDirection = 0;

    if (hand.isOpenPalm) {
        zoomDirection = 1;
        grabStatus.textContent = '放大中 · 张开手';
        grabStatus.classList.add('active');
    } else if (hand.isClosedHand || (hand.handOpenness <= CONTROL.closedThreshold && pointing.label === '指向待命')) {
        zoomDirection = -1;
        grabStatus.textContent = '缩小中 · 握拳';
        grabStatus.classList.add('active');
    } else {
        grabStatus.textContent = pointing.label;
        grabStatus.classList.remove('active');
    }

    if (zoomDirection !== 0) {
        targetZoom = clamp(
            targetZoom + zoomDirection * CONTROL.zoomSpeed * dt,
            CONTROL.minZoom,
            CONTROL.maxZoom
        );
    }
}

function updateSceneAndHud() {
    currentZoom += (targetZoom - currentZoom) * 0.42;

    if (universeScene) {
        universeScene.setRotation(smoothedRotation.x, smoothedRotation.y);
        universeScene.setZoom(currentZoom);
    }

    zoomLevelDisplay.textContent = currentZoom.toFixed(1) + 'x';
    rotationSpeedDisplay.textContent = Math.sqrt(smoothedRotation.x ** 2 + smoothedRotation.y ** 2).toFixed(1);
}

// ==================== 工具函数 ====================
function getDistance(a, b) {
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
}

function getDistance3D(a, b) {
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + ((a.z || 0) - (b.z || 0)) ** 2);
}

function getMidpoint(a, b) {
    return {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        z: ((a.z || 0) + (b.z || 0)) / 2
    };
}

function handlePinchDrag(pinchPoint) {
    isTwoHandPinching = false;
    lastTwoHandGesture = null;
    rotationVelocity = { x: 0, y: 0 };
    smoothedRotation.x *= 0.36;
    smoothedRotation.y *= 0.36;

    if (!isPinchDragging || !lastPinchPoint) {
        isPinchDragging = true;
        lastPinchPoint = pinchPoint;
        grabStatus.textContent = '拖动中 · 捏合移动';
        grabStatus.classList.add('active');
        return;
    }

    const dx = pinchPoint.x - lastPinchPoint.x;
    const dy = pinchPoint.y - lastPinchPoint.y;
    const zoomScale = 1 / Math.sqrt(currentZoom);

    if (universeScene) {
        // 摄像头预览是镜像显示；横向取反后，场景会跟随用户看到的手指方向移动。
        universeScene.addPan(
            -dx * CONTROL.panSensitivity * zoomScale,
            -dy * CONTROL.panSensitivity * zoomScale
        );
    }

    lastPinchPoint = pinchPoint;
    grabStatus.textContent = '拖动中 · 捏合移动';
    grabStatus.classList.add('active');
}

function handleClosedHandShrink(dt) {
    isPinchDragging = false;
    lastPinchPoint = null;
    isTwoHandPinching = false;
    lastTwoHandGesture = null;
    rotationVelocity = { x: 0, y: 0 };
    smoothedRotation.x *= 0.28;
    smoothedRotation.y *= 0.28;
    targetZoom = clamp(
        targetZoom - CONTROL.zoomSpeed * dt,
        CONTROL.minZoom,
        CONTROL.maxZoom
    );
    grabStatus.textContent = '缩小中 · 握拳';
    grabStatus.classList.add('active');
}

function handleTwoHandPinch(handA, handB) {
    isPinchDragging = false;
    lastPinchPoint = null;
    rotationVelocity = { x: 0, y: 0 };
    smoothedRotation.x *= 0.24;
    smoothedRotation.y *= 0.24;

    const gesture = getTwoHandGesture(handA.pinchPoint, handB.pinchPoint);

    if (!isTwoHandPinching || !lastTwoHandGesture) {
        isTwoHandPinching = true;
        lastTwoHandGesture = gesture;
        grabStatus.textContent = '3D 控制中 · 双手捏合';
        grabStatus.classList.add('active');
        return;
    }

    const dx = gesture.center.x - lastTwoHandGesture.center.x;
    const dy = gesture.center.y - lastTwoHandGesture.center.y;
    const distanceDelta = gesture.distance - lastTwoHandGesture.distance;
    const angleDelta = normalizeAngle(gesture.angle - lastTwoHandGesture.angle);
    const zoomScale = 1 / Math.sqrt(currentZoom);

    if (universeScene) {
        universeScene.addPan(
            -dx * CONTROL.panSensitivity * zoomScale,
            -dy * CONTROL.panSensitivity * zoomScale
        );
        universeScene.addManualRotation(0, 0, -angleDelta * CONTROL.twoHandRollSensitivity);
    }

    if (Math.abs(distanceDelta) > 0.002) {
        targetZoom = clamp(
            targetZoom + distanceDelta * CONTROL.twoHandZoomSensitivity,
            CONTROL.minZoom,
            CONTROL.maxZoom
        );
    }

    lastTwoHandGesture = gesture;
    grabStatus.textContent = '3D 控制中 · 双手捏合';
    grabStatus.classList.add('active');
}

function getTwoHandGesture(pointA, pointB) {
    const center = getMidpoint(pointA, pointB);
    return {
        center,
        distance: getDistance(pointA, pointB),
        angle: Math.atan2(pointB.y - pointA.y, pointB.x - pointA.x)
    };
}

function normalizeAngle(angle) {
    let value = angle;
    while (value > Math.PI) value -= Math.PI * 2;
    while (value < -Math.PI) value += Math.PI * 2;
    return value;
}

function getHandOpenness(landmarks, palmCenter, palmSize) {
    const spread = FINGER_DEFS.reduce((sum, finger) => {
        return sum + getDistance3D(landmarks[finger.tip], palmCenter);
    }, 0);
    return spread / FINGER_DEFS.length / palmSize;
}

function getOpenFingerCount(landmarks, palmSize) {
    return FINGER_DEFS.filter(finger => {
        const tip = landmarks[finger.tip];
        const base = landmarks[finger.base];
        const joint = landmarks[finger.joint];
        const extension = getDistance3D(tip, base) / palmSize;
        const curl = getDistance3D(tip, base) / Math.max(getDistance3D(joint, base), 0.001);
        return extension > 0.72 && curl > 1.25;
    }).length;
}

function getOpenPalmState(landmarks, palmCenter, palmSize, handOpenness, openFingers, pinchDistance) {
    const longFingers = [
        { tip: 8, base: 5 },
        { tip: 12, base: 9 },
        { tip: 16, base: 13 },
        { tip: 20, base: 17 }
    ];

    const longExtended = longFingers.filter(finger => {
        const tip = landmarks[finger.tip];
        const base = landmarks[finger.base];
        const tipFromBase = getDistance3D(tip, base) / palmSize;
        const tipFromPalm = getDistance3D(tip, palmCenter) / palmSize;
        return tipFromBase > 0.66 && tipFromPalm > 0.7;
    }).length;

    const fingerSpread = (
        getDistance3D(landmarks[8], landmarks[12]) +
        getDistance3D(landmarks[12], landmarks[16]) +
        getDistance3D(landmarks[16], landmarks[20])
    ) / (3 * palmSize);

    const longFingersOpen = longExtended >= CONTROL.openPalmMinLongFingers &&
        fingerSpread >= CONTROL.openPalmSpreadThreshold &&
        pinchDistance >= CONTROL.openPalmThumbGapThreshold;

    return longFingersOpen || (openFingers >= 4 && handOpenness >= 0.86);
}

function getClosedHandState(landmarks, palmCenter, palmSize, handOpenness, openFingers, pinchDistance) {
    const longFingers = [
        { tip: 8, base: 5 },
        { tip: 12, base: 9 },
        { tip: 16, base: 13 },
        { tip: 20, base: 17 }
    ];

    const longCurled = longFingers.filter(finger => {
        const tip = landmarks[finger.tip];
        const base = landmarks[finger.base];
        const tipFromPalm = getDistance3D(tip, palmCenter) / palmSize;
        const tipFromBase = getDistance3D(tip, base) / palmSize;
        return tipFromPalm <= CONTROL.closedTipPalmThreshold &&
            tipFromBase <= CONTROL.closedTipBaseThreshold;
    }).length;

    const tips = [4, 8, 12, 16, 20].map(index => landmarks[index]);
    const centroid = {
        x: tips.reduce((sum, tip) => sum + tip.x, 0) / tips.length,
        y: tips.reduce((sum, tip) => sum + tip.y, 0) / tips.length,
        z: tips.reduce((sum, tip) => sum + (tip.z || 0), 0) / tips.length
    };
    const clusterSpread = tips.reduce((sum, tip) => sum + getDistance3D(tip, centroid), 0) / tips.length / palmSize;
    const fingersTogether = clusterSpread <= CONTROL.closedFingerClusterThreshold && pinchDistance <= 0.62;
    const compactHand = handOpenness <= CONTROL.closedHandOpennessThreshold;
    const noClearPointing = openFingers <= 1;

    return longCurled >= CONTROL.closedHandCurledFingers &&
        compactHand &&
        fingersTogether &&
        noClearPointing;
}

function getPointingVector(landmarks, palmSize, openFingers, suppressPointing = false) {
    if (suppressPointing || openFingers >= 4) {
        return { x: 0, y: 0, label: '张开手' };
    }

    let x = 0;
    let y = 0;
    let totalWeight = 0;
    const activeNames = [];

    FINGER_DEFS.forEach(finger => {
        const tip = landmarks[finger.tip];
        const base = landmarks[finger.base];
        const joint = landmarks[finger.joint];
        const baseToTip = {
            x: tip.x - base.x,
            y: tip.y - base.y
        };
        const jointToTip = {
            x: tip.x - joint.x,
            y: tip.y - joint.y
        };
        const length = Math.hypot(baseToTip.x, baseToTip.y);
        const extension = getDistance3D(tip, base) / palmSize;

        if (length < CONTROL.pointDeadzone * palmSize || extension < 0.62) return;

        const straightness = dot(normalize2D(baseToTip), normalize2D(jointToTip));
        if (straightness < 0.35) return;

        const weight = clamp((extension - 0.62) / 0.58, 0, 1) * clamp((straightness - 0.35) / 0.65, 0, 1);
        if (weight <= 0.05) return;

        const dir = normalize2D(baseToTip);
        x += dir.x * weight;
        y += dir.y * weight;
        totalWeight += weight;
        activeNames.push(finger.name);
    });

    if (totalWeight === 0) {
        return { x: 0, y: 0, label: '指向待命' };
    }

    const averaged = normalize2D({ x: x / totalWeight, y: y / totalWeight });
    const strength = clamp(totalWeight / 1.4, 0.35, 1);

    // 摄像头预览是镜像显示，横向取反后手感会和用户看到的方向一致。
    const screenX = -averaged.x;
    const screenY = averaged.y;

    return {
        x: screenX * strength,
        y: screenY * strength,
        label: `${activeNames.slice(0, 2).join('+')}指向`
    };
}

function normalize2D(v) {
    const length = Math.hypot(v.x, v.y) || 1;
    return { x: v.x / length, y: v.y / length };
}

function dot(a, b) {
    return a.x * b.x + a.y * b.y;
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function updateLoading(msg) {
    if (loadingMessage) loadingMessage.textContent = msg;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function updateFps() {
    frameCount++;
    const now = performance.now();
    if (now - lastFpsTime >= 1000) {
        fpsCounter.textContent = Math.round(frameCount * 1000 / (now - lastFpsTime)) + ' FPS';
        frameCount = 0;
        lastFpsTime = now;
    }
    requestAnimationFrame(updateFps);
}

// ==================== 启动 ====================
document.addEventListener('DOMContentLoaded', init);

window.addEventListener('resize', () => {
    if (universeScene) universeScene.onWindowResize();
});

window.addEventListener('beforeunload', stopTracking);
