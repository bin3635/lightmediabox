import util from 'util';

export type LogCategory = 'server' | 'ffmpeg';
export type LogLevel = 'info' | 'warn' | 'error';
export type LogFilterCategory = 'all' | LogCategory;

export interface LogEntry {
    id: number;
    timestamp: string;
    category: LogCategory;
    level: LogLevel;
    message: string;
}

export interface LogQueryResult {
    logs: LogEntry[];
    lastId: number;
    clearVersion: number;
    counts: {
        all: number;
        server: number;
        ffmpeg: number;
    };
}

const MAX_LOG_ENTRIES = 1000;

const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);

let initialized = false;
let nextId = 1;
let clearVersion = 0;
let entries: LogEntry[] = [];

const pushLog = (category: LogCategory, level: LogLevel, rawMessage: string) => {
    const message = rawMessage.replace(/\r?\n$/, '');
    if (!message.trim()) return;

    entries.push({
        id: nextId++,
        timestamp: new Date().toISOString(),
        category,
        level,
        message,
    });

    if (entries.length > MAX_LOG_ENTRIES) {
        entries.splice(0, entries.length - MAX_LOG_ENTRIES);
    }
};

export const initLogger = () => {
    if (initialized) return;
    initialized = true;

    console.log = (...args: any[]) => {
        origLog(...args);
        pushLog('server', 'info', util.format(...args));
    };

    console.warn = (...args: any[]) => {
        origWarn(...args);
        pushLog('server', 'warn', util.format(...args));
    };

    console.error = (...args: any[]) => {
        origError(...args);
        pushLog('server', 'error', util.format(...args));
    };
};

export const logFfmpeg = (level: LogLevel, message: string, echoToConsole: boolean = true) => {
    pushLog('ffmpeg', level, message);
    if (!echoToConsole) return;

    if (level === 'error') {
        origError(message);
    } else if (level === 'warn') {
        origWarn(message);
    } else {
        origLog(message);
    }
};

export const getLogs = (options?: {
    category?: LogFilterCategory;
    afterId?: number;
    limit?: number;
}): LogQueryResult => {
    const category: LogFilterCategory =
        options?.category === 'server' || options?.category === 'ffmpeg'
            ? options.category
            : 'all';
    const afterId = typeof options?.afterId === 'number' && Number.isFinite(options.afterId) && options.afterId > 0
        ? Math.floor(options.afterId)
        : 0;
    const rawLimit = typeof options?.limit === 'number' && Number.isFinite(options.limit)
        ? Math.floor(options.limit)
        : 500;
    const limit = Math.max(1, Math.min(MAX_LOG_ENTRIES, rawLimit));

    let serverCount = 0;
    let ffmpegCount = 0;
    for (const entry of entries) {
        if (entry.category === 'ffmpeg') ffmpegCount++;
        else serverCount++;
    }

    let filtered = category === 'all'
        ? entries
        : entries.filter((entry) => entry.category === category);

    if (afterId > 0) {
        filtered = filtered.filter((entry) => entry.id > afterId);
    }

    const sliced = filtered.length > limit ? filtered.slice(-limit) : filtered.slice();
    const lastId = entries.length > 0 ? entries[entries.length - 1].id : 0;

    return {
        logs: sliced,
        lastId,
        clearVersion,
        counts: {
            all: entries.length,
            server: serverCount,
            ffmpeg: ffmpegCount,
        },
    };
};

export const clearLogs = (category: LogFilterCategory = 'all') => {
    if (category === 'all') {
        entries = [];
    } else {
        entries = entries.filter((entry) => entry.category !== category);
    }
    clearVersion++;
};

initLogger();
