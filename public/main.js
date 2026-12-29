// ─── 전역 커스텀 UI ───
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;

    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-20px)';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

function showCustomDialog(options) {
    return new Promise((resolve) => {
        const dialog = document.getElementById('custom-dialog');
        const title = document.getElementById('dialog-title');
        const message = document.getElementById('dialog-message');
        const input = document.getElementById('dialog-input');
        const btnCancel = document.getElementById('btn-dialog-cancel');
        const btnConfirm = document.getElementById('btn-dialog-confirm');

        title.textContent = options.title || '알림';
        message.textContent = options.message || '';

        if (options.type === 'prompt') {
            input.style.display = 'block';
            input.value = options.defaultValue || '';
            input.focus();
            
            if (options.requireMatch) {
                btnConfirm.disabled = true;
                input.oninput = () => {
                    btnConfirm.disabled = input.value !== options.requireMatch;
                };
            } else {
                btnConfirm.disabled = false;
                input.oninput = null;
            }
        } else {
            input.style.display = 'none';
            btnConfirm.disabled = false;
        }

        dialog.classList.add('visible');

        const cleanup = () => {
            dialog.classList.remove('visible');
            btnCancel.onclick = null;
            btnConfirm.onclick = null;
            input.oninput = null;
            btnConfirm.disabled = false;
        };

        btnCancel.onclick = () => {
            cleanup();
            resolve(options.type === 'prompt' ? null : false);
        };

        btnConfirm.onclick = () => {
            cleanup();
            resolve(options.type === 'prompt' ? input.value : true);
        };
    });
}

const showConfirm = (title, message) => showCustomDialog({ type: 'confirm', title, message });
const showPrompt = (title, message, defaultValue) => showCustomDialog({ type: 'prompt', title, message, defaultValue });

// ─── DOM 요소 ───
const libraryView = document.getElementById('library-view');
const libraryGrid = document.getElementById('library-grid');
const btnBackFolder = document.getElementById('btn-back');
const currentPathEl = document.getElementById('current-path');

const playerView = document.getElementById('player-view');
const btnClosePlayer = document.getElementById('btn-close-player');

const videoPlayer = document.getElementById('video-player');
const playerWrapper = document.getElementById('player-wrapper');
const loadingOverlay = document.getElementById('loading-overlay');
const loadingText = document.getElementById('loading-text');
const centerPlay = document.getElementById('center-play');
const btnLogout = document.getElementById('btn-logout');

const progressContainer = document.getElementById('progress-container');
const progressPlayed = document.getElementById('progress-played');
const progressBuffered = document.getElementById('progress-buffered');
const progressThumb = document.getElementById('progress-thumb');

const btnPlay = document.getElementById('btn-play');
const iconPlay = document.getElementById('icon-play');
const iconPause = document.getElementById('icon-pause');

const btnMute = document.getElementById('btn-mute');
const iconVol = document.getElementById('icon-vol');
const iconMuted = document.getElementById('icon-muted');
const volumeSlider = document.getElementById('volume-slider');

const timeDisplay = document.getElementById('time-display');

const btnQuality = document.getElementById('btn-quality');
const qualityMenu = document.getElementById('quality-menu');

const btnRepeat = document.getElementById('btn-repeat');

const btnFullscreen = document.getElementById('btn-fullscreen');
const btnPip = document.getElementById('btn-pip');
const iconFsEnter = document.getElementById('icon-fs-enter');
const iconFsExit = document.getElementById('icon-fs-exit');

const imageViewer = document.getElementById('image-viewer');
const btnCloseImage = document.getElementById('btn-close-image');
const btnPrevImage = document.getElementById('btn-prev-image');
const btnNextImage = document.getElementById('btn-next-image');
const viewerImg = document.getElementById('viewer-img');
const imageIndexText = document.getElementById('image-index-text');
const imageTitleText = document.getElementById('image-title-text');

// ─── 주요 상태 및 변수 ───
let hls = null;
let currentVideoId = null;
let currentQuality = null;
let qualities = [];
let isDirectPlaySupported = false;
// 화질을 연달아 빠르게 전환하면, 이전 loadQuality() 호출의 canplay/loadedmetadata
// 리스너가 아직 안 끝난 채로 새 호출이 시작될 수 있음. 리스너를 addEventListener로만
// 등록하면 이전 것이 제거되지 않고 남아있다가 나중에 발동해 오래된(stale) savedTime을
// 잘못 적용하는 문제가 있었음. 매 loadQuality() 호출마다 토큰을 새로 발급하고, 콜백
// 실행 시점에 자신의 토큰이 최신인지 확인해 오래된 콜백을 무시하도록 한다.
let qualityLoadToken = 0;
let activeMediaCleanup = null;
let controlsTimeout = null;
let isSeeking = false;
let currentBrowsePath = '';
let isPlayerMode = false;
let isImageViewerMode = false;
let isRepeat = false;
let currentImages = [];
let currentImageIndex = -1;

let currentViewMode = 'folder'; // 'folder' | 'video'
let currentSortBy = 'name'; // 'name' | 'added' | 'duration' | 'size' | 'resolution'
let currentSortOrder = 'asc'; // 'asc' | 'desc'
let lastLoadedData = { folders: [], videos: [] };

let currentRenderLimit = 50;
const RENDER_CHUNK_SIZE = 50;
let intersectionObserver = null;
let imageObserver = null;
let cachedSortedVideos = [];
let thumbnailCacheVersion = 1;

if (window.IntersectionObserver) {
    intersectionObserver = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting) {
            loadMoreItems();
        }
    }, { rootMargin: '200px' });

    imageObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const img = entry.target;
                if (img.dataset.src) {
                    img.src = img.dataset.src;
                    img.removeAttribute('data-src');
                }
                observer.unobserve(img);
            }
        });
    }, { rootMargin: '300px' });
}

const tabFolder = document.getElementById('tab-folder');
const tabVideo = document.getElementById('tab-video');
const sortSelect = document.getElementById('sort-select');
const btnSortOrder = document.getElementById('btn-sort-order');
const iconAsc = document.querySelector('.icon-asc');
const iconDesc = document.querySelector('.icon-desc');

// ─── 뷰 전환 로직 ───
function clearPendingMediaLoad() {
    if (activeMediaCleanup) {
        activeMediaCleanup();
        activeMediaCleanup = null;
    }
}

function resetProgressUI() {
    progressPlayed.style.width = '0%';
    progressBuffered.style.width = '0%';
    progressThumb.style.left = '0%';
    timeDisplay.textContent = '0:00 / 0:00';
}

function showLibrary() {
    isPlayerMode = false;
    isImageViewerMode = false;
    qualityLoadToken++;
    clearPendingMediaLoad();
    cancelScheduledLoading();
    hideLoading();
    document.body.classList.remove('player-mode');

    if (hls) {
        hls.destroy();
        hls = null;
    }
    if (currentVideoId) {
        fetch(`/api/hls/${currentVideoId}/stop`, { method: 'POST' }).catch(() => {});
    }
    currentVideoId = null;
    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.load();
    resetProgressUI();

    playerView.classList.remove('visible');
    playerView.classList.add('hidden');
    if (imageViewer) imageViewer.classList.add('hidden');
    libraryView.classList.remove('hidden');

    const history = viewHistory[getHistoryKey()];
    if (history && history.scroll) {
        setTimeout(() => {
            window.scrollTo({ top: history.scroll, behavior: 'instant' });
        }, 0);
    }

    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
    }
}

// 브라우저 탭 종료, 새로고침, 뒤로가기 시 인코딩 즉시 종료 처리
window.addEventListener('beforeunload', () => {
    if (currentVideoId) {
        navigator.sendBeacon(`/api/hls/${currentVideoId}/stop`);
    }
});

function showPlayer() {
    saveCurrentHistory();
    isPlayerMode = true;
    document.body.classList.add('player-mode');
    libraryView.classList.add('hidden');
    playerView.classList.remove('hidden');
    playerView.classList.add('visible');
}

btnClosePlayer.onclick = showLibrary;

// ─── 정렬 헬퍼 ───
function getResolutionValue(resStr) {
    if (!resStr) return 0;
    const match = resStr.match(/(\d+)x(\d+)/);
    if (match) return parseInt(match[2], 10);
    return 0;
}

function sortItems(items, isFolder = false) {
    return [...items].sort((a, b) => {
        let valA, valB;

        if (currentSortBy === 'name') {
            valA = isFolder ? a.name.toLowerCase() : a.file_name.toLowerCase();
            valB = isFolder ? b.name.toLowerCase() : b.file_name.toLowerCase();
        } else if (currentSortBy === 'duration') {
            valA = isFolder ? (a.max_duration || 0) : (a.type === 'image' ? -1 : (a.duration || 0));
            valB = isFolder ? (b.max_duration || 0) : (b.type === 'image' ? -1 : (b.duration || 0));
        } else if (currentSortBy === 'size') {
            valA = isFolder ? (a.total_size || 0) : (a.file_size || 0);
            valB = isFolder ? (b.total_size || 0) : (b.file_size || 0);
        } else if (currentSortBy === 'added') {
            valA = isFolder ? (a.modified_at || 0) : (a.file_added_at || 0);
            valB = isFolder ? (b.modified_at || 0) : (b.file_added_at || 0);
        } else if (currentSortBy === 'resolution') {
            valA = isFolder ? (a.max_resolution_value || 0) : getResolutionValue(a.resolution);
            valB = isFolder ? (b.max_resolution_value || 0) : getResolutionValue(b.resolution);
        }

        if (valA < valB) return currentSortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return currentSortOrder === 'asc' ? 1 : -1;
        const nameA = (isFolder ? a.name : a.file_name || "").toLowerCase();
        const nameB = (isFolder ? b.name : b.file_name || "").toLowerCase();
        return nameA.localeCompare(nameB);
    });
}

// ─── 화면 상태 복원 이력 ───
const viewHistory = {};

function getHistoryKey() {
    return currentViewMode === 'folder' ? `folder:${currentBrowsePath}` : 'videos';
}

function saveCurrentHistory() {
    viewHistory[getHistoryKey()] = {
        scroll: window.scrollY,
        limit: currentRenderLimit
    };
}

// ─── 데이터 로드 ───
async function loadLibrary() {
    libraryGrid.innerHTML = '<div class="empty-grid">불러오는 중...</div>';
    const pathBar = document.getElementById('path-bar');

    try {
        if (currentViewMode === 'folder') {
            pathBar.style.display = 'flex';
            if (currentBrowsePath) {
                btnBackFolder.style.display = 'flex';
                const parts = currentBrowsePath.split('/');
                currentPathEl.innerHTML = `📂 ${parts.join(' / ')}`;
            } else {
                btnBackFolder.style.display = 'none';
                currentPathEl.innerHTML = '📂 루트';
            }

            const res = await fetch(`/api/browse?path=${encodeURIComponent(currentBrowsePath)}`);
            if (res.status === 401) {
                checkAuthStatus();
                return;
            }
            lastLoadedData = await res.json();
        } else {
            pathBar.style.display = 'none';
            const res = await fetch(`/api/videos`);
            if (res.status === 401) {
                checkAuthStatus();
                return;
            }
            const allVideos = await res.json();
            lastLoadedData = { folders: [], videos: allVideos };
        }

        renderLibrary();
        hideLoading();
    } catch (err) {
        libraryGrid.innerHTML = '<div class="empty-grid">데이터를 불러올 수 없습니다.</div>';
        hideLoading();
    }
}

async function browsePath(targetPath) {
    saveCurrentHistory();
    currentBrowsePath = targetPath;
    currentViewMode = 'folder';
    updateTabsUI();

    const pathBar = document.getElementById('path-bar');
    pathBar.style.display = 'flex';
    if (currentBrowsePath) {
        btnBackFolder.style.display = 'flex';
        const parts = currentBrowsePath.split('/');
        currentPathEl.innerHTML = `📂 ${parts.join(' / ')}`;
    } else {
        btnBackFolder.style.display = 'none';
        currentPathEl.innerHTML = '📂 루트';
    }

    showLoading();
    try {
        const res = await fetch(`/api/browse?path=${encodeURIComponent(targetPath)}`);
        if (res.status === 401) {
            checkAuthStatus();
            return;
        }
        lastLoadedData = await res.json();
        renderLibrary();
        hideLoading();
    } catch (err) {
        libraryGrid.innerHTML = '<div class="empty-grid">데이터를 불러올 수 없습니다.</div>';
        hideLoading();
    }
}

