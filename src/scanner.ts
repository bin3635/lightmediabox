import { watch, FSWatcher } from 'chokidar';
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getFfmpegPath, getFfprobePath } from './setup-ffmpeg';
import db from './db';
import crypto from 'crypto';
import { getConfig } from './config';
import { logFfmpeg } from './logger';

const execFileAsync = promisify(execFile);

const THUMBNAIL_DIR = path.resolve(process.cwd(), 'public/thumbnails');

// 폴더가 없으면 생성
if (!fs.existsSync(THUMBNAIL_DIR)) fs.mkdirSync(THUMBNAIL_DIR, { recursive: true });

let watcher: FSWatcher | null = null;

// 비디오 및 이미지 파일 확장자 필터
const VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.avi', '.mov', '.webm'];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
const MEDIA_EXTENSIONS = [...VIDEO_EXTENSIONS, ...IMAGE_EXTENSIONS];

/**
 * OS 네이티브 stat 시스템 콜(Linux statx / Windows GetFileInformationByHandle)로
 * 파일 추가일(생성 시각 우선, 미지원 FS는 ctime -> mtime 폴백)을 epoch ms로 반환
 */
export const getFileAddedAt = (filePath: string): number => {
    try {
        const stats = fs.statSync(filePath);
        const ts = stats.birthtimeMs > 0 ? stats.birthtimeMs : (stats.ctimeMs || stats.mtimeMs);
        return ts > 0 ? Math.floor(ts) : 0;
    } catch {
        return 0;
    }
};

/**
 * 폴더 수정일(mtime)을 epoch ms로 반환
 */
export const getDirModifiedAt = (dirPath: string): number => {
    try {
        const stats = fs.statSync(dirPath);
        const ts = stats.mtimeMs || stats.ctimeMs || 0;
        return ts > 0 ? Math.floor(ts) : 0;
    } catch {
        return 0;
    }
};

class TaskQueue {
    private queue: (() => Promise<void>)[] = [];
    private running = 0;
    private concurrency: number;

    constructor(concurrency: number) {
        this.concurrency = concurrency;
    }

    add(task: () => Promise<void>) {
        this.queue.push(task);
        this.next();
    }

    private next() {
        if (this.running >= this.concurrency || this.queue.length === 0) {
            return;
        }
        const task = this.queue.shift();
        if (task) {
            this.running++;
            task().finally(() => {
                this.running--;
                this.next();
            });
        }
    }
}

const scannerQueue = new TaskQueue(4);
const inFlightThumbPromises = new Map<string, Promise<void>>();
const lastThumbnailErrors = new Map<number, string>();

export interface MissingThumbnailVideo {
    id: number;
    file_name: string;
    file_path: string;
    relative_path: string;
    file_size: number;
    duration: number;
    resolution: string;
    video_codec: string;
    file_exists: boolean;
    in_progress: boolean;
    last_error: string | null;
}

export interface ThumbnailRegenState {
    isRunning: boolean;
    total: number;
    completed: number;
    succeeded: number;
    failed: number;
    currentFileName: string;
    startedAt: number | null;
    finishedAt: number | null;
    failedItems: { id: number; file_name: string; error: string }[];
}

let batchRunToken = 0;
let batchRegenState: ThumbnailRegenState = {
    isRunning: false,
    total: 0,
    completed: 0,
    succeeded: 0,
    failed: 0,
    currentFileName: '',
    startedAt: null,
    finishedAt: null,
    failedItems: [],
};

export const getThumbnailRegenState = (): ThumbnailRegenState => ({
    ...batchRegenState,
    failedItems: [...batchRegenState.failedItems],
});

export const resetThumbnailRegenState = () => {
    batchRunToken++;
    lastThumbnailErrors.clear();
    batchRegenState = {
        isRunning: false,
        total: 0,
        completed: 0,
        succeeded: 0,
        failed: 0,
        currentFileName: '',
        startedAt: null,
        finishedAt: null,
        failedItems: [],
    };
};

