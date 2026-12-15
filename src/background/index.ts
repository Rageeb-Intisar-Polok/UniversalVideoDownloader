interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

interface FrameSnapshot {
    videos: DetectedVideo[];
    lastSeen: number;
}

interface NetworkVideoSnapshot {
    video: DetectedVideo;
    lastSeen: number;
}

const FRAME_TIMEOUT_MS = 30_000;
const NETWORK_VIDEO_TIMEOUT_MS = 120_000;

const tabVideos = new Map<number, Map<number, FrameSnapshot>>();

const networkVideos = new Map<
    number,
    Map<string, NetworkVideoSnapshot>
>();

function pruneStaleFrames(tabId: number): void {
    const frames = tabVideos.get(tabId);

    if (!frames) return;

    const now = Date.now();

    for (const [frameId, snapshot] of frames.entries()) {
        if (now - snapshot.lastSeen > FRAME_TIMEOUT_MS) {
            frames.delete(frameId);
        }
    }

    if (frames.size === 0) {
        tabVideos.delete(tabId);
    }
}

function getTabVideos(tabId: number): DetectedVideo[] {
    pruneStaleFrames(tabId);

    const merged = new Map<string, DetectedVideo>();

    const frames = tabVideos.get(tabId);

    if (frames) {
        for (const snapshot of frames.values()) {
            for (const video of snapshot.videos) {
                merged.set(video.url, video);
            }
        }
    }

    const networkEntries = networkVideos.get(tabId);

    if (networkEntries) {
        const now = Date.now();

        for (const [url, snapshot] of networkEntries.entries()) {
            if (now - snapshot.lastSeen > NETWORK_VIDEO_TIMEOUT_MS) {
                networkEntries.delete(url);
                continue;
            }

            merged.set(url, snapshot.video);
        }

        if (networkEntries.size === 0) {
            networkVideos.delete(tabId);
        }
    }

    return Array.from(merged.values());
}

function updateFrame(
    tabId: number,
    frameId: number,
    videos: DetectedVideo[]
): void {
    let frames = tabVideos.get(tabId);

    if (!frames) {
        frames = new Map<number, FrameSnapshot>();
        tabVideos.set(tabId, frames);
    }

    frames.set(frameId, {
        videos,
        lastSeen: Date.now()
    });
}

function notifyPopup(tabId: number): void {
    chrome.runtime.sendMessage({
        type: "VIDEO_LIST_UPDATED",
        tabId,
        videos: getTabVideos(tabId)
    }).catch(() => {
        // Popup may not be open.
    });
}

// Observe completed requests for video and streaming responses.
chrome.webRequest.onCompleted.addListener(details => {
    if (details.tabId < 0) return;

    if (details.statusCode < 200 || details.statusCode >= 300) {
        return;
    }

    let url: URL;

    try {
        url = new URL(details.url);
    } catch {
        return;
    }

    const extension = url.pathname.match(
        /\.(mp4|webm|ogg|m3u8|mpd|ts|m4s|cmfv|cmfa)$/i
    )?.[1]?.toLowerCase();

    // Ignore common HLS and DASH media segment files.
    const isStreamingSegment = [
        "ts",
        "m4s",
        "cmfv",
        "cmfa"
    ].includes(extension ?? "");

    if (isStreamingSegment) return;

    const contentType = details.responseHeaders
        ?.find(header => header.name.toLowerCase() === "content-type")
        ?.value
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();

    const isHlsByContentType =
        contentType === "application/vnd.apple.mpegurl" ||
        contentType === "application/x-mpegurl" ||
        contentType === "audio/mpegurl";

    const isDashByContentType =
        contentType === "application/dash+xml";

    const isVideoByContentType =
        contentType?.startsWith("video/") ?? false;

    let detectedType: string | null = null;

    if (extension === "m3u8" || isHlsByContentType) {
        detectedType = "HLS Stream";
    } else if (extension === "mpd" || isDashByContentType) {
        detectedType = "DASH Stream";
    } else if (
        ["mp4", "webm", "ogg"].includes(extension ?? "") ||
        isVideoByContentType
    ) {
        detectedType = "Network Video";
    }

    if (!detectedType) return;

    const tabId = details.tabId;

    let entries = networkVideos.get(tabId);

    if (!entries) {
        entries = new Map<string, NetworkVideoSnapshot>();
        networkVideos.set(tabId, entries);
    }

    let filename = url.pathname.split("/").pop() || "video";

    try {
        filename = decodeURIComponent(filename);
    } catch {
        // Keep the original filename if decoding fails.
    }

    const title = filename.replace(
        /\.(mp4|webm|ogg|m3u8|mpd)$/i,
        ""
    ) || "Network video";

    entries.set(details.url, {
        video: {
            url: details.url,
            title,
            type: detectedType
        },
        lastSeen: Date.now()
    });

    notifyPopup(tabId);
}, {
    urls: ["<all_urls>"]
}, ["responseHeaders"]);
chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.tab?.id === undefined) return;

    const tabId = sender.tab.id;
    const frameId = sender.frameId ?? 0;

    if (message.type === "FRAME_HEARTBEAT") {
        const frames = tabVideos.get(tabId);
        const existing = frames?.get(frameId);

        updateFrame(
            tabId,
            frameId,
            existing?.videos ?? []
        );

        // Heartbeats also trigger stale-frame cleanup.
        pruneStaleFrames(tabId);
        return;
    }

    if (message.type === "VIDEOS_DETECTED") {
        const incoming = Array.isArray(message.videos)
            ? message.videos as DetectedVideo[]
            : [];

        const validVideos = incoming.filter(video =>
            video &&
            typeof video.url === "string" &&
            /^https?:\/\//i.test(video.url)
        );

        updateFrame(tabId, frameId, validVideos);

        pruneStaleFrames(tabId);
        notifyPopup(tabId);
    }
});