// ─── 화면 렌더링 ───
function renderLibrary() {
    libraryGrid.innerHTML = '';
    const { folders, videos } = lastLoadedData;

    if (folders.length === 0 && videos.length === 0) {
        libraryGrid.innerHTML = '<div class="empty-grid">표시할 항목이 없습니다.</div>';
        return;
    }

    if (currentViewMode === 'folder') {
        // 폴더 카드
        const sortedFolders = sortItems(folders, true);
        sortedFolders.forEach(folder => {
            const card = document.createElement('div');
            card.className = 'media-card folder-card';

            let thumbHtml = '<div class="thumb-bg">📁</div>';

            if (folder.thumbnail_url) {
                const thumbUrl = `${folder.thumbnail_url}?v=${thumbnailCacheVersion}`;
                thumbHtml = `
                            <div class="fallback-icon">📁</div>
                            <div class="folder-badge">
                                <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                                    <path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/>
                                </svg>
                            </div>
                            <img class="thumb-bg lazy-image" data-src="${thumbUrl}" alt="folder-thumbnail" onerror="this.parentElement.classList.add('no-thumb');">
                        `;
            }

            let countsHtml = '';
            if (folder.videoCount > 0 || folder.imageCount > 0) {
                countsHtml = '<div class="folder-counts">';
                if (folder.videoCount > 0) {
                    countsHtml += `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z"/></svg><span>${folder.videoCount}</span>`;
                }
                if (folder.imageCount > 0) {
                    countsHtml += `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg><span>${folder.imageCount}</span>`;
                }
                countsHtml += '</div>';
            }

            card.innerHTML = `
                        ${thumbHtml}
                        ${countsHtml}
                        <div class="card-info">
                            <div class="card-title">${folder.name}</div>
                        </div>
                    `;
            card.onclick = () => {
                browsePath(folder.path);
            };

            libraryGrid.appendChild(card);
            
            if (imageObserver) {
                const lazyImg = card.querySelector('.lazy-image');
                if (lazyImg) imageObserver.observe(lazyImg);
            }
        });
    }

    // 미디어 카드 (정렬 적용)
    cachedSortedVideos = sortItems(videos, false);
    currentImages = cachedSortedVideos.filter(v => v.type === 'image');
    const historyKey = getHistoryKey();
    const history = viewHistory[historyKey];

    currentRenderLimit = history ? history.limit : RENDER_CHUNK_SIZE;

    renderVideoChunk();

    if (history && history.scroll) {
        setTimeout(() => {
            window.scrollTo({ top: history.scroll, behavior: 'instant' });
        }, 0);
    } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
    }
}

function renderVideoChunk() {
    const oldSentinel = document.getElementById('scroll-sentinel');
    if (oldSentinel) {
        if (intersectionObserver) intersectionObserver.unobserve(oldSentinel);
        oldSentinel.remove();
    }

    const currentCount = libraryGrid.querySelectorAll('.media-card.video-card, .media-card.image-card').length;
    const itemsToRender = cachedSortedVideos.slice(currentCount, currentRenderLimit);

    itemsToRender.forEach(video => {
        const card = document.createElement('div');
        card.className = `media-card ${video.type === 'image' ? 'image-card' : 'video-card'}`;

        let thumbHtml = `<div class="fallback-icon">${video.type === 'image' ? '🖼️' : '🎬'}</div>`;
        if (video.thumbnail_url) {
            thumbHtml += `<img class="thumb-bg lazy-image" data-src="${video.thumbnail_url}?v=${thumbnailCacheVersion}" alt="thumbnail" onerror="this.parentElement.classList.add('no-thumb');">`;
        } else {
            card.classList.add('no-thumb');
        }

        const durationHtml = video.type === 'image' ? '' : `<span>${formatTime(video.duration)}</span>`;
        const resHtml = video.resolution && video.resolution !== 'unknown' ? `<span>${video.resolution}</span>` : '';
        
        let bitrateHtml = '';
        if (video.type !== 'image' && video.file_size && video.duration > 0) {
            const mbps = ((video.file_size * 8) / video.duration / 1000000).toFixed(1);
            bitrateHtml = `<span>${mbps} Mbps</span>`;
        }

        const addedDateText = formatDate(video.file_added_at);
        const addedDateHtml = addedDateText ? `<div class="card-date">${addedDateText}</div>` : '';

        card.innerHTML = `
                    ${thumbHtml}
                    <div class="card-info">
                        <div class="card-title">${video.file_name}</div>
                        <div class="card-meta">
                            ${durationHtml}
                            ${resHtml}
                            ${bitrateHtml}
                        </div>
                        ${addedDateHtml}
                    </div>
                `;

        card.onclick = () => {
            if (video.type === 'image') {
                showImageViewer(video.id);
            } else {
                selectVideo(video.id);
            }
        };

        libraryGrid.appendChild(card);
        
        if (imageObserver) {
            const lazyImg = card.querySelector('.lazy-image');
            if (lazyImg) imageObserver.observe(lazyImg);
        }
    });

    if (currentRenderLimit < cachedSortedVideos.length) {
        const sentinel = document.createElement('div');
        sentinel.id = 'scroll-sentinel';
        sentinel.style.height = '1px';
        sentinel.style.width = '100%';
        sentinel.style.gridColumn = '1 / -1';
        libraryGrid.appendChild(sentinel);

        if (intersectionObserver) {
            intersectionObserver.observe(sentinel);
        }
    }
}

function loadMoreItems() {
    if (currentRenderLimit < cachedSortedVideos.length) {
        currentRenderLimit += RENDER_CHUNK_SIZE;
        renderVideoChunk();
    }
}

function updateTabsUI() {
    if (currentViewMode === 'folder') {
        tabFolder.classList.add('active');
        tabVideo.classList.remove('active');
    } else {
        tabVideo.classList.add('active');
        tabFolder.classList.remove('active');
    }
}

// ─── 상단 UI 이벤트 리스너 ───
tabFolder.onclick = () => {
    if (currentViewMode !== 'folder') {
        saveCurrentHistory();
        currentViewMode = 'folder';
        updateTabsUI();
        loadLibrary();
    }
};

tabVideo.onclick = () => {
    if (currentViewMode !== 'video') {
        saveCurrentHistory();
        currentViewMode = 'video';
        updateTabsUI();
        loadLibrary();
    }
};

sortSelect.onchange = (e) => {
    currentSortBy = e.target.value;
    renderLibrary();
};

btnSortOrder.onclick = () => {
    currentSortOrder = currentSortOrder === 'asc' ? 'desc' : 'asc';
    if (currentSortOrder === 'asc') {
        iconAsc.style.display = 'block';
        iconDesc.style.display = 'none';
    } else {
        iconAsc.style.display = 'none';
        iconDesc.style.display = 'block';
    }
    renderLibrary();
};

// 폴더 뒤로 가기
btnBackFolder.onclick = () => {
    if (!currentBrowsePath) return;
    const parent = currentBrowsePath.includes('/')
        ? currentBrowsePath.substring(0, currentBrowsePath.lastIndexOf('/'))
        : '';
    browsePath(parent);
};

// ─── 이미지 뷰어 로직 ───
function showImageViewer(id) {
    saveCurrentHistory();
    isImageViewerMode = true;
    document.body.classList.add('player-mode');
    libraryView.classList.add('hidden');
    if (imageViewer) imageViewer.classList.remove('hidden');

    currentImageIndex = currentImages.findIndex(img => img.id === id);
    if (currentImageIndex !== -1) {
        loadImage(currentImageIndex);
    }
}

function loadImage(index) {
    if (index < 0 || index >= currentImages.length) return;
    const imgData = currentImages[index];
    if (viewerImg) viewerImg.src = `/api/image/${imgData.id}?token=${window.streamToken || ''}`;
    if (imageIndexText) imageIndexText.textContent = `${index + 1} / ${currentImages.length}`;
    if (imageTitleText) imageTitleText.textContent = imgData.file_name;

    if (btnPrevImage) btnPrevImage.style.display = index > 0 ? 'flex' : 'none';
    if (btnNextImage) btnNextImage.style.display = index < currentImages.length - 1 ? 'flex' : 'none';
}

if (btnCloseImage) btnCloseImage.onclick = showLibrary;
if (btnPrevImage) {
    btnPrevImage.onclick = () => {
        if (currentImageIndex > 0) {
            currentImageIndex--;
            loadImage(currentImageIndex);
        }
    };
}
if (btnNextImage) {
    btnNextImage.onclick = () => {
        if (currentImageIndex < currentImages.length - 1) {
            currentImageIndex++;
            loadImage(currentImageIndex);
        }
    };
}

// ─── 영상 선택 및 재생 ───
async function selectVideo(id) {
    currentVideoId = id;
    resetProgressUI();
    showPlayer();
    showLoading('영상 정보 불러오는 중...');

    try {
        const res = await fetch(`/api/hls/${id}/qualities`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        // 요청 도중 플레이어를 닫거나 다른 영상으로 전환된 경우 무시
        if (currentVideoId !== id || !isPlayerMode) return;

        qualities = data.qualities || [];
        isDirectPlaySupported = Boolean(data.isDirectPlaySupported);

        // iOS 기기에서 4K 초과 초고화질 디코딩 시 프리징 방지
        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        let defaultQuality = 'original';
        if (isIOS && qualities.length > 0 && qualities[0].height > 2160) {
            const safeQuality = qualities.find(q => q.name !== 'original' && q.height <= 2160);
            if (safeQuality) {
                defaultQuality = safeQuality.name;
                console.log(`⚠️ iOS 기기에서 초고화질 재생 프리징을 방지하기 위해 기본 화질을 ${defaultQuality}로 하향합니다.`);
            }
        }

        loadQuality(defaultQuality);
    } catch (err) {
        console.error('영상 정보 로드 실패:', err);
        hideLoading();
        showToast('영상 정보를 불러오지 못했습니다.', 'error');
    }
}

// ─── 화질 로드 (수동 전환 핵심 로직) ───
function loadQuality(quality) {
    const myLoadToken = ++qualityLoadToken;
    const savedTime = videoPlayer.currentTime || 0;
    const wasPaused = videoPlayer.paused;

    clearPendingMediaLoad();
    cancelScheduledLoading();
    currentQuality = quality;
    showLoading('화질 변환 중...');
    updateQualityMenu();

    if (hls) {
        hls.destroy();
        hls = null;
    }

    // 브라우저 비디오 디코더 초기화 (Safari 버그 방지)
    videoPlayer.removeAttribute('src');
    videoPlayer.load();

    const resumeIfNeeded = () => {
        if (!wasPaused || savedTime === 0) {
            videoPlayer.play().catch(() => {});
        }
    };

    // 1. Direct Play (TS 변환 없는 원본 스트리밍)
    if (quality === 'original' && isDirectPlaySupported) {
        console.log('⚡ Direct Play 모드로 스트리밍 (TS 변환 없음)');
        let seekApplied = savedTime <= 0;
        const onLoadedMetadata = () => {
            if (myLoadToken !== qualityLoadToken) return;
            if (!seekApplied && savedTime > 0) {
                seekApplied = true;
                videoPlayer.currentTime = savedTime;
            }
            resumeIfNeeded();
        };
        const onCanPlay = () => {
            clearPendingMediaLoad();
            if (myLoadToken !== qualityLoadToken) return;
            hideLoading();
        };
        activeMediaCleanup = () => {
            videoPlayer.removeEventListener('loadedmetadata', onLoadedMetadata);
            videoPlayer.removeEventListener('canplay', onCanPlay);
        };
        videoPlayer.addEventListener('loadedmetadata', onLoadedMetadata);
        videoPlayer.addEventListener('canplay', onCanPlay);
        videoPlayer.src = `/api/video/${currentVideoId}/direct?token=${window.streamToken || ''}`;
        videoPlayer.load();
        return;
    }

    // 2. HLS 스트리밍 (#EXT-X-START로 처음부터 목표 위치 세그먼트 요청)
    const m3u8Url = `/api/hls/${currentVideoId}/${quality}/index.m3u8?token=${window.streamToken || ''}${savedTime > 0 ? `&startTime=${savedTime}` : ''}`;

    if (videoPlayer.canPlayType('application/vnd.apple.mpegurl')) {
        const onNativeReady = () => {
            clearPendingMediaLoad();
            if (myLoadToken !== qualityLoadToken) return;
            hideLoading();
            if (savedTime > 0) videoPlayer.currentTime = savedTime;
            resumeIfNeeded();
        };
        activeMediaCleanup = () => {
            videoPlayer.removeEventListener('canplay', onNativeReady);
            videoPlayer.removeEventListener('loadedmetadata', onNativeReady);
        };
        videoPlayer.addEventListener('canplay', onNativeReady);
        videoPlayer.addEventListener('loadedmetadata', onNativeReady);
        videoPlayer.src = m3u8Url;
        videoPlayer.load();
    } else if (Hls.isSupported()) {
        hls = new Hls({
            startPosition: savedTime > 0 ? savedTime : -1,
            maxBufferLength: 30,
            maxMaxBufferLength: 60,
            maxBufferHole: 0.5,
            maxSeekHole: 2,
            enableWorker: true,
            lowLatencyMode: false,
            fragLoadingTimeOut: 30000,
            fragLoadingMaxRetry: 6,
            fragLoadingRetryDelay: 1000,
            levelLoadingTimeOut: 15000,
            levelLoadingMaxRetry: 4,
            startFragPrefetch: true,
        });
        hls.loadSource(m3u8Url);
        hls.attachMedia(videoPlayer);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (myLoadToken !== qualityLoadToken) return;
            if (savedTime > 0) videoPlayer.currentTime = savedTime;
            resumeIfNeeded();
        });

        const onCanPlay = () => {
            clearPendingMediaLoad();
            if (myLoadToken !== qualityLoadToken) return;
            hideLoading();
        };
        activeMediaCleanup = () => {
            videoPlayer.removeEventListener('canplay', onCanPlay);
        };
        videoPlayer.addEventListener('canplay', onCanPlay);

        hls.on(Hls.Events.ERROR, (event, data) => {
            if (!data.fatal || !hls) return;
            switch (data.type) {
                case Hls.ErrorTypes.NETWORK_ERROR:
                    console.warn('HLS 네트워크 오류, 자동 복구 시도...');
                    hls.startLoad();
                    break;
                case Hls.ErrorTypes.MEDIA_ERROR:
                    console.warn('HLS 미디어 오류, 자동 복구 시도...');
                    hls.recoverMediaError();
                    break;
                default:
                    console.error('HLS 치명적 오류:', data);
                    hideLoading();
                    break;
            }
        });
    }
}