/**
 * ID 기반 썸네일 해시 경로 생성기
 */
export const getThumbnailPath = (id: number | string) => {
    const hash = crypto.createHash('md5').update(id.toString()).digest('hex');
    const folderName = hash.substring(0, 2);
    const fileName = `${hash}.jpg`;

    return {
        url: `/thumbnails/${folderName}/${fileName}`,
        folderPath: path.join(THUMBNAIL_DIR, folderName),
        absolutePath: path.join(THUMBNAIL_DIR, folderName, fileName),
    };
};

/**
 * 유효한(0바이트 초과) 썸네일 파일이 존재하는지 확인
 */
export const hasValidThumbnail = (id: number | string): boolean => {
    const thumbInfo = getThumbnailPath(id);
    try {
        if (!fs.existsSync(thumbInfo.absolutePath)) return false;
        return fs.statSync(thumbInfo.absolutePath).size > 0;
    } catch {
        return false;
    }
};

/**
 * FFprobe를 사용하여 메타데이터 추출 (Duration 등)
 */
const extractMetadata = async (filePath: string): Promise<any> => {
    try {
        const { stdout } = await execFileAsync(
            getFfprobePath(),
            ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
            { timeout: 30000, maxBuffer: 10 * 1024 * 1024, windowsHide: true }
        );
        const metadata = JSON.parse(stdout || '{}');
        const streams: any[] = Array.isArray(metadata.streams) ? metadata.streams : [];
        const format: any = metadata.format || {};

        const videoStream = streams.find((s) => s.codec_type === 'video');
        const audioStream = streams.find((s) => s.codec_type === 'audio');
        const parsedDuration = parseFloat(format.duration);
        const parsedSize = parseInt(format.size, 10);
        const duration = isNaN(parsedDuration) ? 0 : parsedDuration;
        const size = isNaN(parsedSize) ? 0 : parsedSize;
        const container = format.format_name || path.extname(filePath).replace('.', '');

        if (!videoStream) {
            return {
                duration,
                size,
                container,
                videoCodec: 'unknown',
                audioCodec: audioStream?.codec_name || 'none',
                resolution: 'unknown',
            };
        }

        return {
            duration,
            size,
            container,
            videoCodec: videoStream.codec_name || 'unknown',
            audioCodec: audioStream?.codec_name || 'none',
            resolution: videoStream.width && videoStream.height ? `${videoStream.width}x${videoStream.height}` : 'unknown',
        };
    } catch (err: any) {
        const firstLine = (err?.stderr || err?.message || String(err)).split(/\r?\n/)[0];
        logFfmpeg('warn', `⚠️ [FFprobe] 메타데이터 추출 실패 (강제 등록됨): ${path.basename(filePath)} - ${firstLine}`);
        let size = 0;
        try { size = fs.statSync(filePath).size; } catch (e) { }
        return {
            duration: 0,
            size,
            container: path.extname(filePath).replace('.', ''),
            videoCodec: 'unknown',
            audioCodec: 'unknown',
            resolution: 'unknown',
        };
    }
};

/**
 * FFmpeg를 사용하여 영상의 10% 지점에서 썸네일 생성
 */