// Clear detections when a tab starts loading a new page.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "loading") {
        tabVideos.delete(tabId);
        networkVideos.delete(tabId);
    }
});

// Remove data when a tab closes.
chrome.tabs.onRemoved.addListener(tabId => {
    tabVideos.delete(tabId);
    networkVideos.delete(tabId);
});

interface ActiveDownload {
    id: string;
    url: string;
    port: chrome.runtime.Port;
    percent: number;
    speed: string;
    eta: string | null;
}

let activeDownload: ActiveDownload | null = null;

function notifyDownload(update: object): void {
    chrome.runtime.sendMessage(update).catch(() => {
        // Popup may not be open.
    });
}

function startNativeDownload(
    url: string,
    sendResponse: (response: any) => void
): void {
    if (activeDownload) {
        sendResponse({
            success: false,
            error: "Another download is already running."
        });
        return;
    }

    const downloadId = crypto.randomUUID();

    let port: chrome.runtime.Port;

    try {
        port = chrome.runtime.connectNative("com.uvd.native_host");
    } catch (error) {
        sendResponse({
            success: false,
            error: String(error)
        });
        return;
    }

    const download: ActiveDownload = {
        id: downloadId,
        url,
        port,
        percent: 0,
        speed: "",
        eta: null
    };

    activeDownload = download;

    port.onMessage.addListener(message => {
        if (activeDownload?.id !== downloadId) return;

        if (message.type === "download_progress") {
            download.percent = Number(message.percent) || 0;
            download.speed = String(message.speed ?? "");
            download.eta = message.eta ?? null;

            notifyDownload({
                type: "DOWNLOAD_PROGRESS",
                downloadId,
                percent: download.percent,
                speed: download.speed,
                eta: download.eta
            });

            return;
        }

        if (
            message.type === "download_complete" ||
            message.type === "download_error" ||
            message.success === false
        ) {
            const success = message.success === true;

            notifyDownload({
                type: "DOWNLOAD_FINISHED",
                downloadId,
                success,
                fileName: message.fileName,
                filePath: message.filePath,
                error: message.error
            });

            activeDownload = null;
            port.disconnect();
        }
    });

    port.onDisconnect.addListener(() => {
        if (activeDownload?.id !== downloadId) return;

        const error = chrome.runtime.lastError?.message;

        activeDownload = null;

        notifyDownload({
            type: "DOWNLOAD_FINISHED",
            downloadId,
            success: false,
            error: error || "Native host disconnected unexpectedly."
        });
    });

    try {
        port.postMessage({
            type: "download",
            url,
            maxHeight: 720
        });

        sendResponse({
            success: true,
            downloadId,
            url
        });
    } catch (error) {
        activeDownload = null;
        port.disconnect();

        sendResponse({
            success: false,
            error: String(error)
        });
    }
}
// Handle popup requests.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {

    if (message.type === "GET_DOWNLOAD_STATUS") {
        sendResponse({
            active: activeDownload !== null,
            download: activeDownload
                ? {
                    downloadId: activeDownload.id,
                    url: activeDownload.url,
                    percent: activeDownload.percent,
                    speed: activeDownload.speed,
                    eta: activeDownload.eta
                }
                : null
        });
        return;
    }
    if (message.type === "GET_VIDEOS") {
        chrome.tabs.query({
            active: true,
            currentWindow: true
        }).then(tabs => {
            const tabId = tabs[0]?.id;

            sendResponse({
                videos: tabId !== undefined
                    ? getTabVideos(tabId)
                    : []
            });
        }).catch(error => {
            sendResponse({
                videos: [],
                error: String(error)
            });
        });

        return true;
    }

    if (message.type === "DOWNLOAD_VIDEO") {
        const video = message.video as DetectedVideo;

        if (!video?.url || !/^https?:\/\//i.test(video.url)) {
            sendResponse({
                success: false,
                error: "Invalid video URL."
            });
            return;
        }

        startNativeDownload(video.url, sendResponse);
        return true;
    }

    if (message.type === "DOWNLOAD_CURRENT_PAGE") {
        chrome.tabs.query({
            active: true,
            currentWindow: true
        }).then(tabs => {
            const url = tabs[0]?.url;

            if (!url || !/^https?:\/\//i.test(url)) {
                sendResponse({
                    success: false,
                    error: "The current page does not have a supported HTTP or HTTPS URL."
                });
                return;
            }

            startNativeDownload(url, sendResponse);
        }).catch(error => {
            sendResponse({
                success: false,
                error: String(error)
            });
        });

        return true;
    }
});