// ─── 버퍼링 상태 감지 (200ms 디바운스로 짧은 오탐지 번쩍임 방지) ───
let loadingShowTimer = null;
function scheduleShowLoading(text) {
    if (loadingShowTimer) return;
    loadingShowTimer = setTimeout(() => {
        loadingShowTimer = null;
        showLoading(text);
    }, 200);
}
function cancelScheduledLoading() {
    if (loadingShowTimer) {
        clearTimeout(loadingShowTimer);
        loadingShowTimer = null;
    }
}

videoPlayer.addEventListener('waiting', () => {
    if (isPlayerMode && currentVideoId && !videoPlayer.paused) {
        scheduleShowLoading('버퍼링 중...');
    }
});
videoPlayer.addEventListener('stalled', () => {
    if (isPlayerMode && currentVideoId && !videoPlayer.paused) {
        scheduleShowLoading('데이터 대기 중...');
    }
});
videoPlayer.addEventListener('playing', () => {
    cancelScheduledLoading();
    hideLoading();
});

// ─── 화질 메뉴 ───
function updateQualityMenu() {
    qualityMenu.querySelectorAll('.quality-option').forEach(el => el.remove());

    qualities.forEach(q => {
        const option = document.createElement('div');
        option.className = `quality-option${q.name === currentQuality ? ' active' : ''}`;
        option.innerHTML = `<span class="check">${q.name === currentQuality ? '✓' : ''}</span><span>${q.label}</span>`;
        option.onclick = (e) => {
            e.stopPropagation();
            if (q.name !== currentQuality) loadQuality(q.name);
            qualityMenu.classList.remove('visible');
        };
        qualityMenu.appendChild(option);
    });
}

btnQuality.onclick = (e) => {
    e.stopPropagation();
    qualityMenu.classList.toggle('visible');
};

document.addEventListener('click', () => {
    qualityMenu.classList.remove('visible');
});

// ─── 재생/정지 ───
function togglePlay() {
    if (!currentVideoId || !isPlayerMode) return;
    if (videoPlayer.paused) videoPlayer.play().catch(() => {});
    else videoPlayer.pause();
}

btnPlay.onclick = togglePlay;
centerPlay.onclick = togglePlay;
videoPlayer.addEventListener('click', togglePlay);

videoPlayer.addEventListener('play', () => {
    iconPlay.style.display = 'none';
    iconPause.style.display = 'block';
    centerPlay.classList.remove('visible');
});

videoPlayer.addEventListener('pause', () => {
    cancelScheduledLoading();
    hideLoading();
    iconPlay.style.display = 'block';
    iconPause.style.display = 'none';
    centerPlay.classList.add('visible');
});

btnRepeat.onclick = () => {
    isRepeat = !isRepeat;
    btnRepeat.classList.toggle('active', isRepeat);
};

videoPlayer.addEventListener('ended', () => {
    if (isRepeat) {
        videoPlayer.currentTime = 0;
        videoPlayer.play().catch(() => {});
    } else {
        iconPlay.style.display = 'block';
        iconPause.style.display = 'none';
        centerPlay.classList.add('visible');
    }
});

// ─── 볼륨 ───
btnMute.onclick = () => {
    videoPlayer.muted = !videoPlayer.muted;
    updateVolumeUI();
};

volumeSlider.oninput = () => {
    videoPlayer.volume = parseFloat(volumeSlider.value);
    videoPlayer.muted = videoPlayer.volume === 0;
    updateVolumeUI();
};

function updateVolumeUI() {
    const muted = videoPlayer.muted || videoPlayer.volume === 0;
    iconVol.style.display = muted ? 'none' : 'block';
    iconMuted.style.display = muted ? 'block' : 'none';
    if (!videoPlayer.muted) volumeSlider.value = videoPlayer.volume;
}

// ─── 프로그레스 바 ───
videoPlayer.addEventListener('timeupdate', () => {
    if (!videoPlayer.paused && !videoPlayer.seeking) {
        cancelScheduledLoading();
        hideLoading();
    }
    if (!isSeeking && isPlayerMode) {
        updateProgress();
    }
});

function updateProgress() {
    const duration = videoPlayer.duration || 0;
    if (duration <= 0 || !isFinite(duration)) return;

    const current = videoPlayer.currentTime || 0;
    const pct = Math.min(100, (current / duration) * 100);
    progressPlayed.style.width = pct + '%';
    progressThumb.style.left = pct + '%';
    timeDisplay.textContent = `${formatTime(current)} / ${formatTime(duration)}`;

    if (videoPlayer.buffered.length > 0) {
        const buffEnd = videoPlayer.buffered.end(videoPlayer.buffered.length - 1);
        progressBuffered.style.width = Math.min(100, (buffEnd / duration) * 100) + '%';
    }
}

// 드래그 중에는 UI만 미리보기로 갱신하고 마우스를 놓을 때 1회만 currentTime 반영
// (드래그 중 픽셀마다 FFmpeg 인코더가 재시작되는 서버 부하 방지)
progressContainer.addEventListener('mousedown', (e) => {
    const duration = videoPlayer.duration || 0;
    if (duration <= 0 || !isFinite(duration)) return;

    isSeeking = true;
    let pendingTime = previewSeek(e, duration);

    const onMove = (moveEvent) => {
        pendingTime = previewSeek(moveEvent, duration);
    };
    const onUp = () => {
        isSeeking = false;
        videoPlayer.currentTime = pendingTime;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
});

function previewSeek(e, duration) {
    const rect = progressContainer.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetTime = pct * duration;
    progressPlayed.style.width = (pct * 100) + '%';
    progressThumb.style.left = (pct * 100) + '%';
    timeDisplay.textContent = `${formatTime(targetTime)} / ${formatTime(duration)}`;
    return targetTime;
}

// ─── 전체화면 ───
btnFullscreen.onclick = toggleFullscreen;

if (btnPip) {
    btnPip.onclick = async () => {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
            } else if (document.pictureInPictureEnabled && videoPlayer.requestPictureInPicture) {
                await videoPlayer.requestPictureInPicture();
            } else if (videoPlayer.webkitSupportsPresentationMode && videoPlayer.webkitSupportsPresentationMode('picture-in-picture')) {
                videoPlayer.webkitSetPresentationMode(
                    videoPlayer.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture'
                );
            } else {
                showToast('이 브라우저 또는 현재 비디오 상태에서는 PIP 기능을 지원하지 않습니다.', 'error');
            }
        } catch (err) {
            console.error('PIP 오류:', err);
            showToast('PIP 모드 전환 중 오류가 발생했습니다.', 'error');
        }
    };
}

function toggleFullscreen() {
    const isIPhone = /iPhone|iPod/i.test(navigator.userAgent);

    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        if (isIPhone && videoPlayer.webkitEnterFullscreen) {
            // 아이폰은 비디오 태그 자체만 전체화면 가능
            videoPlayer.webkitEnterFullscreen();
        } else if (playerWrapper.requestFullscreen) {
            playerWrapper.requestFullscreen().catch(() => { });
        } else if (playerWrapper.webkitRequestFullscreen) {
            playerWrapper.webkitRequestFullscreen(); // 아이패드 및 Mac Safari
        } else if (videoPlayer.webkitEnterFullscreen) {
            videoPlayer.webkitEnterFullscreen(); // 예비용
        }
    } else {
        if (document.exitFullscreen) {
            document.exitFullscreen().catch(() => { });
        } else if (document.webkitExitFullscreen) {
            document.webkitExitFullscreen(); // Mac Safari
        }
    }
}

const handleFsChange = () => {
    const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    iconFsEnter.style.display = isFs ? 'none' : 'block';
    iconFsExit.style.display = isFs ? 'block' : 'none';
};

document.addEventListener('fullscreenchange', handleFsChange);
document.addEventListener('webkitfullscreenchange', handleFsChange);

// ─── 컨트롤 자동 숨김 ───
let lastControlsMoveAt = 0;
playerWrapper.addEventListener('mousemove', () => {
    if (!isPlayerMode) return;
    const now = Date.now();
    if (now - lastControlsMoveAt < 150) return;
    lastControlsMoveAt = now;

    playerWrapper.classList.add('controls-visible');
    clearTimeout(controlsTimeout);
    controlsTimeout = setTimeout(() => {
        if (!videoPlayer.paused && !qualityMenu.classList.contains('visible')) {
            playerWrapper.classList.remove('controls-visible');
        }
    }, 3000);
});

playerWrapper.addEventListener('mouseleave', () => {
    if (!videoPlayer.paused && isPlayerMode) {
        playerWrapper.classList.remove('controls-visible');
    }
});

// ─── 키보드 단축키 ───
document.addEventListener('keydown', (e) => {
    if (isImageViewerMode) {
        if (e.key === 'Escape') {
            showLibrary();
            return;
        }
        if (e.key === 'ArrowLeft' && currentImageIndex > 0) {
            currentImageIndex--;
            loadImage(currentImageIndex);
        }
        if (e.key === 'ArrowRight' && currentImageIndex < currentImages.length - 1) {
            currentImageIndex++;
            loadImage(currentImageIndex);
        }
        return;
    }

    if (!isPlayerMode) return;

    // 플레이어 모드에서 ESC 누르면 라이브러리로 복귀 (전체화면 아닐 때만)
    if (e.key === 'Escape' && !document.fullscreenElement && !document.webkitFullscreenElement) {
        showLibrary();
        return;
    }

    switch (e.key) {
        case ' ':
            e.preventDefault();
            togglePlay();
            break;
        case 'ArrowLeft':
            e.preventDefault();
            videoPlayer.currentTime = Math.max(0, videoPlayer.currentTime - 5);
            break;
        case 'ArrowRight':
            e.preventDefault();
            videoPlayer.currentTime = Math.min(videoPlayer.duration, videoPlayer.currentTime + 5);
            break;
        case 'ArrowUp':
            e.preventDefault();
            videoPlayer.volume = Math.min(1, videoPlayer.volume + 0.1);
            volumeSlider.value = videoPlayer.volume;
            updateVolumeUI();
            break;
        case 'ArrowDown':
            e.preventDefault();
            videoPlayer.volume = Math.max(0, videoPlayer.volume - 0.1);
            volumeSlider.value = videoPlayer.volume;
            updateVolumeUI();
            break;
        case 'f':
        case 'F':
            toggleFullscreen();
            break;
        case 'm':
        case 'M':
            videoPlayer.muted = !videoPlayer.muted;
            updateVolumeUI();
            break;
        case 'p':
        case 'P':
            if (btnPip) btnPip.click();
            break;
    }
});