export const generateThumbnail = async (
    filePath: string,
    id: number | bigint,
    videoCodec?: string,
    duration?: number,
    force = false
): Promise<void> => {
    const idKey = id.toString();
    const numericId = Number(id);
    const existingPromise = inFlightThumbPromises.get(idKey);
    if (existingPromise) {
        return existingPromise;
    }

    const run = async (): Promise<void> => {
        const thumbInfo = getThumbnailPath(idKey);

        if (!fs.existsSync(thumbInfo.folderPath)) {
            fs.mkdirSync(thumbInfo.folderPath, { recursive: true });
        }

        if (fs.existsSync(thumbInfo.absolutePath)) {
            const stats = fs.statSync(thumbInfo.absolutePath);
            if (!force && stats.size > 0) {
                lastThumbnailErrors.delete(numericId);
                return;
            }
            // 강제 재생성이거나 서버 강제 종료 등으로 생성되다 만 0바이트 파일 삭제 후 재시도
            try { fs.unlinkSync(thumbInfo.absolutePath); } catch (e) {}
        }

        const ext = path.extname(filePath).toLowerCase();
        const isImage = IMAGE_EXTENSIONS.includes(ext);
        const tmpPath = thumbInfo.absolutePath.replace(/\.jpg$/, '_tmp.jpg');

        const runThumbFfmpeg = async (args: string[]) => {
            await execFileAsync(getFfmpegPath(), args, { timeout: 30000, windowsHide: true });
        };

        try {
            if (isImage) {
                await runThumbFfmpeg([
                    '-hide_banner', '-loglevel', 'error', '-y',
                    '-i', filePath,
                    '-vf', 'scale=480:-1',
                    '-frames:v', '1',
                    tmpPath,
                ]);
            } else {
                const seekSec = duration && duration > 0 ? Math.max(0, duration * 0.1) : 0;
                const isAv1 = videoCodec === 'av1' || videoCodec === 'av01';
                const buildVideoArgs = (seek: number, useLibdav1d: boolean) => {
                    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
                    if (seek > 0) args.push('-ss', seek.toFixed(3));
                    if (isAv1 && useLibdav1d) args.push('-c:v', 'libdav1d');
                    args.push(
                        '-i', filePath,
                        '-vf', 'scale=480:-2',
                        '-pix_fmt', 'yuvj420p',
                        '-frames:v', '1',
                        '-q:v', '3',
                        tmpPath
                    );
                    return args;
                };

                const hasValidTmp = () => fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0;

                let firstErr: any = null;
                try {
                    await runThumbFfmpeg(buildVideoArgs(seekSec, isAv1));
                } catch (err) {
                    firstErr = err;
                }

                // 10% 지점 탐색에서 실패하거나 프레임이 추출되지 않으면 0초 지점으로 재시도
                if (!hasValidTmp() && seekSec > 0) {
                    firstErr = null;
                    try {
                        await runThumbFfmpeg(buildVideoArgs(0, isAv1));
                    } catch (err) {
                        firstErr = err;
                    }
                }

                // AV1 libdav1d 강제 디코더가 실패한 경우 기본 디코더로 1회 폴백 재시도
                if (!hasValidTmp() && isAv1) {
                    firstErr = null;
                    await runThumbFfmpeg(buildVideoArgs(0, false));
                } else if (!hasValidTmp() && firstErr) {
                    throw firstErr;
                }
            }

            if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
                fs.renameSync(tmpPath, thumbInfo.absolutePath);
                lastThumbnailErrors.delete(numericId);
                logFfmpeg('info', `🖼️ 썸네일 생성 완료 (${isImage ? '이미지' : '비디오'}): ${thumbInfo.url}`);
            } else {
                throw new Error('썸네일 파일이 생성되지 않았습니다.');
            }
        } catch (err: any) {
            const errMsg = (err?.stderr || err?.message || String(err)).trim().split(/\r?\n/)[0] || '알 수 없는 오류';
            lastThumbnailErrors.set(numericId, errMsg);
            logFfmpeg('error', `❌ 썸네일 생성 실패 (${isImage ? '이미지' : '비디오'}, ${filePath}): ${errMsg}`);
            if (fs.existsSync(tmpPath)) {
                try { fs.unlinkSync(tmpPath); } catch (e) {}
            }
            const wrapped = new Error(errMsg);
            throw wrapped;
        }
    };

    const promise = run().finally(() => {
        inFlightThumbPromises.delete(idKey);
    });
    inFlightThumbPromises.set(idKey, promise);
    return promise;
};

/**
 * 썸네일이 생성되지 않은(또는 0바이트인) 영상 목록 조회
 */
export const getMissingThumbnailVideos = (): {
    totalVideos: number;
    missingCount: number;
    videos: MissingThumbnailVideo[];
} => {
    const { mediaDir } = getConfig();
    const resolvedMediaDir = path.resolve(mediaDir);
    const rows = db.prepare(`
        SELECT id, file_name, file_path, file_size, duration, resolution, video_codec
        FROM videos
        WHERE COALESCE(type, 'video') = 'video'
        ORDER BY file_name ASC
    `).all() as any[];

    const missing: MissingThumbnailVideo[] = [];
    for (const row of rows) {
        if (hasValidThumbnail(row.id)) continue;

        let relativeDir = '';
        try {
            const rel = path.relative(resolvedMediaDir, path.dirname(row.file_path));
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
                relativeDir = rel.split(path.sep).join('/');
            }
        } catch {}

        missing.push({
            id: row.id,
            file_name: row.file_name,
            file_path: row.file_path,
            relative_path: relativeDir,
            file_size: row.file_size || 0,
            duration: row.duration || 0,
            resolution: row.resolution || 'unknown',
            video_codec: row.video_codec || 'unknown',
            file_exists: Boolean(row.file_path && fs.existsSync(row.file_path)),
            in_progress: inFlightThumbPromises.has(String(row.id)),
            last_error: lastThumbnailErrors.get(row.id) || null,
        });
    }

    return {
        totalVideos: rows.length,
        missingCount: missing.length,
        videos: missing,
    };
};

/**
 * 단일 영상의 썸네일을 강제 재생성 (메타데이터가 누락된 경우 함께 복구 시도)
 */
export const regenerateVideoThumbnail = async (id: number): Promise<{ id: number; thumbnail_url: string }> => {
    const video = db.prepare(`
        SELECT id, file_name, file_path, file_size, duration, resolution, video_codec, audio_codec, container_format, type
        FROM videos
        WHERE id = ?
    `).get(id) as any;

    if (!video) {
        const err: any = new Error('영상을 찾을 수 없습니다.');
        err.statusCode = 404;
        throw err;
    }

    if (!video.file_path || !fs.existsSync(video.file_path)) {
        const err: any = new Error('원본 영상 파일을 찾을 수 없습니다.');
        err.statusCode = 404;
        lastThumbnailErrors.set(id, err.message);
        throw err;
    }

    if (inFlightThumbPromises.has(String(id))) {
        const err: any = new Error('이미 해당 영상의 썸네일을 생성 중입니다.');
        err.statusCode = 409;
        throw err;
    }

    let videoCodec = video.video_codec;
    let duration = video.duration;

    // 기존 스캔 당시 메타데이터 추출에 실패했던 영상이라면 재생성 시 함께 복구 시도
    const needsMetadataRefresh =
        (video.type || 'video') === 'video' &&
        (!duration || duration <= 0 || !videoCodec || videoCodec === 'unknown' || !video.resolution || video.resolution === 'unknown');

    if (needsMetadataRefresh) {
        const meta = await extractMetadata(video.file_path);
        const hasImproved =
            (meta.duration > 0 && (!duration || duration <= 0)) ||
            (meta.videoCodec && meta.videoCodec !== 'unknown' && (!videoCodec || videoCodec === 'unknown')) ||
            (meta.resolution && meta.resolution !== 'unknown' && (!video.resolution || video.resolution === 'unknown'));

        if (hasImproved) {
            videoCodec = meta.videoCodec || videoCodec;
            duration = meta.duration || duration;
            try {
                db.prepare(`
                    UPDATE videos
                    SET file_size = ?, duration = ?, resolution = ?, video_codec = ?, audio_codec = ?, container_format = ?
                    WHERE id = ?
                `).run(
                    meta.size || video.file_size || 0,
                    duration || 0,
                    meta.resolution || video.resolution || 'unknown',
                    videoCodec || 'unknown',
                    meta.audioCodec || video.audio_codec || 'unknown',
                    meta.container || video.container_format || '',
                    id
                );
            } catch (e) {}
        }
    }

    await generateThumbnail(video.file_path, id, videoCodec, duration, true);
    return {
        id,
        thumbnail_url: getThumbnailPath(id).url,
    };
};