const btnResetAccount = document.getElementById('btn-reset-account');
if (btnResetAccount) {
    btnResetAccount.onclick = async () => {
        const confirmText = '계정 삭제 및 초기화';
        const result = await showCustomDialog({
            type: 'prompt',
            title: '위험: 계정 삭제 및 초기화',
            message: `이 작업은 되돌릴 수 없으며, 모든 관리자 정보 및 패스키가 삭제됩니다.\n계속하려면 아래 입력창에 "${confirmText}" 를 정확히 입력하세요.`,
            requireMatch: confirmText
        });

        if (result === confirmText) {
            try {
                const res = await fetch('/api/auth/reset', { method: 'POST' });
                if (res.ok) {
                    showToast('초기화가 완료되었습니다. 설정 화면으로 이동합니다.', 'success');
                    setTimeout(() => location.reload(), 1500);
                } else {
                    const err = await res.json();
                    showToast(err.error || '초기화 실패', 'error');
                }
            } catch (err) {
                console.error(err);
                showToast('초기화 중 오류가 발생했습니다.', 'error');
            }
        }
    };
}

// ─── 렌더링 유틸리티 ───
function formatTime(sec) {
    if (isNaN(sec) || sec < 0) return '0:00';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function showLoading(text) {
    loadingText.textContent = text || '로딩 중...';
    loadingOverlay.classList.add('visible');
}

function hideLoading() {
    loadingOverlay.classList.remove('visible');
}

// ─── 설정 로직 ───
const btnSettings = document.getElementById('btn-settings');
const settingsModal = document.getElementById('settings-modal');
const btnSettingsClose = document.getElementById('btn-settings-close');
const btnSettingsSaves = document.querySelectorAll('.btn-settings-save');
const inputMediaDir = document.getElementById('input-media-dir');

// 탭 전환 로직
const settingsTabs = document.querySelectorAll('.settings-tab');
const settingsPanes = document.querySelectorAll('.settings-pane');

const settingsLayoutEl = document.querySelector('.settings-layout');

settingsTabs.forEach(tab => {
    tab.addEventListener('click', () => {
        settingsTabs.forEach(t => t.classList.remove('active'));
        settingsPanes.forEach(p => p.classList.remove('active'));

        tab.classList.add('active');
        const targetId = tab.dataset.target;
        document.getElementById(targetId).classList.add('active');

        if (settingsLayoutEl) {
            settingsLayoutEl.classList.toggle('logs-wide', targetId === 'settings-logs');
            settingsLayoutEl.classList.toggle('thumbs-wide', targetId === 'settings-thumbnails');
        }

        if (targetId === 'settings-ffmpeg') {
            loadFfmpegSettings();
        }

        if (targetId === 'settings-thumbnails') {
            loadMissingThumbnails();
        } else {
            stopThumbsPolling();
        }

        if (targetId === 'settings-logs') {
            loadLogs({ reset: true });
            startLogsPolling();
        } else {
            stopLogsPolling();
        }
    });
});

// 패스키 포맷 헬퍼
function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function loadAccountInfo() {
    const displayUsername = document.getElementById('display-username');
    const passkeysContainer = document.getElementById('passkeys-list-container');

    try {
        passkeysContainer.innerHTML = '<div style="color: #a1a1aa; font-size: 13px;">불러오는 중...</div>';
        const res = await fetch('/api/auth/account-info');
        if (!res.ok) throw new Error('계정 정보를 불러올 수 없습니다.');
        const data = await res.json();

        displayUsername.value = data.username;
        const changePwdUsername = document.getElementById('change-pwd-username');
        if (changePwdUsername) changePwdUsername.value = data.username;

        if (data.passkeys && data.passkeys.length > 0) {
            let html = '<ul style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px;">';
            const isOnlyOne = data.passkeys.length === 1;

            function getIcon(deviceName) {
                const d = deviceName.toLowerCase();
                if (d.includes('iphone') || d.includes('ipad') || d.includes('android')) {
                    return `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" style="color: #a78bfa; margin-right: 8px; flex-shrink: 0;"><path d="M17 1.01L7 1c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM17 19H7V5h10v14z"/></svg>`;
                } else if (d.includes('mac') || d.includes('windows') || d.includes('linux')) {
                    return `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" style="color: #a78bfa; margin-right: 8px; flex-shrink: 0;"><path d="M21 2H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H3V4h18v12z"/></svg>`;
                } else {
                    return `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" style="color: #a78bfa; margin-right: 8px; flex-shrink: 0;"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>`;
                }
            }

            data.passkeys.forEach((pk, index) => {
                const disabledAttr = isOnlyOne ? 'disabled' : '';
                const disabledStyle = isOnlyOne ? 'opacity: 0.3; cursor: not-allowed; border-color: transparent;' : 'color: #ef4444; border-color: rgba(239, 68, 68, 0.3);';

                html += `
                            <li style="display: flex; justify-content: space-between; align-items: center; background: rgba(255,255,255,0.05); padding: 8px 12px; border-radius: 6px;">
                                <div style="display: flex; align-items: center;">
                                    ${getIcon(pk.name)}
                                    <div>
                                        <div style="font-size: 14px; color: #fff; font-weight: 500;">${pk.name}</div>
                                        <div style="font-size: 12px; color: #a1a1aa;">등록일: ${formatDate(pk.created_at)}</div>
                                    </div>
                                </div>
                                <div style="display: flex; gap: 6px;">
                                    <button class="btn-rename-passkey btn-secondary" data-id="${pk.id}" data-name="${pk.name}" style="padding: 4px 8px; font-size: 12px;">이름 변경</button>
                                    <button class="btn-delete-passkey btn-secondary" data-id="${pk.id}" ${disabledAttr} style="padding: 4px 8px; font-size: 12px; ${disabledStyle}">삭제</button>
                                </div>
                            </li>
                        `;
            });
            html += '</ul>';
            passkeysContainer.innerHTML = html;

            // 삭제 이벤트 바인딩
            document.querySelectorAll('.btn-delete-passkey').forEach(btn => {
                btn.onclick = async () => {
                    if (!(await showConfirm('패스키 삭제', '정말 이 패스키를 삭제하시겠습니까?'))) return;
                    try {
                        const delRes = await fetch(`/api/auth/passkeys/${btn.dataset.id}`, { method: 'DELETE' });
                        const delData = await delRes.json();
                        if (delData.success) {
                            loadAccountInfo(); // 재렌더링
                        } else {
                            showToast(delData.error || '삭제 실패', 'error');
                        }
                    } catch (err) {
                        showToast('패스키 삭제 중 오류가 발생했습니다.', 'error');
                    }
                };
            });

            // 이름 변경 이벤트 바인딩
            document.querySelectorAll('.btn-rename-passkey').forEach(btn => {
                btn.onclick = async () => {
                    const currentName = btn.dataset.name;
                    const newName = await showPrompt('이름 변경', '새로운 패스키 이름을 입력하세요:', currentName);
                    if (newName === null || newName.trim() === '') return;
                    if (newName.trim() === currentName) return;

                    try {
                        const res = await fetch(`/api/auth/passkeys/${btn.dataset.id}/name`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ name: newName })
                        });
                        const data = await res.json();
                        if (data.success) {
                            loadAccountInfo();
                        } else {
                            showToast(data.error || '이름 변경 실패', 'error');
                        }
                    } catch (err) {
                        showToast('이름 변경 중 오류가 발생했습니다.', 'error');
                    }
                };
            });
        } else {
            passkeysContainer.innerHTML = '<div style="color: #a1a1aa; font-size: 13px;">등록된 패스키가 없습니다.</div>';
        }
    } catch (err) {
        console.error(err);
        passkeysContainer.innerHTML = '<div style="color: #ef4444; font-size: 13px;">오류가 발생했습니다.</div>';
    }
}

const btnAddPasskey = document.getElementById('btn-add-passkey');
let isAddingPasskey = false;
if (btnAddPasskey) {
    btnAddPasskey.onclick = async () => {
        if (isAddingPasskey) return;
        isAddingPasskey = true;
        btnAddPasskey.disabled = true;
        try {
            const optRes = await fetch('/api/auth/passkey/add-options');
            const optData = await optRes.json();

            if (optData.error) return showToast(optData.error, 'error');

            let attResp;
            try {
                attResp = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: optData });
            } catch (error) {
                if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
                    return showToast('패스키 생성이 취소되었습니다.', 'info');
                }
                throw error;
            }

            const verRes = await fetch('/api/auth/passkey/add-verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(attResp)
            });
            const verData = await verRes.json();
            if (verData.verified) {
                showToast('새 패스키가 추가되었습니다!', 'success');
                loadAccountInfo();
            } else {
                showToast('패스키 등록 실패: ' + (verData.error || '알 수 없는 오류'), 'error');
            }
        } catch (err) {
            console.error(err);
            showToast('패스키 생성 중 오류가 발생했습니다.', 'error');
        } finally {
            isAddingPasskey = false;
            btnAddPasskey.disabled = false;
        }
    };
}

const formChangePassword = document.getElementById('form-change-password');
if (formChangePassword) {
    formChangePassword.onsubmit = async (e) => {
        e.preventDefault();
        document.activeElement?.blur();

        const currentPassword = document.getElementById('current-password').value;
        const newPassword = document.getElementById('new-password').value;

        try {
            const res = await fetch('/api/auth/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ currentPassword, newPassword })
            });
            const data = await res.json();

            if (data.success) {
                formChangePassword.submit(); // 비밀번호 변경 성공 시에만 브라우저 암호 업데이트 유도
                showToast('비밀번호가 성공적으로 변경되었습니다.', 'success');
                document.getElementById('current-password').value = '';
                document.getElementById('new-password').value = '';
            } else {
                showToast('비밀번호 변경 실패: ' + (data.error || '알 수 없는 오류'), 'error');
            }
        } catch (err) {
            console.error(err);
            showToast('비밀번호 변경 중 오류가 발생했습니다.', 'error');
        }
    };
}

async function loadTranscoderSettings() {
    try {
        const gpuInfo = document.getElementById('settings-gpu-info');
        if (gpuInfo) {
            if (gpuInfo.tagName === 'INPUT') gpuInfo.value = '조회 중...';
            else gpuInfo.innerText = '조회 중...';
        }
        const res = await fetch('/api/settings/transcoder');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (gpuInfo) {
            if (gpuInfo.tagName === 'INPUT') gpuInfo.value = data.gpu || '알 수 없는 하드웨어';
            else gpuInfo.innerText = data.gpu || '알 수 없는 하드웨어';
        }

        const encoderMap = new Map();
        if (Array.isArray(data.encoders)) {
            for (const enc of data.encoders) {
                encoderMap.set(enc.id, enc);
            }
        }

        const radios = document.getElementsByName('transcoder_codec');
        let selectedApplied = false;
        for (let r of radios) {
            const info = encoderMap.get(r.value);
            const label = r.closest('.transcoder-option');
            const badge = label ? label.querySelector('.encoder-status-badge') : null;

            if (info) {
                const isUsable = Boolean(info.available) || r.value === 'libx264';
                r.disabled = !isUsable;
                if (label) {
                    label.classList.toggle('disabled', !isUsable);
                    label.title = !isUsable && info.reason ? info.reason : (info.device ? `장치: ${info.device}` : '');
                }
                if (badge) {
                    if (isUsable) {
                        badge.className = 'encoder-status-badge badge-available';
                        badge.innerText = '사용 가능';
                    } else if (!info.osSupported) {
                        badge.className = 'encoder-status-badge badge-unsupported';
                        badge.innerText = '미지원 OS';
                    } else {
                        badge.className = 'encoder-status-badge badge-unavailable';
                        badge.innerText = '사용 불가';
                    }
                }
            }

            if (r.value === data.codec && !r.disabled) {
                r.checked = true;
                selectedApplied = true;
            }
        }

        // 저장된 코덱이 현재 환경에서 사용 불가능하면 기본 CPU(libx264)로 안전 폴백 표시
        if (!selectedApplied) {
            for (let r of radios) {
                if (r.value === 'libx264') {
                    r.checked = true;
                    break;
                }
            }
        }
    } catch (err) {
        console.error('트랜스코더 설정 로드 오류:', err);
        const gpuInfo = document.getElementById('settings-gpu-info');
        if (gpuInfo) {
            if (gpuInfo.tagName === 'INPUT') gpuInfo.value = '불러오기 실패';
            else gpuInfo.innerText = '불러오기 실패';
        }
        document.querySelectorAll('#transcoder-encoder-list .encoder-status-badge').forEach(badge => {
            badge.className = 'encoder-status-badge badge-unavailable';
            badge.innerText = '확인 실패';
        });
    }
}

// ─── FFmpeg 관리 로직 ───
let ffmpegUpdatePollingTimer = null;
let isFfmpegPolling = false;
let ffmpegHideProgressTimer = null;

async function loadFfmpegSettings(forceCheck = false) {
    const currentVersionEl = document.getElementById('ffmpeg-current-version');
    const latestVersionEl = document.getElementById('ffmpeg-latest-version');
    const pathInput = document.getElementById('ffmpeg-current-path');
    const statusBadge = document.getElementById('ffmpeg-status-badge');
    const btnCheck = document.getElementById('btn-ffmpeg-check');
    const btnUpdate = document.getElementById('btn-ffmpeg-update');
    const btnUpdateText = document.getElementById('btn-ffmpeg-update-text');

    if (!currentVersionEl) return;

    try {
        if (forceCheck) {
            statusBadge.className = 'ffmpeg-badge badge-checking';
            statusBadge.innerText = '확인 중...';
            if (btnCheck) btnCheck.disabled = true;
        }

        const endpoint = forceCheck ? '/api/settings/ffmpeg/check' : '/api/settings/ffmpeg';
        const res = await fetch(endpoint, {
            method: forceCheck ? 'POST' : 'GET'
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        const current = data.current || {};
        const latest = data.latest || {};
        const updateState = data.updateState || {};

        currentVersionEl.innerText = current.installed ? (current.tag || `v${current.version}`) : '미설치';
        latestVersionEl.innerText = latest.releaseTag || (latest.latestVersion ? `v${latest.latestVersion}` : '-');
        if (pathInput) pathInput.value = current.path || '';

        const sourceBadge = document.getElementById('ffmpeg-source-badge');
        if (sourceBadge) {
            if (current.sourceType === 'system') {
                sourceBadge.className = 'ffmpeg-source-tag source-system';
                sourceBadge.innerHTML = '📦 리눅스 시스템 패키지 매니저 (APT 등)';
            } else if (current.sourceType === 'local') {
                sourceBadge.className = 'ffmpeg-source-tag source-local';
                sourceBadge.innerHTML = '⚡ LightMediaBox 직접 다운로드 (포터블)';
            } else {
                sourceBadge.className = 'ffmpeg-source-tag';
                sourceBadge.innerText = current.sourceLabel || '미설치';
            }
        }

        // 상태 뱃지 및 업데이트 버튼 활성화 처리
        if (updateState.isUpdating) {
            statusBadge.className = 'ffmpeg-badge badge-checking';
            statusBadge.innerText = '업데이트 진행 중';
            if (btnUpdate) btnUpdate.disabled = true;
            if (btnUpdateText) btnUpdateText.innerText = '업데이트 중...';
            showFfmpegProgress(updateState);
            startFfmpegPolling();
        } else if (latest.hasUpdate) {
            statusBadge.className = 'ffmpeg-badge badge-update-available';
            statusBadge.innerText = `업데이트 가능 (${latest.releaseTag || latest.latestVersion})`;
            if (btnUpdate) btnUpdate.disabled = false;
            if (btnUpdateText) btnUpdateText.innerText = `v${latest.latestVersion}로 업데이트`;
        } else if (current.installed) {
            statusBadge.className = 'ffmpeg-badge badge-up-to-date';
            statusBadge.innerText = '최신 버전 사용 중';
            if (btnUpdate) btnUpdate.disabled = false;
            if (btnUpdateText) btnUpdateText.innerText = '최신 버전 재설치';
        } else {
            statusBadge.className = 'ffmpeg-badge badge-error';
            statusBadge.innerText = '미설치';
            if (btnUpdate) btnUpdate.disabled = false;
            if (btnUpdateText) btnUpdateText.innerText = 'FFmpeg 설치하기';
        }

        if (forceCheck) {
            showToast('최신 버전 정보를 확인했습니다.', 'success');
        }
    } catch (err) {
        console.error('FFmpeg 정보 로드 오류:', err);
        if (statusBadge) {
            statusBadge.className = 'ffmpeg-badge badge-error';
            statusBadge.innerText = '조회 실패';
        }
        if (forceCheck) {
            showToast('최신 버전 확인에 실패했습니다.', 'error');
        }
    } finally {
        if (btnCheck) btnCheck.disabled = false;
    }
}

function showFfmpegProgress(state) {
    if (ffmpegHideProgressTimer) {
        clearTimeout(ffmpegHideProgressTimer);
        ffmpegHideProgressTimer = null;
    }
    const container = document.getElementById('ffmpeg-progress-container');
    const statusEl = document.getElementById('ffmpeg-progress-status');
    const percentEl = document.getElementById('ffmpeg-progress-percent');
    const barEl = document.getElementById('ffmpeg-progress-bar');

    if (!container) return;
    container.style.display = 'block';
    if (statusEl) statusEl.innerText = state.message || '진행 중...';
    if (percentEl) percentEl.innerText = `${state.percent || 0}%`;
    if (barEl) barEl.style.width = `${state.percent || 0}%`;
}

function hideFfmpegProgress() {
    if (ffmpegHideProgressTimer) {
        clearTimeout(ffmpegHideProgressTimer);
        ffmpegHideProgressTimer = null;
    }
    const container = document.getElementById('ffmpeg-progress-container');
    if (container) {
        container.style.display = 'none';
    }
}

function stopFfmpegPolling() {
    isFfmpegPolling = false;
    if (ffmpegUpdatePollingTimer) {
        clearTimeout(ffmpegUpdatePollingTimer);
        ffmpegUpdatePollingTimer = null;
    }
}

function startFfmpegPolling() {
    if (isFfmpegPolling) return;
    isFfmpegPolling = true;

    const poll = async () => {
        if (!isFfmpegPolling) return;

        try {
            const res = await fetch('/api/settings/ffmpeg/progress');
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const state = await res.json();

            if (!isFfmpegPolling) return;

            showFfmpegProgress(state);

            if (!state.isUpdating) {
                stopFfmpegPolling();

                if (state.step === 'completed') {
                    showToast(state.message || 'FFmpeg 업데이트가 완료되었습니다!', 'success');
                    ffmpegHideProgressTimer = setTimeout(() => {
                        hideFfmpegProgress();
                    }, 3000);
                } else if (state.step === 'error') {
                    showToast(state.error || 'FFmpeg 업데이트 중 오류가 발생했습니다.', 'error');
                }
                loadFfmpegSettings();
                loadTranscoderSettings();
                return;
            }
        } catch (err) {
            console.error('진행 상태 폴링 오류:', err);
        }

        if (isFfmpegPolling) {
            ffmpegUpdatePollingTimer = setTimeout(poll, 600);
        }
    };

    ffmpegUpdatePollingTimer = setTimeout(poll, 600);
}

// FFmpeg 관련 이벤트 바인딩
const btnFfmpegCheck = document.getElementById('btn-ffmpeg-check');
const btnFfmpegUpdate = document.getElementById('btn-ffmpeg-update');

if (btnFfmpegCheck) {
    btnFfmpegCheck.onclick = () => {
        loadFfmpegSettings(true);
    };
}

if (btnFfmpegUpdate) {
    btnFfmpegUpdate.onclick = async () => {
        const btnUpdateText = document.getElementById('btn-ffmpeg-update-text');
        try {
            btnFfmpegUpdate.disabled = true;
            if (btnFfmpegCheck) btnFfmpegCheck.disabled = true;
            if (btnUpdateText) btnUpdateText.innerText = '업데이트 시작 중...';

            showFfmpegProgress({
                percent: 0,
                message: '업데이트 요청 중...'
            });

            const res = await fetch('/api/settings/ffmpeg/update', { method: 'POST' });
            const data = await res.json();

            if (!res.ok) {
                throw new Error(data.error || '업데이트 요청에 실패했습니다.');
            }

            startFfmpegPolling();
        } catch (err) {
            console.error('업데이트 시작 실패:', err);
            showToast(err.message || '업데이트를 시작할 수 없습니다.', 'error');
            hideFfmpegProgress();
            btnFfmpegUpdate.disabled = false;
            if (btnFfmpegCheck) btnFfmpegCheck.disabled = false;
            loadFfmpegSettings();
        }
    };
}

btnSettings.onclick = async () => {
    try {
        const res = await fetch('/api/config');
        const config = await res.json();
        inputMediaDir.value = config.mediaDir || '';

        // 설정 창 열릴 때 계정 정보, 트랜스코딩 정보, FFmpeg 정보 로드
        loadAccountInfo();
        loadTranscoderSettings();
        loadFfmpegSettings();

        settingsModal.classList.add('visible');

        const activeTab = document.querySelector('.settings-tab.active');
        const isLogsActive = activeTab && activeTab.dataset.target === 'settings-logs';
        const isThumbsActive = activeTab && activeTab.dataset.target === 'settings-thumbnails';
        if (settingsLayoutEl) {
            settingsLayoutEl.classList.toggle('logs-wide', Boolean(isLogsActive));
            settingsLayoutEl.classList.toggle('thumbs-wide', Boolean(isThumbsActive));
        }
        if (isLogsActive) {
            loadLogs({ reset: true });
            startLogsPolling();
        }
        if (isThumbsActive) {
            loadMissingThumbnails();
        }
    } catch (err) {
        console.error('설정 로드 실패', err);
    }
};

btnSettingsClose.onclick = () => {
    stopLogsPolling();
    stopThumbsPolling();
    settingsModal.classList.remove('visible');
};

btnSettingsSaves.forEach(btn => {
    btn.onclick = async () => {
        const newDir = inputMediaDir.value.trim();
        if (!newDir) return showToast('경로를 입력해주세요.', 'error');

        let selectedCodec = 'libx264';
        const radios = document.getElementsByName('transcoder_codec');
        for (let r of radios) {
            if (r.checked) {
                selectedCodec = r.value;
                break;
            }
        }

        try {
            showLoading('설정을 적용하고 있습니다...');
            stopLogsPolling();
            stopThumbsPolling();
            settingsModal.classList.remove('visible');

            const resConfig = await fetch('/api/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mediaDir: newDir })
            });
            
            await fetch('/api/settings/transcoder', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ codec: selectedCodec })
            });

            const data = await resConfig.json();
            if (data.success) {
                // 성공 시 뷰 전환(폴더뷰로) 및 초기 경로 재로드
                currentViewMode = 'folder';
                updateTabsUI();
                browsePath('');
                showToast('설정이 성공적으로 저장되었습니다.', 'success');
            } else {
                showToast('경로 변경 실패: ' + (data.error || '알 수 없는 오류'), 'error');
            }
        } catch (err) {
            console.error(err);
            showToast('설정 중 오류가 발생했습니다: ' + err.message, 'error');
        } finally {
            hideLoading();
        }
    };
});

// ─── 시스템 폴더 브라우저 ───
const btnBrowsePath = document.getElementById('btn-browse-path');
const systemBrowser = document.getElementById('system-browser');