/**
 * 썸네일이 누락된 모든 영상의 썸네일을 백그라운드에서 일괄 재생성
 */
export const startBatchThumbnailRegeneration = (): {
    alreadyRunning: boolean;
    started: boolean;
    state: ThumbnailRegenState;
} => {
    if (batchRegenState.isRunning) {
        return {
            alreadyRunning: true,
            started: false,
            state: getThumbnailRegenState(),
        };
    }

    const { videos } = getMissingThumbnailVideos();
    const targets = videos.filter((v) => v.file_exists);

    if (targets.length === 0) {
        batchRegenState = {
            isRunning: false,
            total: 0,
            completed: 0,
            succeeded: 0,
            failed: 0,
            currentFileName: '',
            startedAt: null,
            finishedAt: Date.now(),
            failedItems: [],
        };
        return {
            alreadyRunning: false,
            started: false,
            state: getThumbnailRegenState(),
        };
    }

    const myToken = ++batchRunToken;
    batchRegenState = {
        isRunning: true,
        total: targets.length,
        completed: 0,
        succeeded: 0,
        failed: 0,
        currentFileName: targets[0].file_name,
        startedAt: Date.now(),
        finishedAt: null,
        failedItems: [],
    };

    logFfmpeg('info', `🖼️ 누락된 썸네일 일괄 재생성 시작 (대상: ${targets.length}개)`);

    const CONCURRENCY = 2;
    let nextIdx = 0;

    const worker = async () => {
        while (nextIdx < targets.length) {
            if (myToken !== batchRunToken) return;
            const target = targets[nextIdx++];
            batchRegenState.currentFileName = target.file_name;

            try {
                const inFlight = inFlightThumbPromises.get(String(target.id));
                if (inFlight) {
                    await inFlight;
                } else {
                    await regenerateVideoThumbnail(target.id);
                }
                if (myToken !== batchRunToken) return;
                if (hasValidThumbnail(target.id)) {
                    batchRegenState.succeeded++;
                } else {
                    throw new Error('썸네일 파일이 생성되지 않았습니다.');
                }
            } catch (err: any) {
                if (myToken !== batchRunToken) return;
                const errMsg = err?.message || '썸네일 생성 실패';
                batchRegenState.failed++;
                batchRegenState.failedItems.push({
                    id: target.id,
                    file_name: target.file_name,
                    error: errMsg,
                });
            } finally {
                if (myToken === batchRunToken) {
                    batchRegenState.completed++;
                }
            }
        }
    };

    const workerCount = Math.min(CONCURRENCY, targets.length);
    Promise.all(Array.from({ length: workerCount }, () => worker()))
        .finally(() => {
            if (myToken !== batchRunToken) return;
            batchRegenState.isRunning = false;
            batchRegenState.currentFileName = '';
            batchRegenState.finishedAt = Date.now();
            logFfmpeg(
                'info',
                `🖼️ 누락된 썸네일 일괄 재생성 완료 (성공: ${batchRegenState.succeeded}, 실패: ${batchRegenState.failed})`
            );
        });

    return {
        alreadyRunning: false,
        started: true,
        state: getThumbnailRegenState(),
    };
};

/**
 * 기존 비디오 썸네일 일괄 생성 및 마이그레이션
 */