btnBrowsePath.onclick = (e) => {
    e.preventDefault();
    if (systemBrowser.style.display === 'flex') {
        systemBrowser.style.display = 'none';
    } else {
        systemBrowser.style.display = 'flex';
        loadSystemBrowse(inputMediaDir.value);
    }
};

async function loadSystemBrowse(targetPath) {
    systemBrowser.innerHTML = '<div style="color:#a1a1aa; font-size:13px; text-align:center; padding:16px;">로딩 중...</div>';
    try {
        const res = await fetch(`/api/system-browse?path=${encodeURIComponent(targetPath || '')}`);
        if (!res.ok) throw new Error('경로를 불러올 수 없습니다.');
        const data = await res.json();

        // 폴더 이동 시 실시간으로 경로 입력창 업데이트
        if (data.currentPath) {
            inputMediaDir.value = data.currentPath;
        }

        systemBrowser.innerHTML = '';

        const header = document.createElement('div');
        header.style.display = 'flex';
        header.style.justifyContent = 'space-between';
        header.style.alignItems = 'center';
        header.style.borderBottom = '1px solid rgba(255,255,255,0.1)';
        header.style.paddingBottom = '8px';
        header.style.marginBottom = '8px';
        header.style.gap = '8px';

        const currentPathSpan = document.createElement('span');
        currentPathSpan.style.fontSize = '12px';
        currentPathSpan.style.color = '#a78bfa';
        currentPathSpan.style.wordBreak = 'break-all';
        currentPathSpan.style.fontWeight = '600';
        currentPathSpan.textContent = data.currentPath || '내 PC (드라이브 목록)';

        header.appendChild(currentPathSpan);
        systemBrowser.appendChild(header);

        if (data.parentPath !== null) {
            const upBtn = document.createElement('div');
            upBtn.className = 'browser-item';
            upBtn.innerHTML = '<span>📁</span> <span>.. (상위 폴더)</span>';
            upBtn.onclick = () => loadSystemBrowse(data.parentPath);
            systemBrowser.appendChild(upBtn);
        }

        data.folders.forEach(f => {
            const fBtn = document.createElement('div');
            fBtn.className = 'browser-item';
            fBtn.innerHTML = `<span>📁</span> <span>${f.name}</span>`;
            fBtn.onclick = () => loadSystemBrowse(f.path);
            systemBrowser.appendChild(fBtn);
        });

        if (data.folders.length === 0 && data.parentPath === null && data.currentPath) {
            const emptyMsg = document.createElement('div');
            emptyMsg.style.color = '#71717a';
            emptyMsg.style.fontSize = '12px';
            emptyMsg.style.padding = '8px';
            emptyMsg.style.textAlign = 'center';
            emptyMsg.textContent = '폴더가 없습니다.';
            systemBrowser.appendChild(emptyMsg);
        }

    } catch (err) {
        systemBrowser.innerHTML = '<div style="color:#ef4444; font-size:13px; text-align:center; padding:16px;">경로를 불러올 수 없거나 권한이 없습니다.</div>';
    }
}

// ─── 인증 및 온보딩 로직 ───
const authView = document.getElementById('auth-view');
const authSetupForm = document.getElementById('auth-setup-form');
const authLoginForm = document.getElementById('auth-login-form');

const formRegister = document.getElementById('form-register');
const formLogin = document.getElementById('form-login');

async function checkAuthStatus() {
    try {
        const res = await fetch('/api/auth/session');
        const data = await res.json();

        if (data.loggedIn) {
            authView.classList.add('hidden');
            libraryView.classList.remove('hidden');

            try {
                const tokenRes = await fetch('/api/auth/stream-token');
                const tokenData = await tokenRes.json();
                window.streamToken = tokenData.token;
            } catch (e) {
                console.error('스트리밍 토큰 발급 실패', e);
            }

            // 모바일 사파리 등에서 로그인 시 OS 키보드/줌 때문에 내려간 스크롤을 최상단으로 복구
            // WebAuthn UI 종료 및 화면 렌더링 후 적용되도록 충분한 지연 시간 확보 (300ms)
            setTimeout(() => window.scrollTo(0, 0), 300);

            if (currentViewMode === 'folder') {
                browsePath('');
            } else {
                loadLibrary();
            }
        } else {
            // Not logged in. Check setup status.
            authView.classList.remove('hidden');
            libraryView.classList.add('hidden');

            const setupRes = await fetch('/api/auth/setup-status');
            const setupData = await setupRes.json();

            if (setupData.isSetup) {
                authSetupForm.style.display = 'none';
                authLoginForm.style.display = 'block';
            } else {
                authSetupForm.style.display = 'block';
                authLoginForm.style.display = 'none';
            }
        }
    } catch (err) {
        console.error('인증 상태 확인 실패', err);
    }
}

formRegister.onsubmit = async (e) => {
    e.preventDefault();
    const username = document.getElementById('reg-username').value;
    const password = document.getElementById('reg-password').value;

    try {
        const res = await fetch('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (data.success) {
            showToast('관리자 계정이 생성되었습니다. 이제 로그인 후 패스키를 등록해주세요.', 'info');
            checkAuthStatus();
        } else {
            showToast(data.error || '회원가입 실패', 'error');
        }
    } catch (err) {
        showToast('회원가입 요청 중 오류가 발생했습니다.', 'error');
    }
};

let isLoginInFlight = false;
formLogin.onsubmit = async (e) => {
    e.preventDefault();
    if (isLoginInFlight) return;
    isLoginInFlight = true;

    const loginSubmitBtn = document.getElementById('btn-login-submit') || formLogin.querySelector('button[type="submit"]');
    const prevBtnText = loginSubmitBtn ? loginSubmitBtn.textContent : null;
    if (loginSubmitBtn) {
        loginSubmitBtn.disabled = true;
        loginSubmitBtn.textContent = '인증 중...';
    }
    document.activeElement?.blur();

    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;

    try {
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();

        if (data.success && data.require2FA) {
            const { SimpleWebAuthnBrowser } = window;
            if (!data.hasPasskey) {
                // 최초 로그인: 패스키 등록
                showToast('최초 1회 2단계 인증용 패스키를 등록해야 합니다.', 'info');
                const optRes = await fetch('/api/auth/passkey/register-options');
                const optData = await optRes.json();

                let attResp;
                try {
                    attResp = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: optData });
                } catch (error) {
                    if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
                        return showToast('패스키 등록이 취소되었습니다.', 'info');
                    }
                    throw error;
                }

                const verRes = await fetch('/api/auth/passkey/register-verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(attResp)
                });
                const verData = await verRes.json();
                if (verData.verified) {
                    // 패스키 모달이 완전히 닫힌 뒤 브라우저 암호 저장 유도 (iOS 모달 중첩 방지)
                    formLogin.submit();
                    showToast('패스키 등록 및 로그인이 완료되었습니다!', 'success');
                    await checkAuthStatus();
                } else {
                    showToast('패스키 등록 실패: ' + (verData.error || '알 수 없는 오류'), 'error');
                }
            } else {
                // 패스키 인증 (1단계 응답에 포함된 옵션을 우선 사용하여 불필요한 추가 대기 제거)
                let optData = data.authOptions;
                if (!optData) {
                    const optRes = await fetch('/api/auth/passkey/auth-options');
                    optData = await optRes.json();
                }

                let asseResp;
                try {
                    asseResp = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: optData });
                } catch (error) {
                    if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
                        return showToast('패스키 인증이 취소되었습니다.', 'info');
                    }
                    throw error;
                }

                const verRes = await fetch('/api/auth/passkey/auth-verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(asseResp)
                });
                const verData = await verRes.json();
                if (verData.verified) {
                    // 패스키 모달이 완전히 닫힌 뒤 브라우저 암호 저장 유도 (iOS 모달 중첩 방지)
                    formLogin.submit();
                    await checkAuthStatus();
                } else {
                    showToast('패스키 인증 실패: ' + (verData.error || '알 수 없는 오류'), 'error');
                }
            }
        } else {
            showToast(data.error || '로그인 실패', 'error');
        }
    } catch (err) {
        showToast('로그인 요청 중 오류가 발생했습니다.', 'error');
        console.error(err);
    } finally {
        isLoginInFlight = false;
        if (loginSubmitBtn) {
            loginSubmitBtn.disabled = false;
            loginSubmitBtn.textContent = prevBtnText || '로그인';
        }
    }
};

btnLogout.onclick = async () => {
    if (await showConfirm('로그아웃', '로그아웃하시겠습니까?')) {
        await fetch('/api/auth/logout', { method: 'POST' });
        checkAuthStatus();
    }
};

// 앱 초기화 시작
checkAuthStatus();

// ─── AirPlay & Chromecast 지원 ───

const btnAirplay = document.getElementById('btn-airplay');
const btnCastWrapper = document.getElementById('btn-cast-wrapper');

// 1. AirPlay (Safari 전용)
if (window.WebKitPlaybackTargetAvailabilityEvent) {
    videoPlayer.addEventListener('webkitplaybacktargetavailabilitychanged', function (event) {
        if (event.availability === 'available') {
            btnAirplay.style.display = 'block';
        } else {
            btnAirplay.style.display = 'none';
        }
    });

    btnAirplay.addEventListener('click', function () {
        videoPlayer.webkitShowPlaybackTargetPicker();
    });
}

// 2. Google Cast (Chromecast)
let castSession = null;

if (window.isCastAvailable) {
    window.initializeCastApi();
}

window.initializeCastApi = function() {
    cast.framework.CastContext.getInstance().setOptions({
        receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
        autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED
    });

    btnCastWrapper.style.display = 'block';

    btnCastWrapper.onclick = () => {
        try {
            cast.framework.CastContext.getInstance().requestSession().catch((err) => {
                if (err !== 'cancel') console.error('Cast session request error:', err);
            });
        } catch (e) {
            console.error('Cast API not ready', e);
        }
    };

    const context = cast.framework.CastContext.getInstance();
    context.addEventListener(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, function (event) {
        if (event.sessionState === cast.framework.SessionState.SESSION_STARTED || event.sessionState === cast.framework.SessionState.SESSION_RESUMED) {
            castSession = context.getCurrentSession();
            castCurrentVideo();
        } else if (event.sessionState === cast.framework.SessionState.SESSION_ENDED) {
            castSession = null;
        }
    });
}

function castCurrentVideo() {
    if (!castSession || !currentVideoId) return;

    const origin = window.location.origin;
    let url = '';

    const useDirectPlay = currentQuality === 'original' && isDirectPlaySupported;
    url = useDirectPlay
        ? `${origin}/api/video/${currentVideoId}/direct?token=${window.streamToken || ''}`
        : `${origin}/api/hls/${currentVideoId}/${currentQuality}/index.m3u8?token=${window.streamToken || ''}`;

    const mediaInfo = new chrome.cast.media.MediaInfo(url, useDirectPlay ? 'video/mp4' : 'application/x-mpegURL');

    const videoList = cachedSortedVideos.length > 0 ? cachedSortedVideos : (lastLoadedData.videos || []);
    const videoData = videoList.find(v => String(v.id) === String(currentVideoId));
    if (videoData) {
        const metadata = new chrome.cast.media.GenericMediaMetadata();
        metadata.title = videoData.file_name;
        mediaInfo.metadata = metadata;
    }

    const request = new chrome.cast.media.LoadRequest(mediaInfo);
    request.currentTime = videoPlayer.currentTime;

    castSession.loadMedia(request).then(
        function () {
            console.log('✅ 크롬캐스트로 전송 완료');
            videoPlayer.pause();
        },
        function (e) { console.error('❌ 크롬캐스트 전송 에러', e); }
    );
}

// 속도 측정 로직
const btnStartSpeedTest = document.getElementById('btn-start-speedtest');
const speedtestResultContainer = document.getElementById('speedtest-result-container');
const speedtestStatus = document.getElementById('speedtest-status');
const speedtestProgress = document.getElementById('speedtest-progress');
const speedtestMbps = document.getElementById('speedtest-mbps');