const generateMissingThumbnails = async () => {
    try {
        const videos = db.prepare('SELECT id, file_path, video_codec, duration FROM videos').all() as any[];
        for (const video of videos) {
            const thumbInfo = getThumbnailPath(video.id);

            // 기존 1.jpg 형태의 구 버전 파일이 있는지 확인 후 마이그레이션
            const legacyPath = path.join(THUMBNAIL_DIR, `${video.id}.jpg`);
            if (fs.existsSync(legacyPath)) {
                if (!fs.existsSync(thumbInfo.folderPath)) {
                    fs.mkdirSync(thumbInfo.folderPath, { recursive: true });
                }
                fs.renameSync(legacyPath, thumbInfo.absolutePath);
                console.log(`🔄 썸네일 마이그레이션 완료: ${video.id}.jpg -> ${thumbInfo.url}`);
            }

            if (!fs.existsSync(thumbInfo.absolutePath) && fs.existsSync(video.file_path)) {
                scannerQueue.add(() => generateThumbnail(video.file_path, video.id, video.video_codec, video.duration).catch(() => { }));
            }
        }
    } catch (err) {
        console.error('기존 썸네일 일괄 생성 오류:', err);
    }
};

/**
 * DB에 메타데이터 삽입
 */
const insertVideoStmt = db.prepare(`
  INSERT INTO videos (
    file_name, file_path, file_size, duration, 
    resolution, video_codec, audio_codec, container_format, type, file_added_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const backfillMissingFileAddedAt = () => {
    try {
        const rows = db.prepare('SELECT id, file_path FROM videos WHERE file_added_at IS NULL').all() as { id: number; file_path: string }[];
        if (rows.length === 0) return;

        const updateStmt = db.prepare('UPDATE videos SET file_added_at = ? WHERE id = ?');
        const tx = db.transaction(() => {
            for (const row of rows) {
                const addedAt = getFileAddedAt(row.file_path);
                if (addedAt > 0) updateStmt.run(addedAt, row.id);
            }
        });
        tx();
        console.log(`📅 기존 미디어 ${rows.length}건의 파일 추가일 정보를 동기화했습니다.`);
    } catch (err) {
        console.error('파일 추가일 동기화 오류:', err);
    }
};

export const startScanner = () => {
    const { mediaDir } = getConfig();
    if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });

    // 서버 재시작 시 DB와 실제 파일 시스템 동기화 (Ghost 엔트리 제거)
    const allVideos = db.prepare('SELECT id, file_path FROM videos').all() as any[];
    for (const v of allVideos) {
        if (!fs.existsSync(v.file_path)) {
            console.log(`🗑️ 사라진 비디오 정리됨: ${path.basename(v.file_path)}`);
            db.prepare('DELETE FROM videos WHERE id = ?').run(v.id);
            const thumbInfo = getThumbnailPath(v.id);
            if (fs.existsSync(thumbInfo.absolutePath)) fs.unlinkSync(thumbInfo.absolutePath);
            const legacyPath = path.join(process.cwd(), 'public', 'thumbnails', `${v.id}.jpg`);
            if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
        }
    }

    // 기존 DB 레코드 중 file_added_at이 없는 항목 자동 채우기
    backfillMissingFileAddedAt();

    console.log(`🔍 스캐너 시작: ${mediaDir} 폴더 감시 중...`);

    // 시작 시 기존 썸네일 검사(마이그레이션 포함)
    generateMissingThumbnails();

    // chokidar 옵션 설정
    watcher = watch(mediaDir, {
        ignored: /(^|[\/\\])\../, // 숨김 파일 무시
        persistent: true,
        awaitWriteFinish: { // 파일 복사가 완전히 끝난 후 이벤트 발생
            stabilityThreshold: 2000,
            pollInterval: 100,
        },
    });

    const processingFiles = new Set<string>();
    let isWatcherReady = false;
    let initialExistingCount = 0;

    watcher.on('ready', () => {
        isWatcherReady = true;
        if (initialExistingCount > 0) {
            console.log(`➡️ 기존에 존재하는 미디어 총 ${initialExistingCount}개 확인 완료`);
        }
        console.log('✅ 초기 스캔 완료. 이후 변경 사항을 감시합니다.');
    });

    watcher.on('add', async (filePath) => {
        const ext = path.extname(filePath).toLowerCase();

        if (MEDIA_EXTENSIONS.includes(ext)) {
            if (processingFiles.has(filePath)) return;

            // 큐에 넣기 전에 동기적으로 DB 존재 여부 확인 (ready 이벤트를 위해 정확한 카운트 측정)
            const existing: any = db.prepare('SELECT id, video_codec, duration FROM videos WHERE file_path = ?').get(filePath);
            if (existing) {
                if (!isWatcherReady) {
                    initialExistingCount++;
                } else {
                    console.log(`➡️ 기존에 존재하는 미디어: ${path.basename(filePath)}`);
                }
                // 썸네일 생성을 위한 큐 추가 (메인 큐 병목 방지를 위해 분리)
                scannerQueue.add(() => generateThumbnail(filePath, existing.id, existing.video_codec, existing.duration).catch(() => { }));
                return;
            }

            processingFiles.add(filePath);

            scannerQueue.add(async () => {
                try {
                    // 혹시 모를 중복 방지 한 번 더 확인
                    const doubleCheck: any = db.prepare('SELECT id FROM videos WHERE file_path = ?').get(filePath);
                    if (doubleCheck) return;

                    console.log(`🎬 새 미디어 감지됨: ${path.basename(filePath)}`);
                    const fileName = path.basename(filePath);
                    const metadata = await extractMetadata(filePath);
                    const fileAddedAt = getFileAddedAt(filePath) || Date.now();
                    console.log(`✅ 메타데이터 추출 완료: ${fileName}`);

                    const mediaType = IMAGE_EXTENSIONS.includes(ext) ? 'image' : 'video';

                    // 트랜잭션으로 DB 삽입
                    const insert = db.transaction(() => {
                        return insertVideoStmt.run(
                            fileName,
                            filePath,
                            metadata.size || 0,
                            metadata.duration || 0,
                            metadata.resolution,
                            metadata.videoCodec,
                            metadata.audioCodec,
                            metadata.container,
                            mediaType,
                            fileAddedAt
                        );
                    });

                    try {
                        const result = insert();
                        // 썸네일 생성 작업 큐에 추가
                        scannerQueue.add(() => generateThumbnail(filePath, result.lastInsertRowid, metadata.videoCodec, metadata.duration).catch(() => { }));
                    } catch (insertError: any) {
                        if (insertError.code === 'SQLITE_CONSTRAINT_UNIQUE') {
                            console.log(`➡️ 이미 등록된 미디어 (중복 무시됨): ${fileName}`);
                        } else {
                            throw insertError;
                        }
                    }
                } catch (error) {
                    console.error(`❌ 메타데이터 추출/저장 실패 (${filePath}):`, error);
                } finally {
                    processingFiles.delete(filePath);
                }
            });
        }
    });

    watcher.on('unlink', (filePath) => {
        const ext = path.extname(filePath).toLowerCase();

        if (MEDIA_EXTENSIONS.includes(ext)) {
            console.log(`🗑️ 미디어 삭제 감지됨: ${path.basename(filePath)}`);

            // DB에서 해당 파일 레코드 찾기
            const existing: any = db.prepare('SELECT id FROM videos WHERE file_path = ?').get(filePath);

            if (existing) {
                // DB에서 레코드 삭제
                db.prepare('DELETE FROM videos WHERE id = ?').run(existing.id);
                console.log(`✅ DB에서 삭제 완료: ${path.basename(filePath)}`);

                // 썸네일 새 로직 변경(해싱 경로 지정)
                const thumbInfo = getThumbnailPath(existing.id);
                if (fs.existsSync(thumbInfo.absolutePath)) {
                    fs.unlinkSync(thumbInfo.absolutePath);
                }

                // 기존 레거시 파일 혹시 남아있으면 삭제
                const legacyPath = path.join(THUMBNAIL_DIR, `${existing.id}.jpg`);
                if (fs.existsSync(legacyPath)) {
                    fs.unlinkSync(legacyPath);
                }
            }
        }
    });
};

export const stopScanner = async () => {
    resetThumbnailRegenState();
    if (watcher) {
        await watcher.close();
        watcher = null;
        console.log('🛑 스캐너 감시가 중지되었습니다.');
    }
};