if (btnStartSpeedTest) {
    btnStartSpeedTest.addEventListener('click', () => {
        btnStartSpeedTest.disabled = true;
        btnStartSpeedTest.textContent = '측정 중...';
        speedtestResultContainer.style.display = 'block';
        speedtestStatus.textContent = '데이터 다운로드 중...';
        speedtestProgress.style.width = '0%';
        speedtestMbps.innerHTML = '0.0 <span style="font-size: 16px; color: rgba(255,255,255,0.5); font-weight: 400;">Mbps</span>';

        const startTime = performance.now();
        const xhr = new XMLHttpRequest();
        xhr.open('GET', `/api/speedtest/download?t=${Date.now()}`, true);

        xhr.onprogress = (event) => {
            if (event.lengthComputable) {
                const percentComplete = (event.loaded / event.total) * 100;
                speedtestProgress.style.width = percentComplete + '%';

                const currentTime = performance.now();
                const durationSeconds = (currentTime - startTime) / 1000;
                if (durationSeconds > 0) {
                    const loadedBits = event.loaded * 8;
                    const mbps = (loadedBits / 1000000) / durationSeconds;
                    speedtestMbps.innerHTML = `${mbps.toFixed(1)} <span style="font-size: 16px; color: rgba(255,255,255,0.5); font-weight: 400;">Mbps</span>`;
                }
            }
        };

        xhr.onload = () => {
            btnStartSpeedTest.disabled = false;
            btnStartSpeedTest.textContent = '다시 측정';
            if (xhr.status === 200) {
                speedtestStatus.textContent = '측정 완료';
                speedtestProgress.style.width = '100%';
                
                const endTime = performance.now();
                const durationSeconds = (endTime - startTime) / 1000;
                const loadedBits = 50 * 1024 * 1024 * 8;
                const finalMbps = (loadedBits / 1000000) / durationSeconds;
                speedtestMbps.innerHTML = `${finalMbps.toFixed(1)} <span style="font-size: 16px; color: rgba(255,255,255,0.5); font-weight: 400;">Mbps</span>`;
            } else {
                speedtestStatus.textContent = '측정 실패 (서버 오류)';
            }
        };

        xhr.onerror = () => {
            btnStartSpeedTest.disabled = false;
            btnStartSpeedTest.textContent = '다시 측정';
            speedtestStatus.textContent = '네트워크 오류 발생';
        };

        xhr.send();
    });
}

// ─── 로그 탭 로직 ───
const logsViewerEl = document.getElementById('logs-viewer');
const logsFilterBtns = document.querySelectorAll('.logs-filter-btn');
const logsAutoRefreshCheckbox = document.getElementById('logs-auto-refresh');
const btnLogsRefresh = document.getElementById('btn-logs-refresh');
const btnLogsCopy = document.getElementById('btn-logs-copy');
const btnLogsClear = document.getElementById('btn-logs-clear');
const logsCountAllEl = document.getElementById('logs-count-all');
const logsCountServerEl = document.getElementById('logs-count-server');
const logsCountFfmpegEl = document.getElementById('logs-count-ffmpeg');

let currentLogCategory = 'all';
let logsLastId = 0;
let logsClearVersion = -1;
let renderedLogs = [];
let logsPollingTimer = null;
let isLogsFetching = false;
let logsRequestSeq = 0;

const MAX_RENDERED_LOGS = 1000;

function formatLogTime(isoStr) {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return '--:--:--';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return hh + ':' + mm + ':' + ss;
}

function isLogsTabVisible() {
    const pane = document.getElementById('settings-logs');
    return Boolean(settingsModal?.classList.contains('visible') && pane?.classList.contains('active'));
}

function updateLogCounts(counts) {
    if (!counts) return;
    if (logsCountAllEl) logsCountAllEl.textContent = String(counts.all ?? 0);
    if (logsCountServerEl) logsCountServerEl.textContent = String(counts.server ?? 0);
    if (logsCountFfmpegEl) logsCountFfmpegEl.textContent = String(counts.ffmpeg ?? 0);
}

function createLogEntryElement(entry) {
    const row = document.createElement('div');
    row.className = 'log-entry level-' + (entry.level || 'info');

    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = formatLogTime(entry.timestamp);

    const catSpan = document.createElement('span');
    catSpan.className = 'log-cat ' + (entry.category === 'ffmpeg' ? 'log-cat-ffmpeg' : 'log-cat-server');
    catSpan.textContent = entry.category === 'ffmpeg' ? 'FFMPEG' : 'SERVER';

    const msgSpan = document.createElement('span');
    msgSpan.className = 'log-msg';
    msgSpan.textContent = entry.message || '';

    row.appendChild(timeSpan);
    row.appendChild(catSpan);
    row.appendChild(msgSpan);
    return row;
}

function renderEmptyLogs(message) {
    if (!logsViewerEl) return;
    logsViewerEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'logs-empty';
    empty.textContent = message;
    logsViewerEl.appendChild(empty);
}

async function loadLogs({ reset = false } = {}) {
    if (!logsViewerEl) return;
    if (!reset && isLogsFetching) return;

    const reqSeq = ++logsRequestSeq;
    isLogsFetching = true;

    try {
        const afterId = reset ? 0 : logsLastId;
        const url = '/api/settings/logs?category=' + encodeURIComponent(currentLogCategory) + '&afterId=' + afterId + '&limit=500';
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();

        if (reqSeq !== logsRequestSeq) return;

        updateLogCounts(data.counts);

        if (!reset && logsClearVersion !== -1 && data.clearVersion !== logsClearVersion) {
            isLogsFetching = false;
            return loadLogs({ reset: true });
        }

        const wasNearBottom = (logsViewerEl.scrollHeight - logsViewerEl.scrollTop - logsViewerEl.clientHeight) < 48;
        const incoming = Array.isArray(data.logs) ? data.logs : [];

        if (reset) {
            renderedLogs = incoming.slice(-MAX_RENDERED_LOGS);
            if (renderedLogs.length === 0) {
                renderEmptyLogs('표시할 로그가 없습니다.');
            } else {
                logsViewerEl.innerHTML = '';
                const frag = document.createDocumentFragment();
                for (const entry of renderedLogs) {
                    frag.appendChild(createLogEntryElement(entry));
                }
                logsViewerEl.appendChild(frag);
                logsViewerEl.scrollTop = logsViewerEl.scrollHeight;
            }
        } else if (incoming.length > 0) {
            const existingEmpty = logsViewerEl.querySelector('.logs-empty');
            if (existingEmpty) existingEmpty.remove();

            const frag = document.createDocumentFragment();
            for (const entry of incoming) {
                renderedLogs.push(entry);
                frag.appendChild(createLogEntryElement(entry));
            }
            logsViewerEl.appendChild(frag);

            while (renderedLogs.length > MAX_RENDERED_LOGS) {
                renderedLogs.shift();
                if (logsViewerEl.firstElementChild) {
                    logsViewerEl.firstElementChild.remove();
                }
            }

            if (wasNearBottom) {
                logsViewerEl.scrollTop = logsViewerEl.scrollHeight;
            }
        }

        logsLastId = typeof data.lastId === 'number' ? data.lastId : logsLastId;
        logsClearVersion = typeof data.clearVersion === 'number' ? data.clearVersion : logsClearVersion;
    } catch (err) {
        if (reqSeq === logsRequestSeq && reset) {
            renderEmptyLogs('로그를 불러오지 못했습니다.');
        }
    } finally {
        if (reqSeq === logsRequestSeq) {
            isLogsFetching = false;
        }
    }
}

function stopLogsPolling() {
    if (logsPollingTimer) {
        clearTimeout(logsPollingTimer);
        logsPollingTimer = null;
    }
}

function startLogsPolling() {
    stopLogsPolling();
    if (!isLogsTabVisible()) return;
    if (logsAutoRefreshCheckbox && !logsAutoRefreshCheckbox.checked) return;

    const tick = async () => {
        if (!isLogsTabVisible() || (logsAutoRefreshCheckbox && !logsAutoRefreshCheckbox.checked)) {
            stopLogsPolling();
            return;
        }
        await loadLogs({ reset: false });
        if (isLogsTabVisible() && (!logsAutoRefreshCheckbox || logsAutoRefreshCheckbox.checked)) {
            logsPollingTimer = setTimeout(tick, 2000);
        }
    };

    logsPollingTimer = setTimeout(tick, 2000);
}

logsFilterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        const nextCategory = btn.dataset.category || 'all';
        if (nextCategory === currentLogCategory) return;

        currentLogCategory = nextCategory;
        logsFilterBtns.forEach(b => b.classList.toggle('active', b === btn));
        loadLogs({ reset: true });
    });
});

if (logsAutoRefreshCheckbox) {
    logsAutoRefreshCheckbox.addEventListener('change', () => {
        if (logsAutoRefreshCheckbox.checked) {
            loadLogs({ reset: false });
            startLogsPolling();
        } else {
            stopLogsPolling();
        }
    });
}

if (btnLogsRefresh) {
    btnLogsRefresh.addEventListener('click', () => {
        loadLogs({ reset: true });
    });
}

if (btnLogsCopy) {
    btnLogsCopy.addEventListener('click', async () => {
        if (renderedLogs.length === 0) {
            return showToast('복사할 로그가 없습니다.', 'info');
        }
        const text = renderedLogs
            .map(e => '[' + formatLogTime(e.timestamp) + '] [' + (e.category === 'ffmpeg' ? 'FFMPEG' : 'SERVER') + '] [' + (e.level || 'info').toUpperCase() + '] ' + e.message)
            .join('\n');
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                ta.remove();
            }
            showToast('로그가 클립보드에 복사되었습니다.', 'success');
        } catch (err) {
            showToast('클립보드 복사에 실패했습니다.', 'error');
        }
    });
}

if (btnLogsClear) {
    btnLogsClear.addEventListener('click', async () => {
        try {
            const res = await fetch('/api/settings/logs?category=' + encodeURIComponent(currentLogCategory), {
                method: 'DELETE'
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            updateLogCounts(data.counts);
            logsLastId = data.lastId || 0;
            logsClearVersion = data.clearVersion ?? logsClearVersion;
            renderedLogs = [];
            renderEmptyLogs('표시할 로그가 없습니다.');

            const label = currentLogCategory === 'server'
                ? '서버 로그'
                : currentLogCategory === 'ffmpeg'
                    ? 'FFmpeg 로그'
                    : '전체 로그';
            showToast(label + '를 비웠습니다.', 'info');
        } catch (err) {
            showToast('로그 비우기에 실패했습니다.', 'error');
        }
    });
}

// ─── 썸네일 관리 탭 로직 ───
const thumbsStatusBadge = document.getElementById('thumbs-status-badge');
const thumbsSummaryEl = document.getElementById('thumbs-summary');
const btnThumbsRefresh = document.getElementById('btn-thumbs-refresh');
const btnThumbsRegenAll = document.getElementById('btn-thumbs-regen-all');
const thumbsProgressContainer = document.getElementById('thumbs-progress-container');
const thumbsProgressStatus = document.getElementById('thumbs-progress-status');
const thumbsProgressCount = document.getElementById('thumbs-progress-count');
const thumbsProgressBar = document.getElementById('thumbs-progress-bar');
const thumbsMissingListEl = document.getElementById('thumbs-missing-list');

let thumbsPollingTimer = null;
let isThumbsPolling = false;
let thumbsHideProgressTimer = null;
let thumbsRequestSeq = 0;
let wasThumbsBatchRunning = false;
const singleThumbRegenInFlight = new Set();

function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx++;
    }
    return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function isThumbsTabVisible() {
    const pane = document.getElementById('settings-thumbnails');
    return Boolean(settingsModal?.classList.contains('visible') && pane?.classList.contains('active'));
}

async function refreshLibraryThumbnails() {
    thumbnailCacheVersion = Date.now();
    if (isPlayerMode || isImageViewerMode) return;

    saveCurrentHistory();
    try {
        if (currentViewMode === 'folder') {
            const res = await fetch(`/api/browse?path=${encodeURIComponent(currentBrowsePath)}`);
            if (!res.ok) return;
            lastLoadedData = await res.json();
        } else {
            const res = await fetch('/api/videos');
            if (!res.ok) return;
            const allVideos = await res.json();
            lastLoadedData = { folders: [], videos: allVideos };
        }
        renderLibrary();
    } catch (err) {
        console.error('라이브러리 썸네일 갱신 오류:', err);
    }
}

function hideThumbsProgress() {
    if (thumbsHideProgressTimer) {
        clearTimeout(thumbsHideProgressTimer);
        thumbsHideProgressTimer = null;
    }
    if (thumbsProgressContainer) {
        thumbsProgressContainer.style.display = 'none';
    }
}

function updateThumbsProgressUI(state) {
    if (!thumbsProgressContainer || !state) return;

    const total = state.total || 0;
    const completed = state.completed || 0;
    const succeeded = state.succeeded || 0;
    const failed = state.failed || 0;
    const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

    if (state.isRunning) {
        if (thumbsHideProgressTimer) {
            clearTimeout(thumbsHideProgressTimer);
            thumbsHideProgressTimer = null;
        }
        thumbsProgressContainer.style.display = 'block';
        if (thumbsProgressStatus) {
            thumbsProgressStatus.textContent = state.currentFileName
                ? `재생성 중: ${state.currentFileName}`
                : '썸네일 재생성 중...';
        }
        if (thumbsProgressCount) {
            thumbsProgressCount.textContent = `${completed} / ${total} (${percent}%) · 성공 ${succeeded}${failed > 0 ? ` / 실패 ${failed}` : ''}`;
        }
        if (thumbsProgressBar) {
            thumbsProgressBar.style.width = `${percent}%`;
        }
    } else if (wasThumbsBatchRunning && total > 0) {
        thumbsProgressContainer.style.display = 'block';
        if (thumbsProgressStatus) {
            thumbsProgressStatus.textContent = failed > 0
                ? `완료 (성공 ${succeeded}개, 실패 ${failed}개)`
                : `전체 재생성 완료 (${succeeded}개 성공)`;
        }
        if (thumbsProgressCount) {
            thumbsProgressCount.textContent = `${completed} / ${total} (100%)`;
        }
        if (thumbsProgressBar) {
            thumbsProgressBar.style.width = '100%';
        }
        if (thumbsHideProgressTimer) clearTimeout(thumbsHideProgressTimer);
        thumbsHideProgressTimer = setTimeout(() => {
            hideThumbsProgress();
        }, 4000);
    }
}

function renderMissingThumbnailsList(videos, isBatchRunning) {
    if (!thumbsMissingListEl) return;
    thumbsMissingListEl.innerHTML = '';

    if (!videos || videos.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'thumbs-empty is-ok';
        empty.textContent = '✓ 썸네일이 누락된 영상이 없습니다.';
        thumbsMissingListEl.appendChild(empty);
        return;
    }

    const frag = document.createDocumentFragment();
    for (const video of videos) {
        const row = document.createElement('div');
        row.className = 'thumb-missing-item';

        const info = document.createElement('div');
        info.className = 'thumb-item-info';

        const nameEl = document.createElement('div');
        nameEl.className = 'thumb-item-name';
        nameEl.textContent = video.file_name || `영상 #${video.id}`;
        nameEl.title = video.file_path || video.file_name || '';

        const pathEl = document.createElement('div');
        pathEl.className = 'thumb-item-path';
        pathEl.textContent = video.relative_path ? `📁 ${video.relative_path}` : '📁 루트';
        pathEl.title = video.file_path || '';

        const metaEl = document.createElement('div');
        metaEl.className = 'thumb-item-meta';

        if (!video.file_exists) {
            const missingChip = document.createElement('span');
            missingChip.className = 'thumb-meta-chip is-missing';
            missingChip.textContent = '원본 파일 없음';
            metaEl.appendChild(missingChip);
        }
        if (video.duration > 0) {
            const chip = document.createElement('span');
            chip.className = 'thumb-meta-chip';
            chip.textContent = formatTime(video.duration);
            metaEl.appendChild(chip);
        }
        if (video.resolution && video.resolution !== 'unknown') {
            const chip = document.createElement('span');
            chip.className = 'thumb-meta-chip';
            chip.textContent = video.resolution;
            metaEl.appendChild(chip);
        }
        if (video.video_codec && video.video_codec !== 'unknown') {
            const chip = document.createElement('span');
            chip.className = 'thumb-meta-chip';
            chip.textContent = video.video_codec;
            metaEl.appendChild(chip);
        }
        const sizeLabel = formatFileSize(video.file_size);
        if (sizeLabel) {
            const chip = document.createElement('span');
            chip.className = 'thumb-meta-chip';
            chip.textContent = sizeLabel;
            metaEl.appendChild(chip);
        }

        info.appendChild(nameEl);
        info.appendChild(pathEl);
        if (metaEl.childElementCount > 0) {
            info.appendChild(metaEl);
        }

        if (video.last_error) {
            const errEl = document.createElement('div');
            errEl.className = 'thumb-item-error';
            errEl.textContent = `오류: ${video.last_error}`;
            info.appendChild(errEl);
        }

        const isItemRunning = Boolean(video.in_progress) || singleThumbRegenInFlight.has(video.id);
        const btnRegen = document.createElement('button');
        btnRegen.type = 'button';
        btnRegen.className = 'btn-secondary btn-thumb-regen-one';
        btnRegen.textContent = isItemRunning ? '생성 중...' : '재생성';
        btnRegen.disabled = !video.file_exists || isItemRunning || Boolean(isBatchRunning);
        btnRegen.onclick = () => regenerateSingleThumbnail(video, btnRegen);

        row.appendChild(info);
        row.appendChild(btnRegen);
        frag.appendChild(row);
    }

    thumbsMissingListEl.appendChild(frag);
}

async function loadMissingThumbnails({ silent = false } = {}) {
    if (!thumbsMissingListEl) return;
    const reqSeq = ++thumbsRequestSeq;

    if (!silent) {
        if (thumbsStatusBadge) {
            thumbsStatusBadge.className = 'ffmpeg-badge badge-checking';
            thumbsStatusBadge.textContent = '확인 중...';
        }
        if (thumbsSummaryEl) {
            thumbsSummaryEl.textContent = '누락된 썸네일 검사 중...';
        }
        if (btnThumbsRefresh) btnThumbsRefresh.disabled = true;
    }

    try {
        const res = await fetch('/api/settings/thumbnails/missing');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (reqSeq !== thumbsRequestSeq) return;

        const totalVideos = data.totalVideos || 0;
        const missingCount = data.missingCount || 0;
        const videos = Array.isArray(data.videos) ? data.videos : [];
        const regenState = data.regenState || { isRunning: false };
        const isBatchRunning = Boolean(regenState.isRunning);
        const regeneratableCount = videos.filter(v => v.file_exists).length;

        if (thumbsStatusBadge) {
            if (isBatchRunning) {
                thumbsStatusBadge.className = 'ffmpeg-badge badge-checking';
                thumbsStatusBadge.textContent = '재생성 중...';
            } else if (missingCount === 0) {
                thumbsStatusBadge.className = 'ffmpeg-badge badge-up-to-date';
                thumbsStatusBadge.textContent = '정상';
            } else {
                thumbsStatusBadge.className = 'ffmpeg-badge badge-update-available';
                thumbsStatusBadge.textContent = `${missingCount}개 누락`;
            }
        }

        if (thumbsSummaryEl) {
            if (totalVideos === 0) {
                thumbsSummaryEl.textContent = '등록된 영상이 없습니다.';
            } else if (missingCount === 0) {
                thumbsSummaryEl.textContent = `전체 영상 ${totalVideos}개의 썸네일이 모두 정상입니다.`;
            } else {
                thumbsSummaryEl.textContent = `전체 영상 ${totalVideos}개 중 ${missingCount}개 누락`;
            }
        }

        if (btnThumbsRegenAll) {
            btnThumbsRegenAll.disabled = isBatchRunning || regeneratableCount === 0;
            btnThumbsRegenAll.textContent = isBatchRunning ? '재생성 중...' : '전체 재생성';
        }

        updateThumbsProgressUI(regenState);
        renderMissingThumbnailsList(videos, isBatchRunning);

        if (isBatchRunning) {
            wasThumbsBatchRunning = true;
            startThumbsPolling();
        } else if (wasThumbsBatchRunning) {
            wasThumbsBatchRunning = false;
            stopThumbsPolling();
            if (regenState.succeeded > 0) {
                refreshLibraryThumbnails();
                const msg = regenState.failed > 0
                    ? `썸네일 재생성 완료 (성공 ${regenState.succeeded}개, 실패 ${regenState.failed}개)`
                    : `${regenState.succeeded}개 영상의 썸네일이 재생성되었습니다.`;
                showToast(msg, regenState.failed > 0 ? 'info' : 'success');
            } else if (regenState.failed > 0) {
                showToast(`썸네일 재생성에 실패했습니다 (${regenState.failed}개).`, 'error');
            }
        }
    } catch (err) {
        if (reqSeq !== thumbsRequestSeq) return;
        console.error('썸네일 누락 목록 조회 실패:', err);
        if (thumbsStatusBadge) {
            thumbsStatusBadge.className = 'ffmpeg-badge badge-error';
            thumbsStatusBadge.textContent = '조회 실패';
        }
        if (thumbsSummaryEl) {
            thumbsSummaryEl.textContent = '목록을 불러오지 못했습니다.';
        }
        if (!silent) {
            thumbsMissingListEl.innerHTML = '';
            const empty = document.createElement('div');
            empty.className = 'thumbs-empty';
            empty.textContent = '썸네일 목록을 불러오지 못했습니다.';
            thumbsMissingListEl.appendChild(empty);
        }
    } finally {
        if (reqSeq === thumbsRequestSeq && btnThumbsRefresh) {
            btnThumbsRefresh.disabled = false;
        }
    }
}

async function regenerateSingleThumbnail(video, btnEl) {
    if (!video || singleThumbRegenInFlight.has(video.id)) return;
    singleThumbRegenInFlight.add(video.id);

    if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = '생성 중...';
    }

    try {
        const res = await fetch(`/api/settings/thumbnails/regenerate/${video.id}`, {
            method: 'POST',
        });
        const data = await res.json();

        if (res.ok && data.success) {
            showToast(`"${video.file_name}" 썸네일이 재생성되었습니다.`, 'success');
            refreshLibraryThumbnails();
        } else {
            showToast(data.error || '썸네일 재생성에 실패했습니다.', 'error');
        }
    } catch (err) {
        console.error('개별 썸네일 재생성 오류:', err);
        showToast('썸네일 재생성 요청 중 오류가 발생했습니다.', 'error');
    } finally {
        singleThumbRegenInFlight.delete(video.id);
        loadMissingThumbnails({ silent: true });
    }
}

function stopThumbsPolling() {
    isThumbsPolling = false;
    if (thumbsPollingTimer) {
        clearTimeout(thumbsPollingTimer);
        thumbsPollingTimer = null;
    }
}

function startThumbsPolling() {
    if (isThumbsPolling) return;
    isThumbsPolling = true;

    const poll = async () => {
        if (!isThumbsPolling || !isThumbsTabVisible()) {
            stopThumbsPolling();
            return;
        }
        await loadMissingThumbnails({ silent: true });
        if (isThumbsPolling && isThumbsTabVisible()) {
            thumbsPollingTimer = setTimeout(poll, 800);
        }
    };

    thumbsPollingTimer = setTimeout(poll, 800);
}

if (btnThumbsRefresh) {
    btnThumbsRefresh.addEventListener('click', () => {
        loadMissingThumbnails();
    });
}

if (btnThumbsRegenAll) {
    btnThumbsRegenAll.addEventListener('click', async () => {
        btnThumbsRegenAll.disabled = true;
        btnThumbsRegenAll.textContent = '시작 중...';

        try {
            const res = await fetch('/api/settings/thumbnails/regenerate-all', {
                method: 'POST',
            });
            const data = await res.json();

            if (!res.ok) {
                throw new Error(data.error || '일괄 재생성을 시작하지 못했습니다.');
            }

            if (data.started) {
                wasThumbsBatchRunning = true;
                updateThumbsProgressUI(data.state);
                showToast(`누락된 썸네일 ${data.state?.total || 0}개의 재생성을 시작했습니다.`, 'info');
                loadMissingThumbnails({ silent: true });
                startThumbsPolling();
            } else {
                showToast('재생성할 수 있는 영상이 없습니다.', 'info');
                loadMissingThumbnails({ silent: true });
            }
        } catch (err) {
            console.error('일괄 썸네일 재생성 시작 실패:', err);
            showToast(err.message || '일괄 재생성을 시작하지 못했습니다.', 'error');
            loadMissingThumbnails({ silent: true });
        }
    });
}
